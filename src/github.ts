// Minimal GitHub REST helpers for the human gate and the PR. Token comes only from env (GITHUB_TOKEN).
const API = 'https://api.github.com'
function headers(): Record<string, string> {
  const h: Record<string, string> = { Accept: 'application/vnd.github+json', 'User-Agent': 'render-fix-my-tests-agent' }
  if (process.env.GITHUB_TOKEN) h.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`
  return h
}
async function gh(method: string, path: string, body?: unknown) {
  const r = await fetch(API + path, { method, headers: { ...headers(), 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined })
  const text = await r.text()
  if (!r.ok) throw new Error(`GitHub ${method} ${path} -> ${r.status}: ${text.slice(0, 300)}`)
  return text ? JSON.parse(text) : null
}
export const hasToken = () => Boolean(process.env.GITHUB_TOKEN)
export const openIssue = (repo: string, title: string, body: string) => gh('POST', `/repos/${repo}/issues`, { title, body })
export const issueLabels = async (repo: string, n: number): Promise<string[]> => (await gh('GET', `/repos/${repo}/issues/${n}/labels`)).map((l: any) => l.name)
export const closeIssue = (repo: string, n: number) => gh('PATCH', `/repos/${repo}/issues/${n}`, { state: 'closed', state_reason: 'not_planned' })
export const comment = (repo: string, n: number, body: string) => gh('POST', `/repos/${repo}/issues/${n}/comments`, { body })

/** Commit changed files on top of baseBranch as a new branch via the Git Data API, then open a PR in the same repo. */
export async function openPullRequest(repo: string, baseBranch: string, newBranch: string, files: Record<string, string>, title: string, body: string) {
  const base = await gh('GET', `/repos/${repo}/git/ref/heads/${baseBranch}`)
  const baseCommit = await gh('GET', `/repos/${repo}/git/commits/${base.object.sha}`)
  const tree = await gh('POST', `/repos/${repo}/git/trees`, { base_tree: baseCommit.tree.sha, tree: Object.entries(files).map(([path, content]) => ({ path, mode: '100644', type: 'blob', content })) })
  const commit = await gh('POST', `/repos/${repo}/git/commits`, { message: title, tree: tree.sha, parents: [base.object.sha] })
  await gh('POST', `/repos/${repo}/git/refs`, { ref: `refs/heads/${newBranch}`, sha: commit.sha })
  const pr = await gh('POST', `/repos/${repo}/pulls`, { title, body, head: newBranch, base: baseBranch })
  return { url: pr.html_url as string, number: pr.number as number, commit: commit.sha as string }
}
