import { type Result, installedDir, migratedHash, readInstalled } from './check.ts'
import type { GitHub, PullRequest, TreeChange } from './github.ts'
import { isHashedPath } from './hash.ts'
import { type Lock, type LockEntry, type Repo, stringifyLock } from './lock.ts'
import { commitMessage, titleOf } from './markdown.ts'

const LABELS = [
  {
    name: 'dependencies',
    color: '0366d6',
    description: 'Pull requests that update a dependency file',
  },
  { name: 'skills', color: '5319e7', description: 'Pull requests that update agent skills' },
]

function branchOf(lockFile: string) {
  const slug = lockFile
    .split('/')
    .map(part => part.replace(/^\.+/, ''))
    .filter(part => part !== '')
    .join('-')
    .replaceAll(/[^A-Za-z0-9._-]+/g, '-')
    .replaceAll(/\.{2,}/g, '.')
    .replace(/\.lock$/, '-lock')
  return `update-skills/${slug}`
}

async function nextLock(lock: Lock, results: Result[], workspace: string) {
  const byName = new Map(results.map(result => [result.name, result]))
  const skills: Record<string, LockEntry> = {}
  for (const [name, entry] of Object.entries(lock.skills)) {
    const result = byName.get(name)
    const resolved =
      result?.status === 'changed' || (result?.status === 'current' && lock.version === 1)
    if (resolved) {
      skills[name] = {
        ...entry,
        skillPath: result.skillPath,
        computedHash: result.computedHash,
        commit: result.to,
      }
    } else if (lock.version === 1) {
      skills[name] = {
        ...entry,
        computedHash: migratedHash(
          entry,
          result?.installed ?? (await readInstalled(workspace, name)),
        ),
      }
    } else {
      skills[name] = entry
    }
  }
  return { version: 2, skills }
}

async function treeChanges(lock: Lock, results: Result[], lockFile: string, workspace: string) {
  const changes: TreeChange[] = [
    {
      path: lockFile,
      content: Buffer.from(stringifyLock(await nextLock(lock, results, workspace))),
    },
  ]
  for (const result of results) {
    if (result.status !== 'changed' || !result.installed || !result.files) continue
    const dir = installedDir(result.name)
    const installed = new Map(result.installed.map(file => [file.path, file]))
    const next = new Set(result.files.map(file => file.path))
    for (const file of result.files) {
      const old = installed.get(file.path)
      if (old?.content.equals(file.content) && old.executable === file.executable) continue
      changes.push({
        path: `${dir}/${file.path}`,
        content: file.content,
        executable: file.executable,
      })
    }
    for (const path of installed.keys()) {
      if (isHashedPath(path) && !next.has(path)) changes.push({ path: `${dir}/${path}` })
    }
  }
  return changes
}

interface Sync {
  github: GitHub
  repo: Repo
  base: string
  baseSha: string
  lock: Lock
  results: Result[]
  lockFile: string
  workspace: string
  body: string
  log: (line: string) => void
}

async function addLabels({ github, repo, log }: Sync, pull: PullRequest) {
  const ready: string[] = []
  for (const label of LABELS) {
    try {
      await github.ensureLabel(repo, label)
      ready.push(label.name)
    } catch {
      log(
        `The label ${label.name} does not exist and the token cannot create it. The pull request goes on without it.`,
      )
    }
  }
  if (ready.length === 0) return
  try {
    await github.addLabels(repo, pull.number, ready)
  } catch {
    log('The token cannot add labels. The pull request goes on without them.')
  }
}

export async function syncPullRequest(sync: Sync): Promise<PullRequest | undefined> {
  const { github, repo, base, baseSha, results, log } = sync
  const branch = branchOf(sync.lockFile)
  const updates = results.filter(result => result.status === 'changed')
  const existing = await github.findPullRequest(repo, branch, base)
  if (updates.length === 0) {
    if (!existing || results.some(result => result.status === 'failed')) return undefined
    await github.updatePullRequest(repo, existing.number, { state: 'closed' })
    await github.deleteBranch(repo, branch)
    log(`Closed pull request #${existing.number}, because the skills are up to date.`)
    return undefined
  }
  const tree = await github.createTree(
    repo,
    baseSha,
    await treeChanges(sync.lock, results, sync.lockFile, sync.workspace),
  )
  const head = await github.branchSha(repo, branch)
  const same = head !== undefined && (await github.commitTree(repo, head)) === tree
  if (!existing && same && (await github.wasClosed(repo, branch, base, head))) {
    log(
      `The pull request with these updates was closed, so the action does not open it again. The branch is ${branch}.`,
    )
    return undefined
  }
  if (!same) {
    const commit = await github.createCommit(repo, tree, baseSha, commitMessage(updates))
    await github.setBranch(repo, branch, commit, head !== undefined)
  }
  const title = titleOf(updates)
  let pull: PullRequest
  if (existing) {
    await github.updatePullRequest(repo, existing.number, { title, body: sync.body })
    pull = existing
  } else {
    pull = await github.createPullRequest(repo, { head: branch, base, title, body: sync.body })
  }
  await addLabels(sync, pull)
  log(`${existing ? 'Updated' : 'Opened'} pull request #${pull.number}: ${pull.url}`)
  return pull
}
