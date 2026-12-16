import { lstat, readFile, readdir } from 'node:fs/promises'
import { join, posix } from 'node:path'

import { type Archive, skillFiles } from './archive.ts'
import type { Commit, GitHub } from './github.ts'
import {
  type SkillFile,
  frontmatter,
  isHashedPath,
  isLegacyHashedPath,
  legacySkillHash,
  renameSkill,
  skillHash,
} from './hash.ts'
import { type Lock, type LockEntry, type Repo, commitOf, githubRepo, isCommit } from './lock.ts'

type Status = 'changed' | 'current' | 'pinned' | 'skipped' | 'failed'

export interface Result {
  name: string
  entry: LockEntry
  status: Status
  reason?: string
  repo?: Repo
  from?: string
  to?: string
  dir?: string
  skillPath?: string
  computedHash?: string
  files?: SkillFile[]
  previous?: SkillFile[]
  baseVerified?: boolean
  latest?: string
  commits?: Commit[]
  totalCommits?: number
  installed?: SkillFile[]
}

const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'build', '__pycache__'])

function sanitizeName(name: string) {
  return (
    name
      .toLowerCase()
      .replaceAll(/[^a-z0-9._]+/g, '-')
      .replaceAll(/^[.-]+|[.-]+$/g, '')
      .slice(0, 255) || 'unnamed-skill'
  )
}

export function installedDir(name: string) {
  return posix.join('.agents', 'skills', sanitizeName(name))
}

function dirOf(skillPath: string) {
  const dir = posix.dirname(skillPath)
  return dir === '.' ? '' : dir
}

function isSafeSkillPath(path: string) {
  const parts = path.split('/')
  return (
    parts.at(-1) === 'SKILL.md' && parts.every(part => part !== '' && part !== '.' && part !== '..')
  )
}

function declaredName(file: SkillFile | undefined): string | undefined {
  if (!file) return undefined
  try {
    const { name } = frontmatter(file.content.toString('utf8'))
    return typeof name === 'string' ? name.replaceAll(/[\p{Cc}\s]+/gu, ' ').trim() : undefined
  } catch {
    return undefined
  }
}

function locateSkill(archive: Archive, entry: LockEntry, lookup: string) {
  if (
    typeof entry.skillPath === 'string' &&
    isSafeSkillPath(entry.skillPath) &&
    archive.files.has(entry.skillPath)
  ) {
    return entry.skillPath
  }
  const candidates = [...archive.files.keys()]
    .filter(path => posix.basename(path) === 'SKILL.md')
    .filter(path => !path.split('/').some(part => SKIP_DIRS.has(part)))
    .map(path => ({ path, name: declaredName(archive.files.get(path)) }))
  const normalize = (name: string) => name.toLowerCase().replaceAll(/[\s_]+/g, '-')
  const exact = candidates.filter(({ name }) => name?.toLowerCase() === lookup.toLowerCase())
  const matches =
    exact.length > 0
      ? exact
      : candidates.filter(({ name }) => name !== undefined && normalize(name) === normalize(lookup))
  const [match] = matches
  if (!match) throw new Error(`No SKILL.md declares the name ${lookup} upstream.`)
  if (matches.length > 1) {
    throw new Error(
      `Several folders declare the name ${lookup} upstream: ${matches.map(({ path }) => path).join(', ')}.`,
    )
  }
  return match.path
}

async function readFolder(root: string, dir = ''): Promise<SkillFile[]> {
  const entries = await readdir(join(root, dir), { withFileTypes: true })
  const nested = await Promise.all(
    entries.map(async entry => {
      const path = dir === '' ? entry.name : `${dir}/${entry.name}`
      if (entry.isDirectory()) return entry.name === '.git' ? [] : readFolder(root, path)
      if (!entry.isFile()) return []
      const full = join(root, path)
      const [content, stats] = await Promise.all([readFile(full), lstat(full)])
      return [{ path, content, executable: (stats.mode & 0o111) !== 0 }]
    }),
  )
  return nested.flat()
}

export async function readInstalled(workspace: string, name: string) {
  const root = join(workspace, installedDir(name))
  const skill = await lstat(join(root, 'SKILL.md')).catch(() => {})
  return skill?.isFile() ? readFolder(root) : undefined
}

function lockedHash(files: SkillFile[], entry: LockEntry, version: number) {
  return (version === 1 ? legacySkillHash(files) : skillHash(files)) === entry.computedHash
}

