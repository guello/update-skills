import { setTimeout as sleep } from 'node:timers/promises'

import { type Archive, readArchive } from './archive.ts'
import type { Repo } from './lock.ts'

export interface Commit {
  sha: string
  message: string
  date: string
}

export interface TreeChange {
  path: string
  content?: Buffer
  executable?: boolean
}

export interface Issue {
  number: number
  url: string
  author: string
  body: string
}

interface IssueResponse {
  number: number
  html_url: string
  body: string | null
  user: { login: string } | null
  pull_request?: unknown
}

export interface PullRequest {
  number: number
  url: string
}

export interface GitHub {
  resolveCommit(repo: Repo, ref: string): Promise<string>
  archive(repo: Repo, sha: string): Promise<Archive>
  compare(repo: Repo, base: string, head: string): Promise<{ commits: Commit[]; total: number }>
  pathCommits(repo: Repo, head: string, path: string): Promise<Set<string>>
  folderHashes(repo: Repo, sha: string, dir: string): Promise<string[]>
  login(): Promise<string>
  issues(repo: Repo, author: string, state: 'open' | 'closed'): Promise<Issue[]>
  createIssue(repo: Repo, issue: { title: string; body: string }): Promise<Issue>
  updateIssue(
    repo: Repo,
    number: number,
    issue: {
      title?: string
      body?: string
      state?: 'closed'
      state_reason?: 'completed' | 'not_planned'
    },
  ): Promise<void>
  branchSha(repo: Repo, branch: string): Promise<string | undefined>
  commitTree(repo: Repo, sha: string): Promise<string>
  createTree(repo: Repo, base: string, changes: TreeChange[]): Promise<string>
  createCommit(repo: Repo, tree: string, parent: string, message: string): Promise<string>
  setBranch(repo: Repo, branch: string, sha: string, exists: boolean): Promise<void>
  deleteBranch(repo: Repo, branch: string): Promise<void>
  findPullRequest(repo: Repo, branch: string, base: string): Promise<PullRequest | undefined>
  closedPullRequests(
    repo: Repo,
    branch: string,
    base: string,
  ): Promise<{ number: number; body: string }[]>
  createPullRequest(
    repo: Repo,
    pull: { head: string; base: string; title: string; body: string },
  ): Promise<PullRequest>
  updatePullRequest(
    repo: Repo,
    number: number,
    pull: { title?: string; body?: string; state?: 'closed' },
  ): Promise<void>
  ensureLabel(
    repo: Repo,
    label: { name: string; color: string; description: string },
  ): Promise<void>
  addLabels(repo: Repo, number: number, labels: string[]): Promise<void>
}

const API_TIMEOUT = 60_000
const ARCHIVE_TIMEOUT = 600_000
const MAX_ISSUE_PAGES = 10
const RETRY_DELAYS = [1000, 5000]

export class HttpError extends Error {
  override readonly name = 'HttpError'
  readonly status: number
  readonly limited: boolean

  constructor(status: number, message: string, limited = false) {
    super(message)
    this.status = status
    this.limited = limited
  }
}

interface CommitResponse {
  sha: string
  commit: { message: string; committer: { date: string } | null }
}

