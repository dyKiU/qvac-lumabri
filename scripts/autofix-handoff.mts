export const AUTOFIX_NEEDS_HUMAN_LABEL = 'autofix:needs-human'

export const ALLOWED_AUTOMERGE_FILES = [
  'contracts.json',
  'README.md',
  'native/lumabri-gateway-main.patch'
] as const

/**
 * Private-record verification for autofix PR auto-merge is intentionally disabled
 * until a private store inaccessible to public repository readers records the
 * exact PR number and head commit SHA for each launched agent run.
 */
export const PRIVATE_HANDOFF_VERIFICATION_ENABLED = false

const SHA_PATTERN = /^[0-9a-f]{40}$/
const PIN_REFRESH_MARKER = '<!-- upstream-pin-refresh -->'
const AUTOFIX_MARKER = '<!-- upstream-autofix -->'
const CURSOR_AGENT_BODY_MARKER = '<!-- CURSOR_AGENT_PR_BODY_BEGIN -->'

export interface PullRequestSnapshot {
  repository: string
  number: number
  body: string
  headRefName: string
  headSha: string
  isDraft: boolean
  isCrossRepository: boolean
  files: string[]
}

export interface PrivateHandoffRecord {
  repository: string
  prNumber: number
  headSha: string
  agentId: string
  runId: string
  workflowRunId: string
  createdAt: string
  consumed?: boolean
}

export interface AutomergeGateOptions {
  privateRecordVerificationEnabled?: boolean
  privateRecord?: PrivateHandoffRecord | null
}

export type AutomergeDecision =
  | { action: 'queue-automerge'; kind: 'pin-refresh' | 'autofix'; reason: string }
  | { action: 'manual-merge-required'; label: string; reason: string }
  | { action: 'skip'; reason: string }

function hasOnlyAllowedFiles(files: string[]): boolean {
  if (files.length === 0) return false
  const allowed = new Set<string>(ALLOWED_AUTOMERGE_FILES)
  return files.every((file) => allowed.has(file))
}

export function verifyPrivateHandoffRecord(
  record: PrivateHandoffRecord | null | undefined,
  pr: Pick<PullRequestSnapshot, 'repository' | 'number' | 'headRefName' | 'headSha'>
): { ok: boolean; reason: string } {
  if (!record) {
    return { ok: false, reason: 'No private handoff record found for this PR' }
  }
  if (!pr.repository || record.repository !== pr.repository) {
    return { ok: false, reason: 'Repository mismatch' }
  }
  if (record.consumed) {
    return { ok: false, reason: 'Private handoff record has already been consumed' }
  }
  if (!pr.headRefName.startsWith('cursor/')) {
    return { ok: false, reason: 'Head branch is not a cursor/* branch' }
  }
  if (!SHA_PATTERN.test(pr.headSha) || !SHA_PATTERN.test(record.headSha)) {
    return { ok: false, reason: 'Head commit SHA is invalid' }
  }
  if (record.prNumber !== pr.number) {
    return { ok: false, reason: 'Private handoff record PR number does not match' }
  }
  if (record.headSha !== pr.headSha) {
    return { ok: false, reason: 'Private handoff record head commit SHA does not match' }
  }
  return { ok: true, reason: 'Exact PR number and head commit SHA matched private handoff record' }
}

export function evaluateAutomergeGate(
  pr: PullRequestSnapshot,
  options: AutomergeGateOptions = {}
): AutomergeDecision {
  if (pr.isDraft) {
    return { action: 'skip', reason: 'Draft PR' }
  }
  if (pr.isCrossRepository) {
    return { action: 'skip', reason: 'Cross-repository PR' }
  }
  if (!pr.headRefName.startsWith('cursor/')) {
    return { action: 'skip', reason: 'Head branch is not a cursor/* branch' }
  }

  const isPinRefresh = pr.body.includes(PIN_REFRESH_MARKER)
  const isAutofix =
    pr.body.includes(AUTOFIX_MARKER) || pr.body.includes(CURSOR_AGENT_BODY_MARKER)

  if (isPinRefresh && !isAutofix) {
    if (!pr.headRefName.startsWith('cursor/upstream-pins-')) {
      return {
        action: 'skip',
        reason: 'Pin refresh marker is only valid on cursor/upstream-pins-* branches'
      }
    }
    if (!hasOnlyAllowedFiles(pr.files)) {
      return { action: 'skip', reason: 'PR changes files outside the auto-merge allowlist' }
    }
    return { action: 'skip', reason: 'Pin refresh requires live provenance and regenerated files' }
  }

  if (!isAutofix) {
    return { action: 'skip', reason: 'Missing upstream pin-refresh or autofix marker' }
  }

  const enabled =
    options.privateRecordVerificationEnabled ?? PRIVATE_HANDOFF_VERIFICATION_ENABLED
  if (!enabled) {
    return {
      action: 'manual-merge-required',
      label: AUTOFIX_NEEDS_HUMAN_LABEL,
      reason: 'Autofix auto-merge is disabled until private-record verification is enabled'
    }
  }

  if (!hasOnlyAllowedFiles(pr.files)) {
    return {
      action: 'manual-merge-required',
      label: AUTOFIX_NEEDS_HUMAN_LABEL,
      reason: 'Autofix PR changes files outside the auto-merge allowlist'
    }
  }

  const verification = verifyPrivateHandoffRecord(options.privateRecord, pr)
  if (!verification.ok) {
    return {
      action: 'manual-merge-required',
      label: AUTOFIX_NEEDS_HUMAN_LABEL,
      reason: verification.reason
    }
  }

  return { action: 'queue-automerge', kind: 'autofix', reason: verification.reason }
}
