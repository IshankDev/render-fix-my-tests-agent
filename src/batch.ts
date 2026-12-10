// Fan-out run: tsx src/batch.ts <cases.json> [maxIterations=3] [snapshotMap.json]
// Starts ONE fixBatch flow run on Render; the flow dispatches one fixOne task per case (own compute, own sandbox).
import { Render } from '@renderinc/sdk'
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { scrub } from './scrub.js'
const [file, maxIt = '3', snapFile] = process.argv.slice(2)
const cases: any[] = JSON.parse(readFileSync(file, 'utf8'))
const snaps: Record<string, string> = snapFile ? JSON.parse(readFileSync(snapFile, 'utf8')) : {}
const models = (process.env.ROTATE_MODELS ?? 'gemini-3.5-flash,gemini-3-flash-preview,gemini-3.5-flash-lite').split(',')
const tag = process.env.BATCH_TAG ?? 'batch'
const jobs = cases.map((c, i) => ({
  jobId: `${tag}-${c.case}`, repoUrl: c.repoUrl, fixCommit: c.fixCommit, gate: 'file' as const,
  sourceFiles: c.sourceFiles, testFile: c.testFile, testCmd: c.testCmd, maxIterations: Number(maxIt),
  approvalPolls: 0, approvalSleep: '10s', plannerModel: models[i % models.length],
  ...(snaps[c.case] ? { snapshotId: snaps[c.case] } : {}),
}))
mkdirSync('./runs', { recursive: true })
const render = new Render()
const t0 = Date.now()
const run: any = await render.workflows.startFlow(process.env.FLOW_SLUG ?? 'fix-my-tests-agent/fixBatch', [jobs] as any)
console.log('started', run.id, 'jobs', jobs.length)
let d: any = await render.workflows.getFlowRun(run.id)
while (!['succeeded', 'completed', 'failed', 'canceled'].includes(d.status)) {
  await new Promise((r) => setTimeout(r, 5000))
  try { d = await render.workflows.getFlowRun(run.id) } catch (e: any) { console.log('poll error', e?.statusCode) }
}
const out = { tag, flowRunId: run.id, status: d.status, clientWallMs: Date.now() - t0, jobs: jobs.map((j) => ({ jobId: j.jobId, plannerModel: j.plannerModel, snapshot: Boolean(j.snapshotId) })), details: d }
writeFileSync(`./runs/batch-${tag}.json`, scrub(JSON.stringify(out, null, 2)))
console.log('done', d.status, 'clientWallMs', out.clientWallMs)
