import { flow, type FlowContext } from '@renderinc/sdk/workflows'
import * as S from './steps.js'

const retry = { maxRetries: 2, waitDurationMs: 1000, backoffScaling: 2 }
const llmRetry = { maxRetries: 5, waitDurationMs: 5000, backoffScaling: 2 }

export const fixFailingTests = flow({ name: 'fixFailingTests' }, async function fixFailingTests(ctx: FlowContext, job: S.Job) {
  const { boxId } = await ctx.step('openBox', S.openBox, [job.jobId], { retry })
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
      const plan = await ctx.step(`planFix-${i}`, S.planFix, [job, i, sources, test.output, attempts], { retry: llmRetry })
      const applied = await ctx.step(`applyEdits-${i}`, S.applyEdits, [job, boxId, i, plan.edits], { retry })
      test = await ctx.step(`runTests-${i}`, S.runTests, [job, boxId, `iter${i}`])
      if (!test.passed) attempts.push(`Attempt ${i}: ${plan.explanation}\nApply result: ${JSON.stringify(applied)}\nTest output:\n${test.output.slice(-1500)}`)
    }
    if (!test.passed) return { status: 'gave-up', iterations }
    const patch = await ctx.step('makePatch', S.makePatch, [job, boxId])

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
    for (let p = 1; p <= job.approvalPolls && decision === 'pending'; p++) {
      decision = await ctx.step(`checkApproval-${p}`, S.checkApproval, [job, gate.issue, p], { retry })
      if (decision === 'pending') await ctx.sleep(job.approvalSleep as any)
    }
    if (decision !== 'approved') return { status: `not-approved:${decision}`, iterations, patch, prBody, gate }
    const pr = await ctx.step('openPR', S.openPR, [job, boxId, gate.issue, prBody], { retry })
    return { status: 'pr-opened', iterations, patch, prBody, gate, pr }
  } finally {
    await ctx.step('closeBox', S.closeBox, [job.jobId, boxId])
  }
})
