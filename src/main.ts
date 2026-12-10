import { flow, task, type FlowContext, type TaskContext } from '@renderinc/sdk/workflows'
import * as S from './steps.js'

const retry = { maxRetries: 2, waitDurationMs: 1000, backoffScaling: 2 }
const llmRetry = { maxRetries: 5, waitDurationMs: 5000, backoffScaling: 2 }

export const fixFailingTests = flow({ name: 'fixFailingTests' }, async function fixFailingTests(ctx: FlowContext, job: S.Job) {
  const armed = job.inject ? await ctx.step('armInjection', S.armInjection, [job.jobId]) : undefined
  const { boxId } = await ctx.step('openBox', S.openBox, [job.jobId, job.snapshotId], { retry })
  let closed = false
  try {
    await ctx.step('prepareRepo', S.prepareRepo, [job, boxId], { retry })
    let test = await ctx.step('runTests-0', S.runTests, [job, boxId, 'baseline'])
    if (test.passed) return { status: 'baseline-already-green', iterations: 0 }
    const baselineFailure = test.output
    const attempts: string[] = []
    let iterations = 0
    for (let i = 1; i <= job.maxIterations && !test.passed; i++) {
      iterations = i
      const sources = await ctx.step(`readSources-${i}`, S.readSources, [job, boxId])
      const plan = await ctx.step(`planFix-${i}`, S.planFix, [job, i, sources, test.output, attempts, armed?.armedBy], { retry: llmRetry })
      const applied = await ctx.step(`applyEdits-${i}`, S.applyEdits, [job, boxId, i, plan.edits, armed?.armedBy], { retry })
      test = await ctx.step(`runTests-${i}`, S.runTests, [job, boxId, `iter${i}`])
      if (!test.passed) attempts.push(`Attempt ${i}: ${plan.explanation}\nProposed edits (JSON): ${JSON.stringify(plan.edits)}\nApply result: ${JSON.stringify(applied)}\nTest output:\n${test.output.slice(-1500)}`)
    }
    if (!test.passed) return { status: 'gave-up', iterations, lastTestOutput: test.output.slice(-2500) }
    const patch = await ctx.step('makePatch', S.makePatch, [job, boxId])
    // Keep the fixed files as a step result and release the sandbox before the (possibly hours-long) human gate.
    const files = await ctx.step('collectFiles', S.collectFiles, [job, boxId])
    await ctx.step('closeBox', S.closeBox, [job.jobId, boxId]); closed = true

    const prBody = [
      `## Fix: failing test in \`${job.testFile}\``,
      '',
      `The agent made the failing test pass in ${iterations} iteration(s). The full suite is green (\`${job.testCmd}\`).`,
      '',
      '### Failing before',
      '```', baselineFailure.slice(-1200), '```',
      '',
      '### Patch',
      '```diff', patch, '```',
    ].join('\n')

    // Human gate: no native approval signal yet, so sleep + poll (a label on a tracking issue, or a local flag).
    const gate = await ctx.step('openGate', S.openGate, [job, patch, prBody], { retry })
    let decision = 'pending'
    let polls = 0
    for (let p = 1; p <= job.approvalPolls && decision === 'pending'; p++) {
      polls = p
      decision = await ctx.step(`checkApproval-${p}`, S.checkApproval, [job, gate.issue, p], { retry })
      if (decision === 'pending' && p < job.approvalPolls) await ctx.sleep(job.approvalSleep as any)
    }
    if (decision !== 'approved') {
      // Tell whoever watches the issue: comment with the outcome and close it, so a silent timeout can't look like "still waiting".
      await ctx.step('closeGate', S.closeGate, [job, gate.issue, decision === 'rejected' ? 'rejected' : 'timed-out', polls], { retry })
      return { status: `not-approved:${decision}`, iterations, patch, prBody, gate }
    }
    const pr = await ctx.step('openPR', S.openPR, [job, files, gate.issue, prBody], { retry })
    return { status: 'pr-opened', iterations, patch, prBody, gate, pr }
  } finally {
    if (!closed) await ctx.step('closeBox', S.closeBox, [job.jobId, boxId])
  }
})

// --- Measurement helpers (no Gemini, no Sandbox) ---
// A trivial task: each run gets its own instance, so trigger -> start time is the task cold start.
export const ping = task({ name: 'ping', timeoutSeconds: 60 }, function ping(_ctx: TaskContext, sentAt: number) {
  return { sentAt, startedAt: Date.now(), host: S.processId() }
})

