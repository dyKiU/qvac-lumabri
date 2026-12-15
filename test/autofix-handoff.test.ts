import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import {
  AUTOFIX_NEEDS_HUMAN_LABEL,
  PRIVATE_HANDOFF_VERIFICATION_ENABLED,
  evaluateAutomergeGate,
  verifyPrivateHandoffRecord,
  type PrivateHandoffRecord,
  type PullRequestSnapshot
} from '../scripts/autofix-handoff.mts'

const root = fileURLToPath(new URL('..', import.meta.url))

const baseSha = 'a'.repeat(40)
const otherSha = 'b'.repeat(40)

function makePr(overrides: Partial<PullRequestSnapshot> = {}): PullRequestSnapshot {
  return {
    repository: 'org/adapter',
    number: 105,
    body: '<!-- upstream-autofix -->\n\nRefresh upstream compatibility.',
    headRefName: 'cursor/upstream-compat-autofix-abcd',
    headSha: baseSha,
    isDraft: false,
    isCrossRepository: false,
    files: ['contracts.json', 'README.md'],
    ...overrides
  }
}

function makeRecord(overrides: Partial<PrivateHandoffRecord> = {}): PrivateHandoffRecord {
  return {
    repository: 'org/adapter',
    prNumber: 105,
    headSha: baseSha,
    agentId: 'agent_123',
    runId: 'run_456',
    workflowRunId: '999999',
    createdAt: '2026-12-09T00:00:00Z',
    ...overrides
  }
}

test('private-record autofix verification is disabled by default', () => {
  assert.equal(PRIVATE_HANDOFF_VERIFICATION_ENABLED, false)
})

test('autofix PR requires manual merge even if a legacy PR-body token is present', () => {
  const legacyBody = [
    '<!-- upstream-autofix -->',
    `<!-- upstream-autofix-token:${'0'.repeat(64)} -->`
  ].join('\n')
  const decision = evaluateAutomergeGate(makePr({ body: legacyBody }), {
    privateRecord: makeRecord()
  })
  assert.deepEqual(decision, {
    action: 'manual-merge-required',
    label: AUTOFIX_NEEDS_HUMAN_LABEL,
    reason: 'Autofix auto-merge is disabled until private-record verification is enabled'
  })
})

test('pin-refresh markers alone never authorize merge', () => {
  const decision = evaluateAutomergeGate(
    makePr({
      headRefName: 'cursor/upstream-pins-12345',
      body: '<!-- upstream-pin-refresh -->\n\nUpdate dev-next pins.'
    })
  )
  assert.equal(decision.action, 'skip')
  const mixed = makePr({ headRefName: 'cursor/upstream-pins-12345', body: '<!-- upstream-pin-refresh --> <!-- upstream-autofix -->' })
  assert.equal(evaluateAutomergeGate(mixed).action, 'manual-merge-required')
})

test('private-record verification requires exact PR number and exact head commit SHA', () => {
  const pr = makePr()

  assert.equal(verifyPrivateHandoffRecord(makeRecord(), pr).ok, true)
  assert.equal(verifyPrivateHandoffRecord(makeRecord({ prNumber: 106 }), pr).ok, false)
  assert.equal(verifyPrivateHandoffRecord(makeRecord({ headSha: otherSha }), pr).ok, false)
  assert.equal(verifyPrivateHandoffRecord(makeRecord({ consumed: true }), pr).ok, false)
  assert.equal(verifyPrivateHandoffRecord(null, pr).ok, false)

  assert.equal(verifyPrivateHandoffRecord(makeRecord({ repository: 'other/adapter' }), pr).ok, false)
  const enabledOk = evaluateAutomergeGate(pr, {
    privateRecordVerificationEnabled: true,
    privateRecord: makeRecord()
  })
  assert.equal(enabledOk.action, 'queue-automerge')

  const enabledMismatch = evaluateAutomergeGate(pr, {
    privateRecordVerificationEnabled: true,
    privateRecord: makeRecord({ headSha: otherSha })
  })
  assert.equal(enabledMismatch.action, 'manual-merge-required')
  assert.equal(enabledMismatch.label, AUTOFIX_NEEDS_HUMAN_LABEL)
})

test('upstream-autofix workflow masks token, omits token from PR prompt, and never dumps full API response', async () => {
  const workflow = await readFile(
    path.join(root, '.github', 'workflows', 'upstream-autofix.yml'),
    'utf8'
  )

  assert.equal(
    workflow.includes('upstream-autofix-token:'),
    false,
    'upstream-autofix.yml must not instruct the agent to put a token in the PR'
  )
  assert.equal(
    /echo\s+"\$response"\s*\|\s*jq\s+\./.test(workflow),
    false,
    'upstream-autofix.yml must not print the full Cursor API response'
  )
  assert.match(
    workflow,
    /handoff_token=\$\(openssl rand -hex 32\)\n\s+echo "::add-mask::\$\{handoff_token\}"/,
    'upstream-autofix.yml must mask the generated token immediately after creation'
  )
  assert.equal(
    /handoff_token.*GITHUB_(OUTPUT|ENV|STEP_SUMMARY)/.test(workflow),
    false,
    'upstream-autofix.yml must not pass the token through workflow outputs, env, or step summary'
  )
})

test('upstream-automerge workflow rejects PR-body tokens and labels autofix PRs for manual merge', async () => {
  const workflow = await readFile(
    path.join(root, '.github', 'workflows', 'upstream-automerge.yml'),
    'utf8'
  )

  assert.equal(
    workflow.includes('upstream-autofix-token:'),
    false,
    'upstream-automerge.yml must not read or accept PR-body tokens'
  )
  assert.equal(
    /\bcurl\b/.test(workflow) || /\b(mergeToken|handoffToken|CURSOR_API_KEY)\b/.test(workflow),
    false,
    'upstream-automerge.yml must not auto-merge autofix PRs via Cursor API token matching'
  )
  assert.equal(
    workflow.includes(AUTOFIX_NEEDS_HUMAN_LABEL),
    true,
    'upstream-automerge.yml must apply the autofix:needs-human label to autofix PRs'
  )
})

test('upstream-pin-refresh workflow does not depend on any autofix handoff token', async () => {
  const workflow = await readFile(
    path.join(root, '.github', 'workflows', 'upstream-pin-refresh.yml'),
    'utf8'
  )

  assert.equal(workflow.includes('upstream-autofix-token'), false)
  assert.equal(workflow.includes('mergeToken'), false)
  assert.equal(workflow.includes('handoffToken'), false)
})
