import { structuredPatch } from 'diff'

import { type SkillFile, frontmatter } from './hash.ts'

type FileStatus = 'added' | 'modified' | 'removed' | 'renamed'

export interface FileChange {
  path: string
  from?: string
  status: FileStatus
  binary: boolean
  executable: boolean
  link?: string
  additions: number
  deletions: number
  patch: string[]
}

export interface Facts {
  scripts: FileChange[]
  added: FileChange[]
  invisible: FileChange[]
  links: FileChange[]
  frontmatter: { key: string; status: FileStatus }[] | 'unreadable' | undefined
}

const MAX_EDITS = 2000
export const INVISIBLE =
  /(?!(?<=\p{Emoji})\uFE0F|(?<=[\p{Extended_Pictographic}\p{Emoji_Modifier}\uFE0F])\u200D(?=\p{Extended_Pictographic}))[\p{Cf}\p{Default_Ignorable_Code_Point}]/gu

const SCRIPT_EXTENSIONS = new Set([
  '.bash',
  '.bat',
  '.cjs',
  '.cmd',
  '.js',
  '.mjs',
  '.php',
  '.pl',
  '.ps1',
  '.py',
  '.rb',
  '.sh',
  '.ts',
  '.zsh',
])

function isBinary(file: SkillFile | undefined) {
  return file?.content.includes(0) ?? false
}
function text(file: SkillFile | undefined) {
  return file ? file.content.toString('utf8') : ''
}

function isScript(file: SkillFile) {
  const dot = file.path.lastIndexOf('.')
  const extension = dot > file.path.lastIndexOf('/') ? file.path.slice(dot).toLowerCase() : ''
  return (
    file.executable ||
    SCRIPT_EXTENSIONS.has(extension) ||
    file.content.subarray(0, 2).toString() === '#!'
  )
}

function patchOf(path: string, before: SkillFile | undefined, after: SkillFile | undefined) {
  const header = [
    `--- ${before ? `a/${path}` : '/dev/null'}`,
    `+++ ${after ? `b/${path}` : '/dev/null'}`,
  ]
  if (isBinary(before) || isBinary(after)) {
    return { lines: [...header, 'Binary file not shown'], additions: 0, deletions: 0 }
  }
  const hunksOf = (old: string, next: string) =>
    structuredPatch(path, path, old, next, undefined, undefined, { context: 3 }).hunks
  const hunks = structuredPatch(path, path, text(before), text(after), undefined, undefined, {
    context: 3,
    maxEditLength: MAX_EDITS,
  })?.hunks ?? [...hunksOf(text(before), ''), ...hunksOf('', text(after))]
  const lines = [...header]
  let additions = 0
  let deletions = 0
  for (const hunk of hunks) {
    const oldStart = hunk.oldLines === 0 ? hunk.oldStart - 1 : hunk.oldStart
    const newStart = hunk.newLines === 0 ? hunk.newStart - 1 : hunk.newStart
    lines.push(`@@ -${oldStart},${hunk.oldLines} +${newStart},${hunk.newLines} @@`)
    for (const line of hunk.lines) {
      if (line.startsWith('+')) additions++
      if (line.startsWith('-')) deletions++
      lines.push(line)
    }
  }
  return { lines, additions, deletions }
}

export function compareFiles(previous: SkillFile[] | undefined, next: SkillFile[]) {
  const before = new Map((previous ?? []).map(file => [file.path, file]))
  const after = new Map(next.map(file => [file.path, file]))
  const changes: FileChange[] = []
  const paths = [...new Set([...before.keys(), ...after.keys()])].toSorted()
  for (const path of paths) {
    const old = before.get(path)
    const current = after.get(path)
    if (
      old &&
      current &&
      old.content.equals(current.content) &&
      old.executable === current.executable &&
      old.link === current.link
    ) {
      continue
    }
    const status: FileStatus = !old ? 'added' : !current ? 'removed' : 'modified'
    const { lines, additions, deletions } = patchOf(path, old, current)
    changes.push({
      path,
      status,
      binary: isBinary(old) || isBinary(current),
      executable: current ? isScript(current) : false,
      link: current?.link,
      additions,
      deletions,
      patch: lines,
    })
  }
  for (const removed of changes.filter(change => change.status === 'removed')) {
    const old = before.get(removed.path)
    const added = changes.find(
      change =>
        change.status === 'added' &&
        old &&
        change.link === old.link &&
        after.get(change.path)?.content.equals(old.content),
    )
    if (!added) continue
    changes.splice(changes.indexOf(removed), 1)
    Object.assign(added, {
      status: 'renamed',
      from: removed.path,
      additions: 0,
      deletions: 0,
      patch: [],
    })
  }
  return changes
}

function frontmatterChanges(
  previous: SkillFile[] | undefined,
  next: SkillFile[],
): Facts['frontmatter'] {
  const before = previous?.find(file => file.path === 'SKILL.md')
  const after = next.find(file => file.path === 'SKILL.md')
  if (!previous || !after || before?.content.equals(after.content)) return undefined
  let old: Record<string, unknown>
  let current: Record<string, unknown>
  try {
    old = before ? frontmatter(text(before)) : {}
    current = frontmatter(text(after))
  } catch {
    return 'unreadable'
  }
  const keys = [...new Set([...Object.keys(old), ...Object.keys(current)])].toSorted()
  const changes = keys.flatMap((key): { key: string; status: FileStatus }[] => {
    if (!(key in old)) return [{ key, status: 'added' }]
    if (!(key in current)) return [{ key, status: 'removed' }]
    return JSON.stringify(old[key]) === JSON.stringify(current[key])
      ? []
      : [{ key, status: 'modified' }]
  })
  return changes.length > 0 ? changes : undefined
}

export function factsOf(
  previous: SkillFile[] | undefined,
  next: SkillFile[],
  changes: FileChange[],
): Facts {
  return {
    scripts: changes.filter(change => change.status !== 'removed' && change.executable),
    added: changes.filter(change => change.status === 'added'),
    invisible: changes.filter(change =>
      change.patch.some(line => line.startsWith('+') && line.search(INVISIBLE) !== -1),
    ),
    links: changes.filter(change => change.link !== undefined),
    frontmatter: frontmatterChanges(previous, next),
  }
}
