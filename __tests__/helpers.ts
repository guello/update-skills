import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

import { create } from 'tar'

import { readArchive } from '../src/archive.ts'
import {
  type Commit,
  type GitHub,
  HttpError,
  type Issue,
  type PullRequest,
  type TreeChange,
} from '../src/github.ts'
import type { Repo } from '../src/lock.ts'

export type Files = Record<string, string | { content: string; executable: boolean }>

export interface FakeRepo {
  head: string
  snapshots: Record<string, Files>
  commits?: Commit[]
}

export function temporaryDir() {
  return mkdtemp(join(tmpdir(), 'update-skills-'))
}

export async function writeFiles(root: string, files: Files) {
  for (const [path, file] of Object.entries(files)) {
    const full = join(root, path)
    await mkdir(dirname(full), { recursive: true })
    const { content, executable } =
      typeof file === 'string' ? { content: file, executable: false } : file
    await writeFile(full, content, { mode: executable ? 0o755 : 0o644 })
  }
}

async function tarball(files: Files, prefix: string) {
  const root = await temporaryDir()
  await writeFiles(join(root, prefix), files)
  const chunks: Buffer[] = []
  for await (const chunk of create({ gzip: true, cwd: root, portable: true }, [prefix])) {
    chunks.push(Buffer.from(chunk))
  }
  return Buffer.concat(chunks)
}

export function sha(seed: string) {
  return seed.repeat(40).slice(0, 40)
}

export function folderHash(files: Files, folder: string) {
  const inside = Object.entries(files).filter(([path]) => path.startsWith(`${folder}/`))
  return inside.length === 0
    ? undefined
    : createHash('sha1').update(JSON.stringify(inside)).digest('hex')
}

export const BOT = 'github-actions[bot]'

export function fakeGitHub(repos: Record<string, FakeRepo>) {
  const writes: string[] = []
  const state: {
    changes?: TreeChange[]
    created?: { head: string; base: string; title: string; body: string }
    labels?: string[]
    open?: PullRequest
    closed: { number: number; body: string }[]
    branch?: string
    branchTree?: string
    issues: (Issue & { title: string; state: string; reason?: string })[]
  } = { closed: [], issues: [] }
  const find = ({ owner, repo }: Repo) => {
    const found = repos[`${owner}/${repo}`]
    if (!found) throw new HttpError(404, `GitHub answered 404 for ${owner}/${repo}.`)
    return found
  }
  const write = <T>(name: string, value: T) => {
    writes.push(name)
    return Promise.resolve(value)
  }
  const done = (name: string) => {
    writes.push(name)
    return Promise.resolve()
  }
  const github: GitHub = {
    resolveCommit: (repo, ref) => Promise.resolve(ref === 'HEAD' ? find(repo).head : ref),
    archive: async (repo, commit) => {
      const files = find(repo).snapshots[commit]
      if (!files) throw new HttpError(404, `No archive for ${commit}.`)
      return readArchive([await tarball(files, `${repo.owner}-${repo.repo}-${commit.slice(0, 7)}`)])
    },
    compare: repo => {
      const commits = find(repo).commits ?? []
      return Promise.resolve({ commits, total: commits.length })
    },
    pathCommits: repo =>
      Promise.resolve(new Set((find(repo).commits ?? []).map(commit => commit.sha))),
    folderHashes: (repo, commit, dir) => {
      const files = find(repo).snapshots[commit] ?? {}
      const hash = dir === '' ? commit : folderHash(files, dir)
      return Promise.resolve(hash === undefined ? [] : [hash])
    },
    login: () => Promise.resolve(BOT),
    issues: (_repo, author, wanted) =>
      Promise.resolve(
        state.issues
          .filter(issue => issue.author === author && issue.state === wanted)
          .map(({ number, url, body }) => ({ number, url, author, body })),
      ),
    createIssue: (_repo, { title, body }) => {
      const number = state.issues.length + 1
      const issue = {
        number,
        url: `https://github.com/acme/app/issues/${number}`,
        author: BOT,
        title,
        body,
        state: 'open',
      }
      state.issues.push(issue)
      return write('createIssue', issue)
    },
    updateIssue: (_repo, number, { state_reason: reason, ...values }) => {
      Object.assign(state.issues[number - 1] ?? {}, values, reason && { reason })
      return done('updateIssue')
    },
    branchSha: () => Promise.resolve(state.branch),
    commitTree: () => Promise.resolve(state.branchTree ?? 'old-tree'),
    createTree: (_repo, _base, changes) => {
      state.changes = changes
      return write('createTree', 'new-tree')
    },
    createCommit: () => write('createCommit', sha('c')),
    setBranch: () => done('setBranch'),
    deleteBranch: () => done('deleteBranch'),
    findPullRequest: () => Promise.resolve(state.open),
    closedPullRequests: () => Promise.resolve(state.closed),
    createPullRequest: (_repo, pull) => {
      state.created = pull
      return write('createPullRequest', { number: 7, url: 'https://github.com/acme/app/pull/7' })
    },
    updatePullRequest: () => done('updatePullRequest'),
    ensureLabel: (_repo, label) =>
      label.name === 'skills'
        ? Promise.reject(new HttpError(403, 'Forbidden'))
        : done('ensureLabel'),
    addLabels: (_repo, _number, labels) => {
      state.labels = labels
      return done('addLabels')
    },
  }
  return { github, writes, state }
}
