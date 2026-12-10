import { spawn } from 'bare-subprocess'
import { z } from 'zod'
import { defineHandler, definePlugin, type QvacPlugin } from '@qvac/sdk'
import {
  GatewayCancelledError,
  GatewayClient,
  Utf8ChunkDecoder,
  type GatewaySpawn,
  type GatewayStats
} from './lib/gateway-client.js'
import { renderHistory } from './lib/prompt.js'

const gatewaySpawn = spawn as unknown as GatewaySpawn
const models = new Map<string, LumabriModel>()
let fallbackRequestSequence = 0

const transportSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('local') }).strict(),
  z.object({
    type: z.literal('ssh'),
    host: z.string().regex(/^[a-z0-9][a-z0-9._:-]*$/i),
    sshPath: z.string().min(1).default('ssh'),
    connectTimeoutSeconds: z.number().int().positive().max(120).default(10),
    identityFile: z.string().min(1).optional(),
    knownHostsFile: z.string().min(1).optional()
  }).strict()
])

const loadConfigSchema = z
  .object({
    gatewayPath: z.string().min(1).default('lumabri'),
    transport: transportSchema.default({ type: 'local' }),
    localDir: z.string().min(1).optional(),
    model: z.string().min(1).optional(),
    tracker: z.string().min(1).default('127.0.0.1:7300'),
    enginePath: z.string().min(1).optional(),
    enginesDir: z.string().min(1).optional(),
    ctx: z.number().int().positive().default(2048),
    maxNew: z.number().int().positive().default(256),
    cap: z.number().int().positive().default(64),
    startupTimeoutMs: z.number().int().positive().default(10 * 60 * 1000),
    historyMode: z.enum(['full', 'last-user']).default('full'),
    maxPromptBytes: z.number().int().positive().max(1024 * 1024).default(1024 * 1024)
  })
  .strict()
  .superRefine((config, ctx) => {
    if (Boolean(config.localDir) === Boolean(config.model)) {
      ctx.addIssue({
        code: 'custom',
        message: 'choose exactly one of localDir or model'
      })
    }
  })

const historyMessageSchema = z
  .object({
    role: z.string(),
    content: z.string(),
    attachments: z.array(z.unknown()).optional()
  })
  .passthrough()

const completionRequestSchema = z
  .object({
    type: z.literal('completionStream'),
    modelId: z.string(),
    history: z.array(historyMessageSchema),
    stream: z.boolean(),
    requestId: z.string().min(1).optional(),
    tools: z.array(z.unknown()).optional(),
    responseFormat: z.unknown().optional(),
    captureThinking: z.boolean().optional(),
    emitRawDeltas: z.boolean().optional(),
    generationParams: z.record(z.string(), z.unknown()).optional()
  })
  .passthrough()

const completionResponseSchema = z
  .object({
    type: z.literal('completionStream'),
    done: z.boolean().optional(),
    events: z.array(z.unknown())
  })
  .strict()

const modelRequestSchema = z.object({ modelId: z.string() }).strict()
const cancelRequestSchema = modelRequestSchema.extend({ requestId: z.string().min(1) }).strict()
const cancelResponseSchema = z.object({ cancelled: z.boolean() }).strict()
const statusResponseSchema = z
  .object({
    running: z.boolean(),
    protocol: z.string().optional(),
    activeRequestId: z.string().nullable(),
    queued: z.number().int().nonnegative()
  })
  .strict()

type LoadConfig = z.output<typeof loadConfigSchema>
type CompletionRequest = z.output<typeof completionRequestSchema>
type CompletionResponse = z.output<typeof completionResponseSchema>
type ModelRequest = z.output<typeof modelRequestSchema>
type CancelRequest = z.output<typeof cancelRequestSchema>
type CancelResponse = z.output<typeof cancelResponseSchema>
type StatusResponse = z.output<typeof statusResponseSchema>

// QVAC types plugin schemas with its own zod but only calls safeParse on them,
// and hands handlers that safeParse output. SDKs that pin another zod release
// get a separate zod copy, so schemas cross this boundary untyped and handlers
// restore the types of the schemas defined above.
type SdkSchema = QvacPlugin['loadConfigSchema']
const sdkSchema = (schema: z.ZodType): SdkSchema => schema as unknown as SdkSchema

interface SelectedStats {
  generatedTokens?: number
  tokensPerSecond?: number
}

function getModel(modelId: string): LumabriModel {
  const model = models.get(modelId)
  if (!model) throw new Error(`Lumabri model is not loaded: ${modelId}`)
  return model
}

function validateCompletionFeatures(request: CompletionRequest): void {
  if (request.tools?.length) {
    throw new Error('Lumabri adapter 0.1 does not support QVAC tool calling')
  }
  if (request.responseFormat) {
    if (typeof request.responseFormat !== 'object' ||
        !('type' in request.responseFormat) || request.responseFormat.type !== 'text') {
      throw new Error('Lumabri adapter 0.1 supports text responseFormat only')
    }
  }
  for (const message of request.history) {
    if (message.attachments?.length) {
      throw new Error('Lumabri adapter 0.1 does not support attachments')
    }
  }
}

