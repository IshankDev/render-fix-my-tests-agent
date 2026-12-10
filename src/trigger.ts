// Usage: tsx src/trigger.ts <jobId> [autoApprove=1] [inject=point:kind,...]
import { Render } from '@renderinc/sdk'
import { writeFileSync, mkdirSync, readFileSync } from 'node:fs'
import { scrub } from './scrub.js'
const [jobId, autoApprove = '1', inject = ''] = process.argv.slice(2)
mkdirSync('./runs', { recursive: true })
const injectMap = Object.fromEntries(inject.split(',').filter(Boolean).map((x) => x.split(':')))
const GATE = (process.env.GATE ?? 'file') as 'file' | 'github'
// TARGET=fork: slugify broken-counter branch on IshankDev/slugify (already reverted and squashed)
const job = (GATE === 'github' || process.env.TARGET === 'fork')
  ? { jobId, repoUrl: 'https://github.com/IshankDev/slugify', branch: 'broken-counter', gate: GATE, gateRepo: 'IshankDev/slugify',
      sourceFiles: ['index.js'], testFile: 'test.js', testCmd: 'npx ava', maxIterations: 5,
      approvalPolls: Number(process.env.APPROVAL_POLLS ?? 288), approvalSleep: process.env.APPROVAL_SLEEP ?? '5m' }
  : { jobId, repoUrl: 'https://github.com/sindresorhus/slugify', fixCommit: '6d975013', gate: GATE,
      sourceFiles: ['index.js'], testFile: 'test.js', testCmd: 'npx ava', maxIterations: 5,
      approvalPolls: Number(process.env.APPROVAL_POLLS ?? 6), approvalSleep: process.env.APPROVAL_SLEEP ?? '10s' }
Object.assign(job, inject ? { inject: injectMap } : {}, process.env.PLANNER_MODEL ? { plannerModel: process.env.PLANNER_MODEL } : {})
const render = new Render({ useLocalDev: process.env.LOCAL !== '0' } as any)
const t0 = Date.now()
const LOCALDEV = process.env.LOCAL !== '0'
// The local dev server only serves task-run endpoints (startFlow 404s there), so flows are started as tasks locally.
const run: any = LOCALDEV ? await render.workflows.startTask('fixFailingTests' as any, [job] as any) : await render.workflows.startFlow(process.env.FLOW_SLUG ?? 'fixFailingTests', [job] as any)
const runId = run.id ?? run.taskRunId
const get = async (): Promise<any> => LOCALDEV ? await (render.workflows as any).getTaskRun(runId) : await render.workflows.getFlowRun(runId)
console.log('started', runId)
let d: any = await get()
let approvedAt = 0
while (!['succeeded', 'completed', 'failed', 'canceled'].includes(d.status)) {
  await new Promise((r) => setTimeout(r, 1000))
  d = await get()
  // Simulated human: approve once the agent is waiting (first checkApproval recorded)
  if (autoApprove === '1' && !approvedAt && readFileSync('./runs/events.jsonl','utf8').includes(`"jobId":"${jobId}","step":"checkApproval-1"`)) {
    writeFileSync(`./approvals/${jobId}.approved`, new Date().toISOString()); approvedAt = Date.now()
  }
}
const out = { jobId, flowRunId: runId, status: d.status, wallMs: Date.now() - t0, approvedAfterMs: approvedAt ? approvedAt - t0 : null, details: d }
writeFileSync(`./runs/run-${jobId}.json`, scrub(JSON.stringify(out, null, 2)))
console.log(scrub(JSON.stringify({ status: d.status, wallMs: out.wallMs, result: d.results ?? d.result }, null, 1)).slice(0, 4000))
