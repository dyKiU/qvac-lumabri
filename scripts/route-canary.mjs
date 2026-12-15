import { execFileSync } from 'node:child_process'
import { appendFileSync, readFileSync } from 'node:fs'
import { classify } from './maintenance.mjs'

const {GITHUB_REPOSITORY: repo, GITHUB_SHA: sha, GITHUB_EVENT_PATH: event, GITHUB_OUTPUT: output} = process.env
const api = path => JSON.parse(execFileSync('gh',['api','repos/'+repo+'/'+path],{encoding:'utf8'}))
const run = JSON.parse(readFileSync(event)).workflow_run
const latest = api('actions/workflows/upstream.yml/runs?branch=main&per_page=1').workflow_runs[0]
if (run.path === '.github/workflows/upstream.yml' && run.id === latest.id &&
    run.run_attempt === latest.run_attempt && latest.conclusion === 'failure' &&
    run.head_sha === sha && api('commits/main').sha === sha) {
  const jobs = api('actions/runs/'+run.id+'/jobs?per_page=100')
  if (jobs.jobs.length !== jobs.total_count) throw Error('Incomplete jobs')
  const route = classify(jobs.jobs)
  if (route) appendFileSync(output,'route='+route+'\n')
}
