// Cold-start benchmark: default image vs imported node:22-bookworm vs filesystem snapshot.
// Usage: tsx src/coldstart.ts [runsPerVariant=10]
import { Render } from '@renderinc/sdk'
import { writeFileSync } from 'node:fs'
import { scrub } from './scrub.js'
const N = Number(process.argv[2] ?? 10)
const s: any = new Render().sandboxes
const out: any = { startedAt: new Date().toISOString(), plan: '1c-2g', N, setup: {}, variants: {} }
const save = () => writeFileSync('./runs/coldstart.json', scrub(JSON.stringify(out, null, 2)))
const pct = (a: number[], p: number) => { const b = [...a].sort((x, y) => x - y); return b[Math.min(b.length - 1, Math.ceil((p / 100) * b.length) - 1)] }
const live = new Set<string>()
async function cleanup() { for (const id of live) { try { await s.terminate(id) } catch {} } }
process.on('SIGINT', async () => { await cleanup(); process.exit(1) })

async function one(createArgs: any) {
  const t0 = performance.now()
  const sb = await s.create({ plan: '1c-2g', timeoutSeconds: 600, idleTimeoutSeconds: 300, wait: true, ...createArgs })
  live.add(sb.id)
  const tReady = performance.now()
  const r = await s.exec(sb.id, 'node -v || echo no-node; git --version || echo no-git; ls repo/node_modules 2>/dev/null | wc -l').result()
  const tExec = performance.now()
  await s.terminate(sb.id); live.delete(sb.id)
  const tTerm = performance.now()
  return { id: sb.id, createToRunningMs: Math.round(tReady - t0), createToFirstExecMs: Math.round(tExec - t0), aliveSec: (tTerm - t0) / 1000, probe: (r.stdout + r.stderr).trim() }
}
async function variant(name: string, args: any) {
  const runs: any[] = []
  for (let i = 0; i < N; i++) { runs.push(await one(args)); console.log(name, i + 1, runs[runs.length - 1].createToFirstExecMs, 'ms') ; out.variants[name] = { runs }; save() }
  const a = runs.map((r) => r.createToRunningMs), b = runs.map((r) => r.createToFirstExecMs)
  out.variants[name].summary = { createToRunning: { median: pct(a, 50), p95: pct(a, 95), min: Math.min(...a), max: Math.max(...a) }, createToFirstExec: { median: pct(b, 50), p95: pct(b, 95), min: Math.min(...b), max: Math.max(...b) }, totalSandboxSeconds: runs.reduce((x, r) => x + r.aliveSec, 0) }
  save()
}
try {
  const group = await s.createGroup({ name: 'fix-agent-bench', region: 'oregon' })
  out.setup.groupId = group.id
  const t0 = performance.now()
  const img = await s.images.import({ sandboxGroupId: group.id, name: 'node22', source: 'node:22-bookworm' })
  await s.images.waitUntilReady({ sandboxGroupId: group.id, imageId: img.id })
  out.setup.imageImportMs = Math.round(performance.now() - t0); out.setup.imageId = img.id; save()
  // Snapshot: node image + slugify cloned and npm-installed (what the agent actually needs).
  const prep = await s.create({ plan: '1c-2g', sandboxGroupId: group.id, image: 'node22', timeoutSeconds: 900, wait: true }); live.add(prep.id)
  const pr = await s.exec(prep.id, 'git clone -q https://github.com/sindresorhus/slugify repo && cd repo && npm install --no-audit --no-fund --ignore-scripts --loglevel=error && echo READY').result()
  out.setup.snapshotPrep = pr.stdout.trim().slice(-200)
  const t1 = performance.now()
  const snap = await s.snapshots.create({ sandboxId: prep.id, name: 'slugify-ready', kind: 'filesystem', wait: true })
  out.setup.snapshotCaptureMs = Math.round(performance.now() - t1); out.setup.snapshotId = snap.id
  await s.terminate(prep.id); live.delete(prep.id); save()
  await variant('default', { sandboxGroupId: group.id })
  await variant('image-node22-bookworm', { sandboxGroupId: group.id, image: 'node22' })
  await variant('snapshot-slugify-ready', { sandboxGroupId: group.id, snapshotId: snap.id, plan: undefined })
} catch (e: any) {
  out.error = { status: e.statusCode, message: scrub(String(e.message)).slice(0, 500) }; save(); console.log('ERROR', out.error)
} finally {
  await cleanup()
  const g = out.setup.groupId, td: any = {}
  if (g && out.setup.snapshotId) { try { await s.snapshots.delete({ sandboxGroupId: g, snapshotId: out.setup.snapshotId }); td.snapshot = 'deleted' } catch (e: any) { td.snapshot = 'ERR ' + e.statusCode } }
  if (g && out.setup.imageId) { try { await s.images.delete({ sandboxGroupId: g, imageId: out.setup.imageId }); td.image = 'deleted' } catch (e: any) { td.image = 'ERR ' + e.statusCode } }
  if (g) { try { await s.deleteGroup(g); td.group = 'deleted' } catch (e: any) { td.group = 'ERR ' + e.statusCode } }
  out.teardown = td; out.finishedAt = new Date().toISOString(); save(); console.log('teardown', td)
}
