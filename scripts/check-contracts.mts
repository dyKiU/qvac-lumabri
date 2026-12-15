import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { GATEWAY_PROTOCOL_VERSION } from '../dist/lib/gateway-client.js'

interface PackageJson {
  version: string
  engines: { node: string }
  peerDependencies: { '@qvac/sdk': string; zod: string }
  devDependencies: { '@qvac/sdk': string; '@qvac/cli': string; zod: string; 'bare-runtime': string; typescript: string; '@types/node': string }
  files?: string[]
}

interface ContractMatrix {
  schemaVersion: number
  gateway: {
    supported: number[]
    preferred: number
  }
  runtime: {
    node: { range: string; tested: string[] }
    zod: { range: string; tested: string }
    numpy: string
    bare: string
  }
  repositories: {
    lumabri: string
    colibri: string
  }
  contracts: Contract[]
}

interface Contract {
  id: string
  status: string
  gatewayProtocol: number
  adapter: string
  primary?: boolean
  qvac: {
    sdk: string
    cli: string
    sourceRef: string
    sdkGitHead?: string
    cliGitHead?: string
    delegatedPluginRpc: boolean
  }
  lumabri: {
    sourceRef: string
    releaseBase?: string
    gatewayPatch: string
  }
  colibri: {
    sourceRef: string
    release?: string
  }
  nativeCapabilities: {
    segmentRuntime: boolean
    edgeRuntime: boolean
    glm53Text: boolean
    glm53Vision: boolean
    structuredToolSideband: boolean
  }
  proof: string[]
}

interface QvacConfig {
  plugins: string[]
}

const readJson = async (name: string): Promise<unknown> => JSON.parse(await readFile(new URL(`../${name}`, import.meta.url), 'utf8'))
const [pkg, matrix, qvacConfig, readme] = await Promise.all([
  readJson('package.json') as Promise<PackageJson>,
  readJson('contracts.json') as Promise<ContractMatrix>,
  readJson('qvac.config.json') as Promise<QvacConfig>,
  readFile(new URL('../README.md', import.meta.url), 'utf8')
])

const shaPattern = /^[0-9a-f]{40}$/
const exactVersionPattern = /^\d+\.\d+\.\d+$/
const bareRuntimePattern = /^bare-runtime@\d+\.\d+\.\d+$/
const allowedStatuses = new Set(['supported', 'candidate', 'edge'])
const requiredProof = new Set(['unit', 'bundle', 'gateway', 'native-build', 'token-identity'])
const nativeCapabilityFields = [
  'segmentRuntime',
  'edgeRuntime',
  'glm53Text',
  'glm53Vision',
  'structuredToolSideband'
] as const

function releaseLine(version: string): string {
  const match = /^(\d+)\.(\d+)\.\d+$/.exec(version)
  assert(match, `invalid package version: ${version}`)
  return `${match[1]}.${match[2]}.x`
}

function assertRef(contract: Contract, component: 'qvac' | 'lumabri' | 'colibri'): void {
  const ref = contract[component].sourceRef
  if (contract.status === 'edge') assert.equal(ref, 'main', `${contract.id}: ${component} edge ref`)
  else assert.match(ref, shaPattern, `${contract.id}: ${component} must use an exact SHA`)
}

assert.equal(matrix.schemaVersion, 1)
assert.deepEqual(matrix.gateway.supported, [matrix.gateway.preferred])
assert.equal(matrix.gateway.preferred, GATEWAY_PROTOCOL_VERSION)
assert.equal(pkg.engines.node, matrix.runtime.node.range)
assert.deepEqual(matrix.runtime.node.tested, ['20', '22'])
assert.equal(pkg.peerDependencies.zod, matrix.runtime.zod.range)
assert.equal(pkg.devDependencies.zod, matrix.runtime.zod.tested)
assert.match(pkg.devDependencies.typescript, /^5\.9\.\d+$/)
assert.match(pkg.devDependencies['@types/node'], /^20\.\d+\.\d+$/)
assert.match(matrix.runtime.numpy, exactVersionPattern)
assert.equal('bare-runtime@' + pkg.devDependencies['bare-runtime'], matrix.runtime.bare)
assert.match(matrix.runtime.bare, bareRuntimePattern, 'runtime.bare must be an exact bare-runtime pin')
assert(readme.includes(matrix.runtime.bare), 'README must document the pinned Bare runtime')
assert(qvacConfig.plugins.includes('@lumabri/qvac-adapter/plugin'))