function selectStats(stats: GatewayStats): SelectedStats {
  const result: SelectedStats = {}
  if (typeof stats.generatedTokens === 'number' && Number.isFinite(stats.generatedTokens)) {
    result.generatedTokens = stats.generatedTokens
  }
  if (typeof stats.tokensPerSecond === 'number' && Number.isFinite(stats.tokensPerSecond)) {
    result.tokensPerSecond = stats.tokensPerSecond
  }
  return result
}

class LumabriModel {
  readonly modelId: string
  readonly config: LoadConfig
  readonly gateway: GatewayClient

  constructor(modelId: string, config: LoadConfig) {
    this.modelId = modelId
    this.config = config
    this.gateway = new GatewayClient(config, { spawn: gatewaySpawn })
  }

  async load() {
    await this.gateway.start()
    models.set(this.modelId, this)
  }

  async unload() {
    models.delete(this.modelId)
    await this.gateway.stop()
  }
}

const lumabriPlugin: QvacPlugin = definePlugin({
  modelType: 'lumabri-moe',
  displayName: 'Lumabri distributed MoE',
  addonPackage: '@lumabri/qvac-adapter',
  skipPrimaryModelPathValidation: true,
  loadConfigSchema: sdkSchema(loadConfigSchema),

  createModel(params) {
    return {
      model: new LumabriModel(params.modelId, loadConfigSchema.parse(params.modelConfig))
    }
  },

  handlers: {
    completionStream: defineHandler({
      requestSchema: sdkSchema(completionRequestSchema),
      responseSchema: sdkSchema(completionResponseSchema),
      streaming: true,
      // External plugins cannot join QVAC's private RequestRegistry in 0.17.1.
      // The exported cancelLumabri() bridge below performs a real hard cancel.
      cancel: { scope: 'none' },

      async *handler(input): AsyncGenerator<CompletionResponse> {
        const request = input as CompletionRequest
        validateCompletionFeatures(request)
        const model = getModel(request.modelId)
        const requestId = request.requestId ?? `lumabri-${++fallbackRequestSequence}`
        const prompt = renderHistory(request.history, {
          mode: model.config.historyMode,
          maxPromptBytes: model.config.maxPromptBytes
        })
        const decoder = new Utf8ChunkDecoder()
        const run = model.gateway.generate({ requestId, prompt })
        const buffered: unknown[] = []
        let sequence = 0
        let fullText = ''

        const send = (events: unknown[]): CompletionResponse | null => {
          if (request.stream) return { type: 'completionStream', events }
          buffered.push(...events)
          return null
        }

        try {
          let result = await run.next()
          while (!result.done) {
            const text = decoder.push(result.value)
            if (text) {
              fullText += text
              const events: unknown[] = [{ type: 'contentDelta', seq: sequence++, text }]
              if (request.emitRawDeltas) {
                events.push({ type: 'rawDelta', seq: sequence++, text })
              }
              const frame = send(events)
              if (frame) yield frame
            }
            result = await run.next()
          }

          const tail = decoder.finish()
          if (tail) {
            fullText += tail
            const events: unknown[] = [{ type: 'contentDelta', seq: sequence++, text: tail }]
            if (request.emitRawDeltas) {
              events.push({ type: 'rawDelta', seq: sequence++, text: tail })
            }
            const frame = send(events)
            if (frame) yield frame
          }

          const stats = selectStats(result.value)
          const terminal: unknown[] = []
          if (Object.keys(stats).length) {
            terminal.push({ type: 'completionStats', seq: sequence++, stats })
          }
          terminal.push({
            type: 'completionDone',
            seq: sequence++,
            stopReason: 'eos',
            raw: { fullText }
          })
          if (!request.stream) buffered.push(...terminal)
          yield {
            type: 'completionStream',
            done: true,
            events: request.stream ? terminal : buffered
          }
        } catch (error) {
          const cancelled = error instanceof GatewayCancelledError
          const terminal: Record<string, unknown> = {
            type: 'completionDone',
            seq: sequence++,
            ...(cancelled
              ? { stopReason: 'cancelled' }
              : {
                  stopReason: 'error',
                  error: { message: error instanceof Error ? error.message : String(error) }
                }),
            raw: { fullText }
          }
          if (!request.stream) buffered.push(terminal)
          yield {
            type: 'completionStream',
            done: true,
            events: request.stream ? [terminal] : buffered
          }
        } finally {
          await run.return({})
        }
      }
    }),

    lumabriCancel: defineHandler({
      requestSchema: sdkSchema(cancelRequestSchema),
      responseSchema: sdkSchema(cancelResponseSchema),
      streaming: false,
      cancel: { scope: 'none' },
      async handler(input): Promise<CancelResponse> {
        const request = input as CancelRequest
        return { cancelled: getModel(request.modelId).gateway.abort(request.requestId) }
      }
    }),

    lumabriStatus: defineHandler({
      requestSchema: sdkSchema(modelRequestSchema),
      responseSchema: sdkSchema(statusResponseSchema),
      streaming: false,
      cancel: { scope: 'none' },
      async handler(input): Promise<StatusResponse> {
        const request = input as ModelRequest
        return getModel(request.modelId).gateway.status()
      }
    })
  }
})

export default lumabriPlugin
