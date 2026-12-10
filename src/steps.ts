import { GoogleGenAI } from '@google/genai'
import { existsSync } from 'node:fs'
import { hostname } from 'node:os'
import { createBox, exec, upload, destroy, MODE } from './executor.js'
import { event } from './log.js'
import { scrub } from './scrub.js'
import * as GH from './github.js'

export type Job = {
  jobId: string
  repoUrl: string
  branch?: string          // e.g. 'broken-counter' on the fork (already reverted + squashed)
  fixCommit?: string       // local mode only: a real upstream bugfix whose source hunk we revert in the box
  gate: 'file' | 'github'
  gateRepo?: string        // owner/name of the fork where the tracking issue and PR live (never upstream)
  sourceFiles: string[]    // files the agent may edit
  testFile: string
  testCmd: string
  maxIterations: number
  approvalPolls: number
  approvalSleep: string
  inject?: Record<string, 'crash' | 'throw'>
}
const tail = (s: string, n = 6000) => (s.length > n ? '…' + s.slice(-n) : s)
// Failure injection that fires once per flow run, even across instances:
// `armInjection` records which process armed it (saved as a step result). After a crash,
// Render replays on a new process/instance, the saved "armedBy" no longer matches, so it doesn't fire again.
export const processId = () => `${hostname()}:${process.pid}`
const thrown = new Set<string>()
export async function armInjection(jobId: string) {
  const armedBy = processId()
  event({ jobId, step: 'armInjection', armedBy })
  return { armedBy, armedAt: Date.now() }
}
function maybeInject(job: Job, point: string, armedBy?: string) {
  const kind = job.inject?.[point]
  if (!kind || armedBy !== processId()) return
  if (kind === 'throw') { if (thrown.has(job.jobId + point)) return; thrown.add(job.jobId + point) }
  event({ jobId: job.jobId, step: point, injected: kind, at: Date.now() })
  if (kind === 'crash') process.exit(137)
  throw new Error(`Injected failure at ${point}`)
}

export async function openBox(jobId: string) {
  const { id, ms } = await createBox()
  event({ jobId, step: 'openBox', mode: MODE, boxId: id, createMs: ms })
  return { boxId: id, createMs: ms }
}

/** Clone at the fix commit, revert only the source hunk, keep the regression test, squash history. */
export async function prepareRepo(job: Job, boxId: string) {
  const files = job.sourceFiles.join(' ')
  const git = 'git -c user.name=agent -c user.email=agent@example.invalid'
  const steps = job.fixCommit
    ? [`git clone -q ${job.repoUrl} repo`, 'cd repo', `git checkout -q ${job.fixCommit}`, `git show ${job.fixCommit} -- ${files} | git apply -R`,
       'rm -rf .git', 'git init -q -b main', `${git} add -A`, `${git} commit -q -m "Baseline (history squashed)"`]
    : [`git clone -q --depth 1 --branch ${job.branch} ${job.repoUrl} repo`, 'cd repo']
  const script = ['set -e', ...steps, 'npm install --no-audit --no-fund --ignore-scripts --loglevel=error', 'git log --oneline | wc -l'].join(' && ')
  const r = await exec(boxId, script)
  event({ jobId: job.jobId, step: 'prepareRepo', exitCode: r.exitCode, ms: r.ms })
  if (r.exitCode !== 0) throw new Error('prepareRepo failed: ' + scrub(tail(r.stderr + r.stdout, 2000)))
  return { commits: r.stdout.trim().split('\n').pop(), ms: r.ms }
}

export async function runTests(job: Job, boxId: string, label: string) {
  const r = await exec(boxId, `cd repo && ${job.testCmd} 2>&1`)
  const passed = r.exitCode === 0
  event({ jobId: job.jobId, step: `runTests:${label}`, passed, exitCode: r.exitCode, ms: r.ms })
  return { passed, output: scrub(tail(r.stdout + r.stderr)), ms: r.ms }
}

export async function readSources(job: Job, boxId: string) {
  const out: Record<string, string> = {}
  for (const f of [...job.sourceFiles, job.testFile]) out[f] = (await exec(boxId, `cat repo/${f}`)).stdout
  return out
}

