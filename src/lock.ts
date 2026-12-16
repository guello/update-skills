import { readFile } from 'node:fs/promises'

export interface LockEntry {
  source?: unknown
  sourceType?: unknown
  sourceUrl?: unknown
  ref?: unknown
  commit?: unknown
  skillPath?: unknown
  skillName?: unknown
  computedHash?: unknown
  [key: string]: unknown
}

export interface Lock {
  version: number
  skills: Record<string, LockEntry>
}

export interface Repo {
  owner: string
  repo: string
}

export class LockError extends Error {
  override readonly name = 'LockError'
}

const OWNER = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/
const REPO = /^[A-Za-z0-9._-]{1,100}$/
const SHA = /^[0-9a-f]{40}$/

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isLock(value: unknown): value is Lock {
  return (
    isRecord(value) &&
    typeof value.version === 'number' &&
    isRecord(value.skills) &&
    Object.values(value.skills).every(entry => isRecord(entry))
  )
}

export async function readLock(path: string, label: string) {
  let text: string
  try {
    text = await readFile(path, 'utf8')
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      throw new LockError(`The lock file ${label} does not exist.`)
    }
    throw error
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    throw new LockError(`The lock file ${label} is not valid JSON.`)
  }
  if (!isLock(parsed)) {
    throw new LockError(`The lock file ${label} must be an object with "version" and "skills".`)
  }
  if (parsed.version !== 1 && parsed.version !== 2) {
    throw new LockError(
      `The lock file ${label} has version ${parsed.version}. This action reads versions 1 and 2.`,
    )
  }
  return parsed
}

export function stringifyLock(lock: Lock) {
  const sorted = (_: string, value: unknown) =>
    isRecord(value)
      ? Object.fromEntries(
          Object.entries(value).toSorted(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
        )
      : value
  return `${JSON.stringify(lock, sorted, 2)}\n`
}

export function githubRepo(entry: LockEntry): Repo | undefined {
  if (entry.sourceType !== 'github') return undefined
  const candidates = [entry.sourceUrl, entry.source].filter(value => typeof value === 'string')
  for (const candidate of candidates) {
    const match =
      /^(?:https:\/\/github\.com\/)?([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/.exec(candidate) ?? []
    const [, owner = '', repo = ''] = match
    if (OWNER.test(owner) && REPO.test(repo) && repo !== '.' && repo !== '..') {
      return { owner, repo }
    }
  }
  return undefined
}

export function commitOf(entry: LockEntry) {
  return typeof entry.commit === 'string' && SHA.test(entry.commit) ? entry.commit : undefined
}

export function isCommit(value: string) {
  return SHA.test(value)
}
