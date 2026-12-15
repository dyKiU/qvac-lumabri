// Standard library only. Privileged jobs must never install or import PR code.
import assert from 'node:assert/strict'
import { isDeepStrictEqual } from 'node:util'

export function checkPR(pr, repo, number, sha, base) {
  return pr.number === number && pr.state === 'open' && pr.draft === false &&
    pr.head?.repo?.full_name === repo && pr.base?.repo?.full_name === repo &&
    pr.head.sha === sha && pr.base.sha === base && pr.base.ref === 'main' &&
    pr.commits === 1 && !pr.auto_merge && !pr.labels?.some(l => l.name === 'autofix:needs-human')
}

export function validCommit(c) {
  return c.author?.id === 49699333 && c.committer?.id === 19864447 &&
    c.commit.verification.verified && c.commit.verification.reason === 'valid'
}

export function allowedUpdate(name, before, after) {
  if (name.startsWith('@qvac/') || name === 'zod' || name.startsWith('bare-runtime')) return false
  if (![before, after].every(v => /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(v))) return false
  if (name === 'typescript' && !after.startsWith('5.9.')) return false
  if (name === '@types/node' && !after.startsWith('20.')) return false
  const [a,b,c] = before.split('.').map(Number)
  const [x,y,z] = after.split('.').map(Number)
  return x === a && ((y === b && z > c) || (x > 0 && y > b))
}

// Strict subset: no graph reshaping, lifecycle changes or unrelated metadata edits.
export function checkLock(pkg, next, lock, updated) {
  const expected = structuredClone(lock)
  const manifest = structuredClone(pkg)
  const updates = []
  for (const [path, old] of Object.entries(lock.packages)) {
    const item = updated.packages[path]
    if (!path || isDeepStrictEqual(old,item)) continue
    const name = path.split('node_modules/').at(-1)
    assert(/^(@[\w.-]+\/)?[\w.-]+$/.test(name) && allowedUpdate(name,old.version,item.version))
    assert(!item.link && !item.hasInstallScript && !item.name)
    const url = 'https://registry.npmjs.org/'+name+'/-/'+name.split('/').at(-1)+'-'+item.version+'.tgz'
    assert(item.resolved === url && /^sha512-[A-Za-z0-9+/]{86}==$/.test(item.integrity))
    expected.packages[path] = {...old,version:item.version,resolved:url,integrity:item.integrity}
    updates.push({name,...item})
    if (path !== 'node_modules/'+name) continue
    for (const group of ['dependencies','devDependencies']) {
      const current = pkg[group]?.[name]
      const target = next[group]?.[name]
      if (!current || current === target) continue
      const prefix = current.match(/^[~^]?/)[0]
      assert(current === prefix+old.version && target === prefix+item.version)
      manifest[group][name] = target
      expected.packages[''][group][name] = target
    }
  }
  assert(updates.length && isDeepStrictEqual(expected,updated) && isDeepStrictEqual(manifest,next))
  return updates
}

export function checkAction(old, line) {
  const pattern = /^( +-? *uses: )((?:actions|github|oven-sh)\/[\w./-]+)@([a-f0-9]{40}) # v(\d+\.\d+\.\d+)$/
  const [,prefix,action,prior,version] = old.match(pattern) ?? []
  const [,next,name,sha,tag] = line.match(pattern) ?? []
  assert(action && action === name && prefix === next && prior !== sha && allowedUpdate(action,version,tag))
  return {repo:action.split('/').slice(0,2).join('/'), sha, tag:'v'+tag}
}

export function classify(jobs) {
  const canaries = ['QVAC SDK','Lumabri + Colibri'].flatMap(family =>
    ['dev-next','upstream-head'].map(id => family+' / '+id))
  canaries.push('Published candidate SDK and CLI')
  const drift = ['Candidate release freshness','Detect Lumabri / Colibri changes']
  const result = name => jobs.find(j => j.name === name)?.conclusion
  if (result('Resolve canary contracts') !== 'success') return null
  const repairSteps = ['Apply Lumabri gateway patch','Build model host and expert peers',
    'Build the engine-neutral Segment integration','Test gateway','Prove local and RPC expert outputs match',
    'Exercise candidate packages','Build and pack upstream SDK workspace','Exercise adapter against upstream SDK']
  if (jobs.some(j => canaries.includes(j.name) && j.conclusion === 'failure' &&
    j.steps?.some(s => s.conclusion === 'failure' && repairSteps.includes(s.name)))) return 'repair'
  if (canaries.every(n => result(n) === 'success') && drift.some(n => result(n) === 'failure') &&
    drift.every(n => ['success','failure'].includes(result(n)))) return 'pins'
  return null
}

export function auditOK(report, status) {
  const counts = report?.metadata?.vulnerabilities
  if (status !== 0 || report?.error || report?.auditReportVersion !== 2 ||
      !counts || !report.vulnerabilities || Array.isArray(report.vulnerabilities) ||
      typeof report.vulnerabilities !== 'object') return false
  const levels = ['info','low','moderate','high','critical']
  const entries = Object.values(report.vulnerabilities)
  return entries.every(v => levels.includes(v?.severity)) && counts.total === entries.length &&
    levels.every(level => counts[level] === entries.filter(v => v.severity === level).length) &&
    counts.high === 0 && counts.critical === 0
}

export function passedRun(run, repo, file, number, sha, base) {
  return run?.event === 'pull_request' && run.conclusion === 'success' &&
    run.head_sha === sha && run.path === '.github/workflows/'+file &&
    run.head_repository?.full_name === repo && run.pull_requests.length === 1 &&
    run.pull_requests.some(p => p.number === number && p.head.sha === sha && p.base.sha === base)
}

export function trustedPinRun(opener, base, login, pr) {
  return Boolean(login && pr.user.type === 'Bot' && pr.user.login === login &&
    pr.head.ref === 'cursor/upstream-pins-'+opener.id &&
    opener.path === '.github/workflows/upstream-pin-refresh.yml' && opener.event === 'workflow_run' &&
    opener.conclusion === 'success' && opener.head_sha === base && opener.head_branch === 'main' &&
    pr.body?.includes('<!-- upstream-pin-refresh -->') && !/upstream-autofix|CURSOR_AGENT/i.test(pr.body))
}