// Replay demo: a slow step, then a crash once, then a final step. Shows which steps re-run after replay.
export const replayDemo = flow({ name: 'replayDemo' }, async function replayDemo(ctx: FlowContext, jobId: string, mode: string = 'exit') {
  const armed = await ctx.step('armInjection', S.armInjection, [jobId])
  const slow = await ctx.step('slowStep', async (id: string) => { const t = Date.now(); while (Date.now() - t < 15000) {} ; return { ranAt: t, ms: Date.now() - t, host: S.processId(), id } }, [jobId])
  const crash = await ctx.step('crashOnce', (a: string) => {
    if (a === S.processId()) { console.log(JSON.stringify({ jobId, step: 'crashOnce', injected: mode, at: Date.now() })); if (mode === 'sigkill') process.kill(process.pid, 'SIGKILL'); process.exit(137) }
    return { survivedAt: Date.now(), host: S.processId() }
  }, [armed.armedBy], { retry: { maxRetries: 2, waitDurationMs: 1000 } })
  return { armed, slow, crash, finishedAt: await ctx.step('finish', () => Date.now()) }
})

// Resume across a durable sleep: the container is released during ctx.sleep and the flow replays in a new attempt.
export const sleepDemo = flow({ name: 'sleepDemo' }, async function sleepDemo(ctx: FlowContext, jobId: string) {
  const before = await ctx.step('before', (id: string) => ({ at: Date.now(), host: S.processId(), id }), [jobId])
  await ctx.sleep('10s')
  const after = await ctx.step('after', () => ({ at: Date.now(), host: S.processId() }))
  return { before, after, resumeGapMs: after.at - before.at - 10000 }
})

// --- Fan-out: one task per failing-test case, each on its own compute with its own sandbox (no human gate; patch only) ---
export const fixOne = task({ name: 'fixOne', timeoutSeconds: 1800, retry: { maxRetries: 0, waitDurationMs: 1000 } }, async function fixOne(_ctx: TaskContext, job: S.Job) {
  const t0 = Date.now()
  const timings: Record<string, number> = {}
  const tm = async <T>(k: string, f: () => Promise<T>) => { const a = Date.now(); try { return await f() } finally { timings[k] = (timings[k] ?? 0) + Date.now() - a } }
  const box = await tm('openBox', () => S.openBox(job.jobId, job.snapshotId))
  const models: string[] = []
  let iterations = 0, firstIterationGreen = false, test: any
  try {
    await tm('prepareRepo', () => S.prepareRepo(job, box.boxId))
    test = await tm('runTests', () => S.runTests(job, box.boxId, 'baseline'))
    if (test.passed) return { jobId: job.jobId, status: 'baseline-already-green', iterations, timings, startedAt: t0, endedAt: Date.now(), totalMs: Date.now() - t0 }
    const attempts: string[] = []
    for (let i = 1; i <= job.maxIterations && !test.passed; i++) {
      iterations = i
      const sources = await S.readSources(job, box.boxId)
      const plan = await tm('planFix', () => S.planFix(job, i, sources, test.output, attempts))
      models.push(plan.model)
      const applied = await tm('applyEdits', () => S.applyEdits(job, box.boxId, i, plan.edits))
      test = await tm('runTests', () => S.runTests(job, box.boxId, `iter${i}`))
      if (i === 1) firstIterationGreen = test.passed
      if (!test.passed) attempts.push(`Attempt ${i}: ${plan.explanation}\nProposed edits (JSON): ${JSON.stringify(plan.edits)}\nApply result: ${JSON.stringify(applied)}\nTest output:\n${test.output.slice(-1500)}`)
    }
    const patch = test.passed ? await S.makePatch(job, box.boxId) : ''
    return { jobId: job.jobId, status: test.passed ? 'fixed' : 'gave-up', iterations, firstIterationGreen, models, boxCreateMs: box.createMs, timings, startedAt: t0, endedAt: Date.now(), totalMs: Date.now() - t0, patch: patch.slice(0, 6000), lastTest: test.passed ? '' : String(test.output).slice(-1200) }
  } catch (e: any) {
    return { jobId: job.jobId, status: 'error', iterations, models, boxCreateMs: box.createMs, timings, startedAt: t0, endedAt: Date.now(), totalMs: Date.now() - t0, error: String(e?.message ?? e).slice(0, 800) }
  } finally {
    await S.closeBox(job.jobId, box.boxId).catch(() => {})
  }
})

// Parent flow: dispatch every case as its own task run (ctx.invoke starts it right away on its own compute), then collect.
export const fixBatch = flow({ name: 'fixBatch' }, async function fixBatch(ctx: FlowContext, jobs: S.Job[]) {
  const started = await ctx.step('batchStart', () => Date.now())
  const results = await Promise.all(jobs.map((j) => ctx.invoke(fixOne, [j]).catch((e: any) => ({ jobId: j.jobId, status: 'task-failed', error: String(e?.message ?? e).slice(0, 500) }))))
  const finished = await ctx.step('batchEnd', () => Date.now())
  return { n: jobs.length, wallMs: finished - started, results }
})
