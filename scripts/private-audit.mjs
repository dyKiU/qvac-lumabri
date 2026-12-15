import { spawnSync } from 'node:child_process'
import { auditOK } from './maintenance.mjs'

const result = spawnSync('npm',['audit','--json','--audit-level=high'],{encoding:'utf8',maxBuffer:8*1024*1024})
let report
try { report = JSON.parse(result.stdout) } catch { /* Never log registry responses. */ }
if (!auditOK(report,result.status)) {
  console.error('Dependency audit failed. Review alerts and reproduce in a private terminal.')
  process.exitCode = 1
}
