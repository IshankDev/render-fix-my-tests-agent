// One small interface so the agent can run on a Render Sandbox or, when Sandboxes
// are unavailable, a local temp dir. Local mode is labelled everywhere it is used.
import { Render } from '@renderinc/sdk'
import { execFile } from 'node:child_process'
import { mkdtempSync, writeFileSync, rmSync, mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'

export type ExecResult = { exitCode: number; stdout: string; stderr: string; ms: number }
export const MODE = (process.env.EXECUTOR ?? 'render') as 'render' | 'local'

let _sbx: Render['sandboxes'] | undefined
const sbx = () => (_sbx ??= new Render().sandboxes)

export async function createBox(opts: { image?: string; snapshotId?: string; sandboxGroupId?: string } = {}): Promise<{ id: string; ms: number }> {
  const t0 = Date.now()
  if (MODE === 'local') return { id: 'local:' + mkdtempSync(join(tmpdir(), 'fixagent-')), ms: Date.now() - t0 }
  // A snapshot carries its own size, so plan is only set for fresh boxes (same call shape the cold-start bench used).
  const s = await sbx().create({ name: 'fix-tests-agent', ...(opts.snapshotId ? {} : { plan: '1c-2g' }), timeoutSeconds: 3600, idleTimeoutSeconds: 300, wait: true, ...opts } as any)
  return { id: s.id, ms: Date.now() - t0 }
}

export async function exec(id: string, cmd: string): Promise<ExecResult> {
  const t0 = Date.now()
  if (id.startsWith('local:')) {
    const cwd = id.slice(6)
    return await new Promise((res) => {
      execFile('bash', ['-lc', cmd], { cwd, maxBuffer: 32 << 20, env: { PATH: process.env.PATH!, HOME: cwd } }, (err, stdout, stderr) => {
        res({ exitCode: err ? ((err as any).code ?? 1) : 0, stdout, stderr, ms: Date.now() - t0 })
      })
    })
  }
  const r: any = await sbx().exec(id, cmd).result()
  return { exitCode: r.exitCode ?? r.exit_code ?? 0, stdout: r.stdout ?? '', stderr: r.stderr ?? '', ms: Date.now() - t0 }
}

export async function upload(id: string, path: string, data: string): Promise<void> {
  if (id.startsWith('local:')) {
    const p = path.startsWith('/') ? path : join(id.slice(6), path)
    mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, data); return
  }
  await sbx().upload(id, path, data)
}

export async function destroy(id: string): Promise<void> {
  if (id.startsWith('local:')) { rmSync(id.slice(6), { recursive: true, force: true }); return }
  await sbx().terminate(id)
}
