// Snapshot vs fresh clone+install, on the same cases. Usage: tsx src/snapbench.ts <cases.json> [K=5]
// For each case: fresh box -> prepareRepo (clone, revert fix, npm install) -> baseline test -> capture snapshot ->
// new box from snapshot -> verify repo -> baseline test. Snapshots are deleted at the end unless KEEP_SNAPS=1.
import { Render } from '@renderinc/sdk'
import { readFileSync, writeFileSync } from 'node:fs'
import { createBox, destroy } from './executor.js'
import * as S from './steps.js'
import { scrub } from './scrub.js'
const [file, K = '5'] = process.argv.slice(2)
const cases: any[] = JSON.parse(readFileSync(file, 'utf8')).slice(0, Number(K))
const s: any = new Render().sandboxes
const out: any = { startedAt: new Date().toISOString(), cases: [] }
const save = () => writeFileSync('./runs/snapbench.json', scrub(JSON.stringify(out, null, 2)))
const snaps: { case: string; id: string; group: string }[] = []
const live = new Set<string>()
try {
  for (const c of cases) {
    const job: any = { jobId: `snap-${c.case}`, repoUrl: c.repoUrl, fixCommit: c.fixCommit, gate: 'file', sourceFiles: c.sourceFiles, testFile: c.testFile, testCmd: c.testCmd, maxIterations: 1, approvalPolls: 0, approvalSleep: '10s' }
    const r: any = { case: c.case }
    let t = Date.now(); const a = await createBox(); live.add(a.id); r.freshCreateMs = a.ms
    t = Date.now(); await S.prepareRepo(job, a.id); r.freshPrepareMs = Date.now() - t
    t = Date.now(); const ft = await S.runTests(job, a.id, 'fresh'); r.freshTestMs = Date.now() - t; r.freshRed = !ft.passed
    r.freshReadyToRedMs = r.freshCreateMs + r.freshPrepareMs + r.freshTestMs
    t = Date.now(); const snap = await s.snapshots.create({ sandboxId: a.id, name: `ready-${c.case}`.slice(0, 60), kind: 'filesystem', wait: true }); r.captureMs = Date.now() - t
    const info = (await s.get?.(a.id).catch(() => null)) ?? {}
    const group = snap.sandboxGroupId ?? info.sandboxGroupId ?? process.env.SANDBOX_GROUP
    snaps.push({ case: c.case, id: snap.id, group }); r.snapshotSizeBytes = snap.sizeBytes ?? snap.size ?? null
    await destroy(a.id); live.delete(a.id)
    const sjob = { ...job, jobId: `snapuse-${c.case}`, snapshotId: snap.id }
    t = Date.now(); const b = await createBox({ snapshotId: snap.id }); live.add(b.id); r.snapCreateMs = b.ms
    t = Date.now(); await S.prepareRepo(sjob, b.id); r.snapPrepareMs = Date.now() - t
    t = Date.now(); const st = await S.runTests(sjob, b.id, 'snap'); r.snapTestMs = Date.now() - t; r.snapRed = !st.passed
    r.snapReadyToRedMs = r.snapCreateMs + r.snapPrepareMs + r.snapTestMs
    r.savedMs = r.freshReadyToRedMs - r.snapReadyToRedMs
    await destroy(b.id); live.delete(b.id)
    out.cases.push(r); save(); console.log(JSON.stringify(r))
  }
  writeFileSync('./runs/snapmap.json', JSON.stringify(Object.fromEntries(snaps.map((x) => [x.case, x.id])), null, 1))
} catch (e: any) {
  out.error = scrub(String(e?.message ?? e)).slice(0, 600); console.log('ERROR', out.error)
} finally {
  for (const id of live) await destroy(id).catch(() => {})
  out.snapshots = snaps.map((x) => ({ case: x.case, id: x.id, group: x.group }))
  if (process.env.KEEP_SNAPS !== '1') {
    out.teardown = []
    for (const x of snaps) { try { await s.snapshots.delete({ sandboxGroupId: x.group, snapshotId: x.id }); out.teardown.push(x.id + ' deleted') } catch (e: any) { out.teardown.push(x.id + ' ERR ' + e?.statusCode) } }
  }
  out.finishedAt = new Date().toISOString(); save()
}