async function commitsBetween(github: GitHub, repo: Repo, from: string, to: string, dir: string) {
  try {
    const compared = await github.compare(repo, from, to)
    const touching = dir === '' ? undefined : await github.pathCommits(repo, to, dir)
    return {
      commits: compared.commits.filter(commit => touching?.has(commit.sha) ?? true).toReversed(),
      totalCommits: compared.total,
    }
  } catch {
    return {}
  }
}

interface Target {
  name: string
  entry: LockEntry
  repo: Repo
  sha: string
}

interface Context {
  github: GitHub
  workspace: string
  version: number
  archiveAt: (repo: Repo, sha: string) => Promise<Archive>
}

function installedName(entry: LockEntry, name: string, files: SkillFile[]) {
  return typeof entry.skillName === 'string' &&
    declaredName(files.find(file => file.path === 'SKILL.md')) !== name
    ? renameSkill(files, name)
    : files
}

async function checkGlobalSkill(
  { github, workspace, archiveAt }: Context,
  { name, entry, repo, sha }: Target,
): Promise<Result> {
  const locked = typeof entry.skillFolderHash === 'string' ? entry.skillFolderHash : ''
  const lockedPath =
    typeof entry.skillPath === 'string' && isSafeSkillPath(entry.skillPath)
      ? entry.skillPath
      : undefined
  const from = commitOf(entry)
  const isLocked = (hashes: string[], files: () => SkillFile[]) =>
    locked !== '' &&
    (hashes.includes(locked) || (locked.length === 64 && skillHash(files()) === locked))
  const atLock =
    lockedPath === undefined ? [] : await github.folderHashes(repo, sha, dirOf(lockedPath))
  const base = { name, entry, repo, from, to: sha }
  if (locked !== '' && atLock.includes(locked)) return { ...base, status: 'current' }

  const archive = await archiveAt(repo, sha)
  const lookup = typeof entry.skillName === 'string' ? entry.skillName : name
  const skillPath = locateSkill(archive, entry, lookup)
  const dir = dirOf(skillPath)
  const raw = skillFiles(archive, dir, true)
  const hashes = skillPath === lockedPath ? atLock : await github.folderHashes(repo, sha, dir)
  if (skillPath === lockedPath && isLocked(hashes, () => raw)) {
    return { ...base, status: 'current' }
  }
  const change = { ...base, status: 'changed' as const, dir, skillPath, latest: hashes[0] }

  if (from && lockedPath !== undefined) {
    const old = await archiveAt(repo, from).catch(() => {})
    if (old?.files.has(lockedPath)) {
      const before = skillFiles(old, dirOf(lockedPath), true)
      const oldHashes = await github.folderHashes(repo, from, dirOf(lockedPath)).catch(() => [])
      return {
        ...change,
        files: installedName(entry, name, raw),
        previous: installedName(entry, name, before),
        baseVerified: isLocked(oldHashes, () => before),
        ...(await commitsBetween(github, repo, from, sha, dir)),
      }
    }
  }
  const hashed = (files: SkillFile[]) => files.filter(file => isHashedPath(file.path))
  const installed = await readInstalled(workspace, name)
  return {
    ...change,
    files: hashed(installedName(entry, name, raw)),
    previous: installed && hashed(installed),
  }
}

async function checkSkill(context: Context, { name, entry, repo, sha }: Target): Promise<Result> {
  const archive = await context.archiveAt(repo, sha)
  const lookup = typeof entry.skillName === 'string' ? entry.skillName : name
  const skillPath = locateSkill(archive, entry, lookup)
  const dir = dirOf(skillPath)
  const named = (files: SkillFile[]) => installedName(entry, name, files)
  const all = skillFiles(archive, dir)
  const files = named(all.filter(file => isHashedPath(file.path)))
  const computedHash = skillHash(files)
  const installed = await readInstalled(context.workspace, name)
  const ignoredByVersion1 = all.some(
    file => isHashedPath(file.path) && !isLegacyHashedPath(file.path),
  )
  const installedIsSame = () =>
    skillHash((installed ?? []).filter(file => isHashedPath(file.path))) === computedHash
  const base = { name, entry, repo, to: sha, dir, skillPath, computedHash, files, installed }
  const current =
    context.version === 1
      ? legacySkillHash(all) === entry.computedHash && (!ignoredByVersion1 || installedIsSame())
      : computedHash === entry.computedHash && skillPath === entry.skillPath
  const from = commitOf(entry)
  if (current) return { ...base, status: 'current', from }

  let previous: SkillFile[] | undefined
  let baseVerified = false
  if (
    from &&
    context.version === 2 &&
    typeof entry.skillPath === 'string' &&
    isSafeSkillPath(entry.skillPath)
  ) {
    const old = await context.archiveAt(repo, from).catch(() => {})
    if (old?.files.has(entry.skillPath)) {
      previous = named(
        skillFiles(old, dirOf(entry.skillPath)).filter(file => isHashedPath(file.path)),
      )
      baseVerified = skillHash(previous) === entry.computedHash
    }
  }
  if (!previous && installed) {
    previous = named(installed.filter(file => isHashedPath(file.path)))
    baseVerified = lockedHash(installed, entry, context.version)
  }

  const history = from ? await commitsBetween(context.github, repo, from, sha, dir) : {}
  return { ...base, status: 'changed', from, previous, baseVerified, ...history }
}