export function createGitHub(token: string, api = 'https://api.github.com'): GitHub {
  const request = async (
    method: string,
    path: string,
    body?: unknown,
    { accept = 'application/vnd.github+json', timeout = API_TIMEOUT } = {},
  ) => {
    const headers: Record<string, string> = {
      accept,
      'user-agent': 'guello-update-skills',
      'x-github-api-version': '2026-03-10',
    }
    if (token) headers.authorization = `Bearer ${token}`
    if (body !== undefined) headers['content-type'] = 'application/json'
    const attempt = async (delays: number[]): Promise<Response> => {
      const [delay, ...rest] = method === 'GET' ? delays : []
      try {
        const answer = await fetch(`${api}${path}`, {
          method,
          headers,
          body: body === undefined ? undefined : JSON.stringify(body),
          signal: AbortSignal.timeout(timeout),
        })
        if (answer.status < 500 || delay === undefined) return answer
        await answer.body?.cancel()
      } catch (error) {
        const cause = error instanceof TypeError && error.cause instanceof Error && error.cause
        if (!cause) throw error
        if (delay === undefined) {
          throw new Error(`The connection to GitHub failed: ${cause.message}`, { cause: error })
        }
      }
      await sleep(delay)
      return attempt(rest)
    }
    const response = await attempt(RETRY_DELAYS)
    if (!response.ok) {
      await response.body?.cancel()
      const limited =
        response.status === 429 ||
        response.headers.has('retry-after') ||
        response.headers.get('x-ratelimit-remaining') === '0'
      throw new HttpError(
        response.status,
        `GitHub answered ${response.status} to ${method} ${path.split('?')[0]}${limited ? ' (rate limit reached)' : ''}.`,
        limited,
      )
    }
    return response
  }
  const json = async <T>(method: string, path: string, body?: unknown) =>
    (await (await request(method, path, body)).json()) as T
  const send = async (method: string, path: string, body?: unknown) => {
    await (await request(method, path, body)).body?.cancel()
  }
  const repoPath = ({ owner, repo }: Repo) =>
    `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`
  const toCommit = (item: CommitResponse) => ({
    sha: item.sha,
    message: item.commit.message,
    date: item.commit.committer?.date ?? '',
  })
  const toIssue = (item: IssueResponse): Issue => ({
    number: item.number,
    url: item.html_url,
    author: item.user?.login ?? '',
    body: item.body ?? '',
  })
  const trees = new Map<string, Promise<{ folders: Map<string, string>; truncated: boolean }>>()
  const readTree = async (repo: Repo, sha: string) => {
    const { tree, truncated } = await json<{
      tree: { path: string; type: string; sha: string }[]
      truncated: boolean
    }>('GET', `${repoPath(repo)}/git/trees/${sha}?recursive=1`)
    const folders = tree.filter(item => item.type === 'tree')
    return { folders: new Map(folders.map(item => [item.path, item.sha])), truncated }
  }
  const commitTree = async (repo: Repo, sha: string) =>
    (await json<{ tree: { sha: string } }>('GET', `${repoPath(repo)}/git/commits/${sha}`)).tree.sha
  const missing = async <T>(call: () => Promise<T>) => {
    let result: T | undefined
    try {
      result = await call()
    } catch (error) {
      if (!(error instanceof HttpError) || error.status !== 404) throw error
    }
    return result
  }

  return {
    resolveCommit: async (repo, ref) =>
      (
        await (
          await request('GET', `${repoPath(repo)}/commits/${encodeURIComponent(ref)}`, undefined, {
            accept: 'application/vnd.github.sha',
          })
        ).text()
      ).trim(),
    archive: (repo, sha) => {
      const attempt = async (delays: number[]): Promise<Archive> => {
        const [delay, ...rest] = delays
        const response = await request('GET', `${repoPath(repo)}/tarball/${sha}`, undefined, {
          timeout: ARCHIVE_TIMEOUT,
        })
        const { body } = response
        if (!body) throw new Error(`GitHub sent no archive for ${repo.owner}/${repo.repo}.`)
        try {
          return await readArchive(body)
        } catch (error) {
          if (!(error instanceof TypeError && error.cause instanceof Error)) throw error
          if (delay === undefined) {
            throw new Error('The download of the archive was interrupted.', { cause: error })
          }
        }
        await sleep(delay)
        return attempt(rest)
      }
      return attempt(RETRY_DELAYS)
    },
    compare: async (repo, base, head) => {
      const result = await json<{ commits: CommitResponse[]; total_commits: number }>(
        'GET',
        `${repoPath(repo)}/compare/${base}...${head}`,
      )
      return { commits: result.commits.map(toCommit), total: result.total_commits }
    },
    pathCommits: async (repo, head, path) => {
      const items = await json<CommitResponse[]>(
        'GET',
        `${repoPath(repo)}/commits?sha=${head}&path=${encodeURIComponent(path)}&per_page=100`,
      )
      return new Set(items.map(item => item.sha))
    },
    branchSha: async (repo, branch) =>
      (
        await missing(() =>
          json<{ object: { sha: string } }>('GET', `${repoPath(repo)}/git/ref/heads/${branch}`),
        )
      )?.object.sha,
    folderHashes: async (repo, sha, dir) => {
      if (dir === '') return [sha, await commitTree(repo, sha)]
      const key = `${repo.owner}/${repo.repo}@${sha}`
      const tree = trees.get(key) ?? readTree(repo, sha)
      trees.set(key, tree)
      const { folders, truncated } = await tree
      const hash = folders.get(dir)
      if (hash === undefined && truncated) {
        throw new Error('The source repository has too many files for the GitHub API.')
      }
      return hash === undefined ? [] : [hash]
    },
    login: async () => {
      const { data } = await json<{ data?: { viewer?: { login: string } } }>('POST', '/graphql', {
        query: 'query { viewer { login } }',
      })
      if (!data?.viewer) throw new Error('GitHub did not tell which account the token belongs to.')
      return data.viewer.login
    },
    issues: async (repo, author, state) => {
      const found: Issue[] = []
      for (let page = 1; page <= MAX_ISSUE_PAGES; page++) {
        const items = await json<IssueResponse[]>(
          'GET',
          `${repoPath(repo)}/issues?state=${state}&creator=${encodeURIComponent(author)}&sort=updated&direction=desc&per_page=100&page=${page}`,
        )
        found.push(...items.filter(item => !item.pull_request).map(item => toIssue(item)))
        if (items.length < 100) break
      }
      return found
    },
    createIssue: async (repo, issue) =>
      toIssue(await json<IssueResponse>('POST', `${repoPath(repo)}/issues`, issue)),
    updateIssue: async (repo, number, issue) => {
      await send('PATCH', `${repoPath(repo)}/issues/${number}`, issue)
    },
    commitTree,
    createTree: async (repo, base, changes) => {
      const tree = await Promise.all(
        changes.map(async change => {
          if (change.content === undefined) {
            // oxlint-disable-next-line unicorn/no-null
            return { path: change.path, mode: '100644', type: 'blob', sha: null }
          }
          const blob = await json<{ sha: string }>('POST', `${repoPath(repo)}/git/blobs`, {
            content: change.content.toString('base64'),
            encoding: 'base64',
          })
          return {
            path: change.path,
            mode: change.executable ? '100755' : '100644',
            type: 'blob',
            sha: blob.sha,
          }
        }),
      )
      return (
        await json<{ sha: string }>('POST', `${repoPath(repo)}/git/trees`, {
          base_tree: base,
          tree,
        })
      ).sha
    },
    createCommit: async (repo, tree, parent, message) =>
      (
        await json<{ sha: string }>('POST', `${repoPath(repo)}/git/commits`, {
          message,
          tree,
          parents: [parent],
        })
      ).sha,
    setBranch: async (repo, branch, sha, exists) => {
      await (exists
        ? send('PATCH', `${repoPath(repo)}/git/refs/heads/${branch}`, { sha, force: true })
        : send('POST', `${repoPath(repo)}/git/refs`, { ref: `refs/heads/${branch}`, sha }))
    },
    deleteBranch: async (repo, branch) => {
      await missing(() => send('DELETE', `${repoPath(repo)}/git/refs/heads/${branch}`))
    },
    findPullRequest: async (repo, branch, base) => {
      const pulls = await json<{ number: number; html_url: string }[]>(
        'GET',
        `${repoPath(repo)}/pulls?state=open&head=${encodeURIComponent(`${repo.owner}:${branch}`)}&base=${encodeURIComponent(base)}`,
      )
      const [pull] = pulls
      return pull && { number: pull.number, url: pull.html_url }
    },
    closedPullRequests: async (repo, branch, base) => {
      const pulls = await json<{ number: number; body: string | null; merged_at: string | null }[]>(
        'GET',
        `${repoPath(repo)}/pulls?state=closed&sort=updated&direction=desc&per_page=100&head=${encodeURIComponent(`${repo.owner}:${branch}`)}&base=${encodeURIComponent(base)}`,
      )
      return pulls
        .filter(pull => !pull.merged_at)
        .map(({ number, body }) => ({ number, body: body ?? '' }))
    },
    createPullRequest: async (repo, pull) => {
      const created = await json<{ number: number; html_url: string }>(
        'POST',
        `${repoPath(repo)}/pulls`,
        pull,
      )
      return { number: created.number, url: created.html_url }
    },
    updatePullRequest: async (repo, number, pull) => {
      await send('PATCH', `${repoPath(repo)}/pulls/${number}`, pull)
    },
    ensureLabel: async (repo, label) => {
      const found = await missing(async () => {
        await send('GET', `${repoPath(repo)}/labels/${encodeURIComponent(label.name)}`)
        return true
      })
      if (!found) await send('POST', `${repoPath(repo)}/labels`, label)
    },
    addLabels: async (repo, number, labels) => {
      await send('POST', `${repoPath(repo)}/issues/${number}/labels`, { labels })
    },
  }
}
