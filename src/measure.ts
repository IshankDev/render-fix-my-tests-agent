// Measurements on deployed (or local) Workflows: task cold start (ping) and replay after a crash (replayDemo).
// Usage: tsx src/measure.ts <ping|replay> [n] ; LOCAL=0 FLOW_PREFIX=<workflow-slug> for Render.
import { Render } from '@renderinc/sdk'
import { writeFileSync, mkdirSync } from 'node:fs'
import { scrub } from './scrub.js'
const [what, nArg] = process.argv.slice(2)
const LOCAL = process.env.LOCAL !== '0'
const prefix = process.env.FLOW_PREFIX ? process.env.FLOW_PREFIX + '/' : ''
const render: any = new Render({ useLocalDev: LOCAL } as any)
mkdirSync('./runs', { recursive: true })
const pct = (a: number[], p: number) => { const b = [...a].sort((x, y) => x - y); return b[Math.min(b.length - 1, Math.ceil((p / 100) * b.length) - 1)] }
const tag = LOCAL ? 'local' : 'render'
if (what === 'ping') {
  const n = Number(nArg ?? 10), runs: any[] = []
  for (let i = 0; i < n; i++) {
    const t0 = Date.now()
    const r = await render.workflows.runTask(prefix + 'ping', [t0])
    const t1 = Date.now()
    const res = (r.results ?? r.result ?? [])[0] ?? r.results
    runs.push({ i, triggerToTaskStartMs: res?.startedAt ? res.startedAt - t0 : null, roundTripMs: t1 - t0, host: res?.host, id: r.id, status: r.status, apiStartedAt: r.startedAt, apiCompletedAt: r.completedAt })
    console.log(JSON.stringify(runs[runs.length - 1]))
    await new Promise((s) => setTimeout(s, Number(process.env.GAP_MS ?? 15000))) // let instances go cold between runs
  }
  const a = runs.map((r) => r.triggerToTaskStartMs).filter((x) => x != null), b = runs.map((r) => r.roundTripMs)
  const summary = { triggerToTaskStart: { median: pct(a, 50), p95: pct(a, 95), min: Math.min(...a), max: Math.max(...a) }, roundTrip: { median: pct(b, 50), p95: pct(b, 95), min: Math.min(...b), max: Math.max(...b) } }
  writeFileSync(`./runs/ping-${tag}-${Date.now()}.json`, scrub(JSON.stringify({ runs, summary, note: 'triggerToTaskStart uses box clock vs instance clock (clock skew possible); roundTrip is box-measured' }, null, 2)))
  console.log(JSON.stringify(summary))
} else if (what === 'replay' || what === 'sleep') {
  const flowName = what === 'sleep' ? 'sleepDemo' : 'replayDemo'
  const args: any[] = what === 'sleep' ? [] : [process.env.CRASH_MODE ?? 'exit']
  const jobId = `${tag}-${what}-${Date.now()}`
  const t0 = Date.now()
  const run = LOCAL ? await render.workflows.startTask(flowName, [jobId, ...args]) : await render.workflows.startFlow(prefix + flowName, [jobId, ...args])
  const id = run.id ?? run.taskRunId
  let d: any
  for (;;) { d = LOCAL ? await render.workflows.getTaskRun(id) : await render.workflows.getFlowRun(id); if (['succeeded', 'completed', 'failed', 'canceled'].includes(d.status)) break; await new Promise((s) => setTimeout(s, 1000)) }
  const out = { jobId, runId: id, status: d.status, wallMs: Date.now() - t0, details: d }
  writeFileSync(`./runs/${what}-${tag}-${t0}.json`, scrub(JSON.stringify(out, null, 2)))
  console.log(scrub(JSON.stringify(out, null, 1)).slice(0, 3000))
}
