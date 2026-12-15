import assert from 'node:assert/strict'
import test from 'node:test'
import { auditOK, allowedUpdate, checkAction, checkLock, checkPR, classify, passedRun, trustedPinRun, validCommit } from '../scripts/maintenance.mjs'

const repo = 'org/adapter'
const sha = 'a'.repeat(40)
const base = 'b'.repeat(40)
const pr = { number: 123, state: 'open', draft: false, commits: 1,
  head: { repo: {full_name: repo}, sha, ref: 'dependabot/npm_and_yarn/tool' },
  base: { repo: {full_name: repo}, sha: base, ref: 'main' } }
test('only the exact same-repository PR and current main qualify', () => {
  const ok = change => checkPR({...pr, ...change}, repo, 123, sha, base)
  assert.ok(ok({}))
  for (const change of [{draft:true}, {number:124}, {commits:2}, {head:{...pr.head,sha:base}},
    {head:{...pr.head,repo:{full_name:'fork/repo'}}}, {base:{...pr.base,sha}}, {state:'closed'}]) {
    assert.ok(!ok(change))
  }
  const commit = {author:{id:49699333},committer:{id:19864447},commit:{verification:{verified:true,reason:'valid'}}}
  assert.ok(validCommit(commit))
  assert.ok(!validCommit({...commit,author:{id:42}}))
  assert.ok(!validCommit({...commit,commit:{verification:{verified:false}}}))
})

test('review each dependency, including transitive and grouped changes', () => {
  assert.ok(allowedUpdate('typescript','5.9.2','5.9.3'))
  assert.ok(allowedUpdate('@types/node','20.19.1','20.19.2'))
  for (const name of ['zod','bare-runtime','@qvac/sdk','@qvac/cli','typescript','@types/node']) {
    assert.ok(!allowedUpdate(name,'5.9.1','5.10.0'))
  }
  assert.ok(!allowedUpdate('bare-subprocess','6.2.2','7.0.0'))
  assert.ok(!allowedUpdate('tsx','4.5.0','4.4.0'))
  const pkg = {version:'1.0.0',dependencies:{},devDependencies:{},name:'adapter'}
  const lock = v => ({packages:{'':pkg,'node_modules/example':{version:v,resolved:'https://registry.npmjs.org/example/-/example-'+v+'.tgz',integrity:'sha512-'+ 'a'.repeat(86)+'=='}}})
  const from = lock('1.0.0')
  const to = lock('1.0.1')
  assert.equal(checkLock(pkg,pkg,from,to).length,1)
  for (const bad of [{hasInstallScript:true},{resolved:'https://elsewhere.invalid/a.tgz'},{link:true}]) {
    const changed = structuredClone(to)
    Object.assign(changed.packages['node_modules/example'],bad)
    assert.throws(() => checkLock(pkg,pkg,from,changed))
  }
  to.packages['node_modules/zod'] = {version:'4.9.0'}
  assert.throws(() => checkLock(pkg,pkg,from,to))
  assert.throws(() => checkLock(pkg,{...pkg,scripts:{test:'other'}},from,lock('1.0.1')))
})

test('only pinned action reference updates on identical steps', () => {
  const line = '  - uses: actions/checkout@'+base+' # v7.0.0'
  const next = line.replace(base,sha).replace('v7.0.0','v7.0.1')
  assert.equal(checkAction(line,next).sha,sha)
  for (const bad of [next.replace(sha,'main'),next.replace('actions/','other/'),next+'\n  - run: echo no',next.replace('v7','v8')]) {
    assert.throws(() => checkAction(line,bad))
  }
})

test('require both canary families, separate drift, bootstrap and repair', () => {
  const jobs = ['Resolve canary contracts','Candidate release freshness','Detect Lumabri / Colibri changes',
    'QVAC SDK / dev-next','QVAC SDK / upstream-head','Lumabri + Colibri / dev-next','Lumabri + Colibri / upstream-head','Published candidate SDK and CLI']
    .map(name => ({name,conclusion:'success'}))
  jobs[1].conclusion='failure'
  assert.equal(classify(jobs),'pins')
  assert.equal(classify(jobs.slice(0,-1)),null)
  jobs[3].conclusion='failure'
  jobs[3].steps=[{name:'Checkout adapter',conclusion:'failure'}]
  assert.equal(classify(jobs),null)
  jobs[3].steps[0].name='Exercise adapter against upstream SDK'
  assert.equal(classify(jobs),'repair')
})

test('audit rejects severe, malformed and operational failures', () => {
  const report = {auditReportVersion:2,vulnerabilities:{},metadata:{vulnerabilities:{info:0,low:0,moderate:0,high:0,critical:0,total:0}}}
  assert.ok(auditOK(report,0))
  assert.ok(!auditOK(report,1))
  assert.ok(!auditOK({},0))
  assert.ok(!auditOK({...report,error:{}},0))
  report.metadata.vulnerabilities.high=1
  assert.ok(!auditOK(report,0))
})

test('successful checks on old revisions and other PRs cannot qualify a merge', () => {
  const run = {event:'pull_request',conclusion:'success',head_sha:sha,path:'.github/workflows/ci.yml',
    head_repository:{full_name:repo},pull_requests:[pr]}
  const pass = change => passedRun({...run,...change},repo,'ci.yml',123,sha,base)
  assert.ok(pass({}))
  for (const change of [{event:'push'}, {head_sha:base}, {conclusion:'cancelled'}, {path:'other.yml'},
    {pull_requests:[{...pr,number:122}]}, {pull_requests:[{...pr,base:{sha}}]}]) assert.ok(!pass(change))
})

test('pin provenance requires a successful opener on the exact base and no repair marker', () => {
  const opener = {id:123,path:'.github/workflows/upstream-pin-refresh.yml',event:'workflow_run',
    conclusion:'success',head_sha:base,head_branch:'main'}
  const pin = {head:{ref:'cursor/upstream-pins-123'},user:{type:'Bot',login:'pins[bot]'},body:'<!-- upstream-pin-refresh -->'}
  const pass = (change, request=pin) => trustedPinRun({...opener,...change},base,'pins[bot]',request)
  assert.ok(pass({}))
  for (const change of [{id:124},{head_sha:sha},{conclusion:'failure'},{path:'other.yml'}]) assert.ok(!pass(change))
  assert.ok(!pass({},{...pin,user:{type:'Bot',login:'other[bot]'}}))
  assert.ok(!pass({},{...pin,body:pin.body+'<!-- upstream-autofix -->'}))
})
