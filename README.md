# render-fix-my-tests-agent

A small "fix my failing tests" agent in TypeScript, built on [Render Workflows](https://render.com/docs/workflows) and [Render Sandboxes](https://render.com/docs/sandboxes), with Gemini planning the fixes.

You give it a public Git repo, a branch, and a test command that is currently red. The agent:

1. Opens a Render Sandbox, clones the repo there, installs dependencies and runs the tests (`openBox`, `prepareRepo`, `runTests-0`).
2. Loops up to `maxIterations` (default 5):
   - Gemini reads the source files plus the failing output and proposes minimal search/replace edits (`planFix-N`). This runs in the Workflows process, so the model key never enters the sandbox.
   - The sandbox applies the edits and reruns the tests (`applyEdits-N`, `runTests-N`).
3. Once the tests are green, it opens a tracking issue on the target fork and waits for a human. It sleeps between label checks (`ctx.sleep` plus `checkApproval-N`), because Workflows have no native approval signal yet.
4. Only when the issue gets the label `approved-to-pr` does it commit the patch to a new branch on the same fork and open a PR (`openPR`).
5. It always terminates the sandbox (`closeBox`).

Failure injection for testing (`job.inject`, e.g. `{"planFix-1":"crash"}`) fires once per run: the arming step records which process armed it, so the replay on a new process doesn't crash again.

Every step is a `ctx.step`, so a crashed or redeployed run replays from the start and reuses the saved results of finished steps. It doesn't re-clone, re-install or re-ask the model.

## How this differs from Render's Software Factory template

[render-examples/software-factory](https://github.com/render-examples/software-factory) is a full GitHub-native pipeline:
- It starts from issue labels, through a GitHub App, a webhook gateway, a Postgres event log and an Anthropic-powered agent running inside the sandbox.
- It gates *before* implementation, with spec approval.

This repo is deliberately minimal: one Workflows service, a repo plus a failing test as input, and the model outside the sandbox. The human gate sits *after* green tests and before the PR. Both use a bounded repair loop.

## The test case

The target is [IshankDev/slugify](https://github.com/IshankDev/slugify), a fork of [sindresorhus/slugify](https://github.com/sindresorhus/slugify) (MIT).

Its `broken-counter` branch is a single squashed commit:
- It is upstream at commit `6d975013` ("Fix `slugifyWithCounter()` returning the same slug twice", #82), with only that commit's `index.js` change reverted.
- The regression test that came with the fix is kept, so exactly one real, historical test fails.
- History is squashed so the fix isn't visible to the agent.

PRs go to the fork only, never upstream.

## Run locally

```bash
npm install
# Render CLI >= 2.42 for the local Workflows dev server
EXECUTOR=local render workflows dev -- npm start      # EXECUTOR=local uses a temp dir instead of a Sandbox
LOCAL=1 npm run trigger -- my-job-1 1                 # local gate: auto-approves via a flag file
```

`EXECUTOR=local` exists only for development (and for when Sandboxes aren't available on an account). Results from it are not Render Sandbox results.

## Deploy on Render

Create a Workflows service from this repo:
- Runtime: Node
- Build: `npm install`
- Start: `npm start`

Set these env vars on the service: `RENDER_API_KEY`, `RENDER_WORKSPACE_ID`, `GEMINI_API_KEY` and `GITHUB_TOKEN` (a token that can open issues, push branches and open PRs on the fork only).

Planner: `PLANNER=gemini` (default, `GEMINI_API_KEY`) or `PLANNER=nvidia` (OpenAI-compatible NVIDIA API, `NVIDIA_API_KEY`, `NVIDIA_MODEL`).

Then trigger a run:

```bash
LOCAL=0 GATE=github FLOW_SLUG=<workflow-slug>/fixFailingTests npm run trigger -- job-1 0
```

## Files

- `src/main.ts`: the `fixFailingTests` flow
- `src/steps.ts`: step functions (sandbox, Gemini, gate, PR)
- `src/executor.ts`: Render Sandbox and local executor behind one interface
- `src/github.ts`: issue, label and PR calls (Git Data API)
- `src/measure.ts`: Workflows task cold start (`ping` task) and crash/replay demo (`replayDemo` flow); no model, no sandbox
- `src/coldstart.ts`: sandbox cold-start benchmark (default image vs `node:22-bookworm` vs snapshot)
- `src/scrub.ts`: redacts secret env values from anything logged

## License

MIT