// Planner is env-switchable: PLANNER=gemini (default) | nvidia (OpenAI-compatible NVIDIA API).
export const PLANNER = (process.env.PLANNER ?? 'gemini') as 'gemini' | 'nvidia'
type Usage = { promptTokens?: number; outputTokens?: number; thoughtsTokens?: number }
async function callPlanner(jobId: string, iteration: number, prompt: string): Promise<{ text: string; usage: Usage; usedModel: string }> {
  if (PLANNER === 'nvidia') {
    const model = process.env.NVIDIA_MODEL ?? 'nvidia/nemotron-3-ultra-550b-a55b'
    const r = await fetch('https://integrate.api.nvidia.com/v1/chat/completions', {
      method: 'POST', signal: AbortSignal.timeout(240_000),
      headers: { Authorization: `Bearer ${process.env.NVIDIA_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model, temperature: 0.2, max_tokens: 8192, messages: [{ role: 'user', content: prompt }] }),
    })
    const j: any = await r.json().catch(() => ({}))
    if (!r.ok) throw new Error(`NVIDIA ${r.status}: ${scrub(JSON.stringify(j)).slice(0, 300)}`)
    let text: string = j.choices?.[0]?.message?.content ?? ''
    const m = text.match(/\{[\s\S]*\}/); if (m) text = m[0] // tolerate fenced / prefixed JSON
    return { text, usedModel: model, usage: { promptTokens: j.usage?.prompt_tokens, outputTokens: j.usage?.completion_tokens } }
  }
  const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY ?? process.env.GOOGLE_GENERATIVE_AI_API_KEY, httpOptions: { timeout: 240_000 } })
  const model = process.env.GEMINI_MODEL ?? 'gemini-3.8-flash'
  const call = (m: string) => ai.models.generateContent({ model: m, contents: prompt, config: { responseMimeType: 'application/json', temperature: 0.2, thinkingConfig: { thinkingBudget: Number(process.env.GEMINI_THINKING_BUDGET ?? 4096) } } })
  let res
  let usedModel = model
  try { res = await call(model) } catch (e: any) {
    // 503 "high demand" is common; fall back once to an older Flash before letting the step retry policy take over.
    if (!String(e?.message).includes('503')) throw e
    usedModel = process.env.GEMINI_FALLBACK_MODEL ?? 'gemini-3.6-flash'
    event({ jobId, step: `planFix-${iteration}`, fallback: usedModel, reason: '503' })
    res = await call(usedModel)
  }
  const u: any = res.usageMetadata ?? {}
  return { text: res.text ?? '', usedModel, usage: { promptTokens: u.promptTokenCount, outputTokens: u.candidatesTokenCount, thoughtsTokens: u.thoughtsTokenCount } }
}

type Edit = { file: string; search: string; replace: string }
export async function planFix(job: Job, iteration: number, sources: Record<string, string>, testOutput: string, previousAttempts: string[], armedBy?: string) {
  maybeInject(job, `planFix-${iteration}`, armedBy)
  const prompt = [
    'You are fixing a failing test in a small JavaScript library. Do NOT edit test files.',
    `Editable files: ${job.sourceFiles.join(', ')}. Read-only test file: ${job.testFile}.`,
    'Return JSON only: {"explanation": string, "edits": [{"file": string, "search": string, "replace": string}]}.',
    '"search" must be an exact, unique substring of the current file contents. Keep edits minimal.',
    ...Object.entries(sources).map(([f, c]) => `--- ${f} ---\n${c}`),
    `--- failing test output ---\n${testOutput}`,
    previousAttempts.length ? `--- previous attempts that did not make tests pass ---\n${previousAttempts.join('\n\n')}` : '',
  ].join('\n\n')
  const t0 = Date.now()
  const { text, usage, usedModel } = await callPlanner(job.jobId, iteration, prompt)
  let parsed: { explanation: string; edits: Edit[] }
  try { parsed = JSON.parse(text) } catch { parsed = { explanation: 'unparseable model output', edits: [] } }
  const edits = (parsed.edits ?? []).filter((e) => job.sourceFiles.includes(e.file))
  event({ jobId: job.jobId, step: `planFix-${iteration}`, planner: PLANNER, model: usedModel, ms: Date.now() - t0, edits: edits.length, promptTokens: usage.promptTokens, outputTokens: usage.outputTokens, thoughtsTokens: usage.thoughtsTokens })
  return { explanation: scrub(parsed.explanation ?? ''), edits, planner: PLANNER, model: usedModel, promptTokens: usage.promptTokens ?? 0, outputTokens: (usage.outputTokens ?? 0) + (usage.thoughtsTokens ?? 0), ms: Date.now() - t0 }
}

/** Applies search/replace edits inside the box with a tiny node script, so file I/O happens there. */
export async function applyEdits(job: Job, boxId: string, iteration: number, edits: Edit[], armedBy?: string) {
  maybeInject(job, `applyEdits-${iteration}`, armedBy)
  const applier = `const fs=require('fs');const edits=JSON.parse(fs.readFileSync('/tmp/edits.json','utf8'));let ok=0,bad=[];
for(const e of edits){const p='repo/'+e.file;const s=fs.readFileSync(p,'utf8');const i=s.indexOf(e.search);
if(i<0||s.indexOf(e.search,i+1)>=0){bad.push(e.file+': search not found or not unique');continue}
fs.writeFileSync(p,s.slice(0,i)+e.replace+s.slice(i+e.search.length));ok++}
console.log(JSON.stringify({ok,bad}))`
  await upload(boxId, '/tmp/edits.json', JSON.stringify(edits))
  await upload(boxId, 'apply.cjs', applier)
  const r = await exec(boxId, 'node apply.cjs')
  let res = { ok: 0, bad: ['applier crashed: ' + tail(r.stderr, 500)] }
  try { res = JSON.parse(r.stdout.trim().split('\n').pop()!) } catch {}
  event({ jobId: job.jobId, step: `applyEdits-${iteration}`, ...res, ms: r.ms })
  return res
}

export async function makePatch(job: Job, boxId: string) {
  const r = await exec(boxId, 'cd repo && git diff')
  return scrub(r.stdout)
}

export async function openGate(job: Job, patch: string, prBody: string) {
  if (job.gate !== 'github') return { issue: 0, url: `file:./approvals/${job.jobId}.approved` }
  if (!GH.hasToken()) throw new Error('GITHUB_TOKEN not set: cannot open the tracking issue')
  const body = [`The agent turned the failing test green (job \`${job.jobId}\`).`, '', 'Add the label **`approved-to-pr`** to let it open the PR against this fork. Add **`rejected`** to stop it.', '', '<details><summary>Proposed PR body</summary>', '', prBody, '', '</details>'].join('\n')
  const issue = await GH.openIssue(job.gateRepo!, `[fix-my-tests] Sign-off needed: ${job.jobId}`, body)
  event({ jobId: job.jobId, step: 'openGate', issue: issue.number, url: issue.html_url })
  return { issue: issue.number as number, url: issue.html_url as string }
}

export async function checkApproval(job: Job, issue: number, poll: number) {
  let approved = false, rejected = false
  if (job.gate === 'github') {
    const labels = await GH.issueLabels(job.gateRepo!, issue)
    approved = labels.includes('approved-to-pr'); rejected = labels.includes('rejected')
  } else {
    const f = `./approvals/${job.jobId}`
    approved = existsSync(`${f}.approved`); rejected = existsSync(`${f}.rejected`)
  }
  event({ jobId: job.jobId, step: `checkApproval-${poll}`, approved, rejected })
  return approved ? 'approved' : rejected ? 'rejected' : 'pending'
}

export async function openPR(job: Job, boxId: string, issue: number, prBody: string) {
  if (job.gate !== 'github') return { url: 'skipped (local gate: patch and PR body saved only)' }
  const files: Record<string, string> = {}
  for (const f of job.sourceFiles) files[f] = (await exec(boxId, `cat repo/${f}`)).stdout
  const pr = await GH.openPullRequest(job.gateRepo!, job.branch!, `fix-my-tests/${job.jobId}`, files, 'Fix failing test: slugifyWithCounter() returns the same slug twice', prBody + `\n\nSign-off: #${issue}`)
  await GH.comment(job.gateRepo!, issue, `Opened ${pr.url}`)
  event({ jobId: job.jobId, step: 'openPR', url: pr.url })
  return pr
}

export async function closeBox(jobId: string, boxId: string) {
  await destroy(boxId)
  event({ jobId, step: 'closeBox', boxId })
  return true
}
