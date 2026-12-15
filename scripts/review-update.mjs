// Run from the trusted default branch. Inspect Git objects without checking out PR files.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { checkAction, checkLock, checkPR, passedRun, trustedPinRun, validCommit } from './maintenance.mjs'

const { GITHUB_REPOSITORY: repo, GITHUB_EVENT_PATH: event, PIN_LOGIN, ENABLED_AFTER } = process.env
const run = JSON.parse(readFileSync(event)).workflow_run
const sha = run.head_sha
const number = run.pull_requests[0]?.number
const base = git('rev-parse','HEAD').trim()
const root = 'repos/'+repo
const pulls = root+'/pulls/'+number
const shaRE = /^[0-9a-f]{40}$/

function git(...args) {
  return execFileSync('git',args,{encoding:'utf8',maxBuffer:2**21})
}
function api(path, method='GET', data) {
  const args = ['api',path,'-X',method,...(data ? ['--input','-'] : [])]
  return JSON.parse(execFileSync('gh',args,{input:JSON.stringify(data),encoding:'utf8',maxBuffer:2**22}))
}
function snapshot() {
  const pr = api(pulls)
  assert(checkPR(pr,repo,number,sha,base))
  assert(pr.head.ref === run.head_branch && pr.mergeable_state === 'clean')
  assert(api(root+'/commits/main').sha === base)
  return pr
}
function checks() {
  for (const file of ['ci.yml','security.yml','upstream.yml']) {
    const path = root+'/actions/workflows/'+file+'/runs?event=pull_request&head_sha='+sha
    const latest = api(path).workflow_runs.find(r => r.pull_requests.some(p => p.number === number))
    if (!passedRun(latest,repo,file,number,sha,base)) return false
    const jobs = api(root+'/actions/runs/'+latest.id+'/jobs?per_page=100')
    if (!jobs.total_count || jobs.total_count !== jobs.jobs.length ||
        jobs.jobs.some(j => j.conclusion !== 'success')) return false
  }
  return true
}
function content(ref,path) {
  return git('show',ref+':'+path)
}
function json(ref,path) {
  const raw = content(ref,path)
  const value = JSON.parse(raw)
  assert(raw === JSON.stringify(value,null,2)+'\n')
  return value
}
async function dependencies(files) {
  assert(files.includes('package-lock.json') && files.every(p => ['package.json','package-lock.json'].includes(p)))
  const updates = checkLock(json(base,'package.json'),json(sha,'package.json'),
    json(base,'package-lock.json'),json(sha,'package-lock.json'))
  for (const item of updates) {
    const response = await fetch('https://registry.npmjs.org/'+encodeURIComponent(item.name)+'/'+item.version,
      {redirect:'error',signal:AbortSignal.timeout(10000)})
    assert(response.ok)
    const pkg = await response.json()
    assert(pkg.name === item.name && pkg.version === item.version && pkg.dist.tarball === item.resolved &&
      pkg.dist.integrity === item.integrity && !['preinstall','install','postinstall'].some(k => pkg.scripts?.[k]))
  }
}
function actions(files) {
  for (const path of files) {
    assert(/^\.github\/workflows\/[\w-]+\.ya?ml$/.test(path))
    const old = content(base,path).split('\n')
    const lines = content(sha,path).split('\n')
    assert(old.length === lines.length)
    for (const [i,line] of lines.entries()) {
      if (line === old[i]) continue
      const update = checkAction(old[i],line)
      assert(api('repos/'+update.repo+'/commits/'+update.tag).sha === update.sha)
    }
  }
}
function pins(pr, files) {
  const match = /^cursor\/upstream-pins-(\d+)$/.exec(pr.head.ref)
  assert(match)
  const opener = api(root+'/actions/runs/'+match[1])
  assert(trustedPinRun(opener,base,PIN_LOGIN,pr))
  // Rebuild both files from trusted code and current upstream metadata. Patch edits require review.
  assert(files.includes('contracts.json') && files.every(p => ['contracts.json','README.md'].includes(p)))
  for (const [script,...args] of [['refresh-candidate-pins'],['render-contracts','--write']]) {
    execFileSync(process.execPath,['--experimental-strip-types','scripts/'+script+'.mts',...args],{
      env:{PATH:process.env.PATH},stdio:'pipe'
    })
  }
  for (const path of ['contracts.json','README.md']) assert(readFileSync(path,'utf8') === content(sha,path))
}
async function main() {
  if (run.event !== 'pull_request' || run.pull_requests.length !== 1 || !Number.isSafeInteger(number) ||
      !shaRE.test(sha) || run.head_repository?.full_name !== repo) return
  const pr = api(pulls)
  if (pr.draft || pr.head.sha !== sha || pr.head.repo?.full_name !== repo || pr.state !== 'open' || pr.base.ref !== 'main') return
  if (pr.head.ref.startsWith('cursor/') && (!pr.head.ref.startsWith('cursor/upstream-pins-') ||
      /upstream-autofix|CURSOR_AGENT/i.test(pr.body) || !PIN_LOGIN || pr.user.login !== PIN_LOGIN)) {
    api(root+'/issues/'+number+'/labels','POST',{labels:['autofix:needs-human']})
    return
  }
  if (run.conclusion !== 'success' || !(Date.parse(pr.created_at) > Date.parse(ENABLED_AFTER)) || !checkPR(pr,repo,number,sha,base)) return
  const dependabot = pr.user.id === 49699333 && pr.user.login === 'dependabot[bot]' && pr.user.type === 'Bot'
  if (!dependabot && (!PIN_LOGIN || pr.user.login !== PIN_LOGIN)) return
  if (!checks()) return
  const commit = api(root+'/commits/'+sha)
  assert(commit.parents.length === 1 && commit.parents[0].sha === base)
  git('fetch','--no-tags','--depth=2','https://github.com/'+repo+'.git',sha)
  const diff = git('diff','--raw','-z','--no-renames',base,sha).split('\0')
  assert(diff.pop() === '' && diff.length > 0 && diff.length === 2*pr.changed_files)
  const files = []
  for (let i=0;i<diff.length;i+=2) {
    assert(/^:100644 100644 [a-f0-9]+ [a-f0-9]+ M$/.test(diff[i]))
    files.push(diff[i+1])
  }
  if (dependabot) {
    assert(validCommit(commit))
    if (pr.head.ref.startsWith('dependabot/github_actions/')) actions(files)
    else {
      assert(pr.head.ref.startsWith('dependabot/npm_and_yarn/'))
      await dependencies(files)
    }
  } else pins(pr,files)

  const current = snapshot()
  assert(current.user.id === pr.user.id && current.body === pr.body)
  const reviews = api(pulls+'/reviews?per_page=100')
  assert(reviews.length < 100 && !reviews.some(r => r.state === 'CHANGES_REQUESTED'))
  if (dependabot) {
    if (!reviews.some(r => r.user.login === 'github-actions[bot]' && r.commit_id === sha && r.state === 'APPROVED')) {
      api(pulls+'/reviews','POST',{event:'APPROVE',commit_id:sha})
    }
  }
  assert(checks())
  const final = snapshot()
  assert(final.user.id === pr.user.id && final.body === pr.body)
  assert(api(pulls+'/merge','PUT',{sha,merge_method:'squash'}).merged)
  console.log('Merged verified update #'+number+' at '+sha)
}

main().catch(() => {
  console.error('Update requires manual review. No automatic retry or bypass.')
  process.exitCode = 1
})