const ids = new Set<string>()
for (const contract of matrix.contracts) {
  assert.match(contract.id, /^[a-z0-9]+(?:[.-][a-z0-9]+)*$/)
  assert(!ids.has(contract.id), `duplicate contract id: ${contract.id}`)
  ids.add(contract.id)
  assert(allowedStatuses.has(contract.status), `${contract.id}: invalid status`)
  assert(matrix.gateway.supported.includes(contract.gatewayProtocol), `${contract.id}: unsupported gateway protocol`)
  assert(contract.nativeCapabilities, `${contract.id}: missing native capabilities`)
  for (const capability of nativeCapabilityFields) {
    assert.equal(
      typeof contract.nativeCapabilities[capability],
      'boolean',
      `${contract.id}: native capability ${capability} must be explicit`
    )
  }
  assert.equal(
    typeof contract.qvac.delegatedPluginRpc,
    'boolean',
    `${contract.id}: delegated plugin RPC capability must be explicit`
  )
  assert.match(
    contract.lumabri.gatewayPatch,
    /^native\/[a-z0-9][a-z0-9.-]*\.patch$/,
    `${contract.id}: invalid Lumabri gateway patch path`
  )
  await readFile(new URL(`../${contract.lumabri.gatewayPatch}`, import.meta.url))
  for (const component of ['qvac', 'lumabri', 'colibri'] as const) assertRef(contract, component)
  if (contract.status !== 'edge') {
    assert.match(contract.qvac.sdkGitHead ?? '', shaPattern, `${contract.id}: missing QVAC SDK gitHead`)
    assert.match(contract.qvac.cliGitHead ?? '', shaPattern, `${contract.id}: missing QVAC CLI gitHead`)
  }
  assert(Array.isArray(contract.proof) && contract.proof.length > 0, `${contract.id}: missing proof`)
}

const supported = matrix.contracts.filter((contract) => contract.status === 'supported')
assert(supported.length > 0, 'current release must have a supported contract')
const primaryContracts = supported.filter((contract) => contract.primary)
assert.equal(primaryContracts.length, 1, 'current release must have exactly one primary contract')
const primary = primaryContracts[0]!
const candidate = matrix.contracts.find((contract) => contract.status === 'candidate')
assert(candidate, 'candidate contract is missing')
assert.equal(candidate.qvac.sourceRef, candidate.qvac.sdkGitHead)
const supportedSdkVersions = [...new Set(supported.map((contract) => contract.qvac.sdk))]
for (const contract of supported) {
  assert.equal(contract.adapter, releaseLine(pkg.version))
  assert.match(contract.qvac.sdk, exactVersionPattern)
  assert.match(contract.qvac.cli, exactVersionPattern)
  for (const proof of requiredProof) assert(contract.proof.includes(proof), `${contract.id}: missing ${proof} proof`)
}
assert.equal(pkg.peerDependencies['@qvac/sdk'], supportedSdkVersions.join(' || '))
assert.equal(pkg.devDependencies['@qvac/sdk'], primary.qvac.sdk)
assert.equal(pkg.devDependencies['@qvac/cli'], primary.qvac.cli)
assert(readme.includes('contracts.json'))
assert(readme.includes(primary.lumabri.sourceRef))
assert(readme.includes(primary.colibri.sourceRef))

for (const status of allowedStatuses) {
  assert(matrix.contracts.some((contract) => contract.status === status), `missing ${status} contract`)
}

process.stdout.write(`Contract matrix: PASS (${matrix.contracts.length} contracts)\n`)
