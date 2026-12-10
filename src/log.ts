import { appendFileSync, mkdirSync } from 'node:fs'
import { scrub } from './scrub.js'
const RUNS = process.env.RUNS_DIR ?? './runs'
mkdirSync(RUNS, { recursive: true })
export function event(e: Record<string, unknown>) {
  const line = scrub(JSON.stringify({ ts: new Date().toISOString(), pid: process.pid, ...e }))
  appendFileSync(`${RUNS}/events.jsonl`, line + '\n')
  console.log(line)
}