async function checkPin(
  github: GitHub,
  check: (target: Target) => Promise<Result>,
  pinned: Target,
  result: Result,
): Promise<Result> {
  const pin = `The lock pins this skill to commit ${pinned.sha.slice(0, 7)}.`
  try {
    const sha = await github.resolveCommit(pinned.repo, 'HEAD')
    const newest = await check({ ...pinned, sha })
    if (newest.status === 'current') return result
    const reason = `${pin} The default branch has a different version at commit ${sha.slice(0, 7)}.`
    return { ...result, status: 'pinned', reason }
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    return {
      ...result,
      status: 'pinned',
      reason: `${pin} The default branch could not be checked: ${reason}`,
    }
  }
}

export async function checkSkills(
  lock: Lock,
  github: GitHub,
  workspace: string,
  log: (line: string) => void,
) {
  const results: Result[] = []
  const archives = new Map<string, Promise<Archive>>()
  const archiveAt = (repo: Repo, sha: string) => {
    const key = `${repo.owner}/${repo.repo}@${sha}`
    const cached = archives.get(key) ?? github.archive(repo, sha)
    archives.set(key, cached)
    return cached
  }
  const context: Context = { github, workspace, version: lock.version, archiveAt }
  const check = (target: Target) =>
    lock.version === 3 ? checkGlobalSkill(context, target) : checkSkill(context, target)
  const groups = new Map<string, { repo: Repo; ref: string; names: string[] }>()
  for (const [name, entry] of Object.entries(lock.skills)) {
    const repo = githubRepo(entry)
    if (!repo || (lock.version === 3 && typeof entry.skillPath !== 'string')) {
      const reason = repo
        ? 'The lock does not record the path of the skill, so the skills CLI cannot update it. Add the skill again.'
        : 'The source is not a repository on github.com.'
      results.push({ name, entry, status: 'skipped', reason })
      continue
    }
    const ref = typeof entry.ref === 'string' && entry.ref !== '' ? entry.ref : 'HEAD'
    const key = `${repo.owner}/${repo.repo}#${ref}`.toLowerCase()
    const group = groups.get(key) ?? { repo, ref, names: [] }
    group.names.push(name)
    groups.set(key, group)
  }
  for (const { repo, ref, names } of groups.values()) {
    log(`Checking ${repo.owner}/${repo.repo}`)
    let sha: string
    try {
      sha = await github.resolveCommit(repo, ref)
      if (!isCommit(sha)) throw new Error(`GitHub did not resolve ${ref} to a commit.`)
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error)
      for (const name of names) {
        results.push({ name, entry: lock.skills[name] ?? {}, status: 'failed', reason, repo })
      }
      continue
    }
    for (const name of names) {
      const entry = lock.skills[name] ?? {}
      try {
        const target = { name, entry, repo, sha }
        const result = await check(target)
        const isPin = result.status === 'current' && isCommit(ref.toLowerCase())
        results.push(isPin ? await checkPin(github, check, target, result) : result)
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error)
        results.push({ name, entry, status: 'failed', reason, repo, to: sha })
      }
    }
  }
  return results.toSorted((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
}

export function migratedHash(entry: LockEntry, installed: SkillFile[] | undefined) {
  if (!installed || typeof entry.computedHash !== 'string') return ''
  return legacySkillHash(installed) === entry.computedHash
    ? skillHash(installed.filter(file => isHashedPath(file.path)))
    : ''
}
