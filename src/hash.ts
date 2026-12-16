import { createHash } from 'node:crypto'

import { parse, stringify } from 'yaml'

export interface SkillFile {
  path: string
  content: Buffer
  executable: boolean
  link?: string
}

const EXCLUDED_FILES = new Set(['metadata.json'])
const EXCLUDED_DIRS = new Set(['.git', '__pycache__', '__pypackages__'])
const LEGACY_EXCLUDED_DIRS = new Set(['.git', 'node_modules'])
const FRONTMATTER = /^﻿?---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/

export function isHashedPath(path: string) {
  const parts = path.split('/')
  return !parts.some(
    (part, index) =>
      EXCLUDED_FILES.has(part) || (index < parts.length - 1 && EXCLUDED_DIRS.has(part)),
  )
}

function normalizeLineEndings(content: Buffer) {
  if (content.includes(0) || !content.includes('\r\n')) return content
  return Buffer.from(content.toString('latin1').replaceAll('\r\n', '\n'), 'latin1')
}

export function skillHash(files: SkillFile[]) {
  const entries = files
    .filter(file => isHashedPath(file.path))
    .map(file => ({
      path: Buffer.from(file.path, 'utf8'),
      content: normalizeLineEndings(file.content),
    }))
    .toSorted((a, b) => Buffer.compare(a.path, b.path))
  const hash = createHash('sha256')
  for (const { path, content } of entries) {
    hash.update(path)
    hash.update('\0')
    hash.update(String(content.length))
    hash.update('\0')
    hash.update(content)
  }
  return hash.digest('hex')
}

export function isLegacyHashedPath(path: string) {
  return !path
    .split('/')
    .slice(0, -1)
    .some(part => LEGACY_EXCLUDED_DIRS.has(part))
}

export function legacySkillHash(files: SkillFile[]) {
  const hash = createHash('sha256')
  const entries = files
    .filter(file => isLegacyHashedPath(file.path))
    .toSorted((a, b) => a.path.localeCompare(b.path))
  for (const file of entries) {
    hash.update(file.path)
    hash.update(file.content)
  }
  return hash.digest('hex')
}

export function frontmatter(content: string): Record<string, unknown> {
  const match = FRONTMATTER.exec(content)
  if (!match) return {}
  const data: unknown = parse(match[1] ?? '')
  return typeof data === 'object' && data !== null && !Array.isArray(data)
    ? (data as Record<string, unknown>)
    : {}
}

function setFrontmatterName(raw: string, name: string) {
  const match = /^(﻿?---(\r?\n))([\s\S]*?)(\r?\n---(?:\r?\n|$))/.exec(raw)
  if (!match) return raw
  const [whole, open = '', eol = '\n', body = '', close = ''] = match
  const nameLine = stringify({ name }).trimEnd()
  const lines = body.split(/\r?\n/)
  const index = lines.findIndex(line => /^name\s*:/.test(line))
  if (index === -1) {
    lines.unshift(nameLine)
  } else {
    let end = index + 1
    while (end < lines.length && /^[ \t]/.test(lines[end] ?? '')) end++
    lines.splice(index, end - index, nameLine)
  }
  return open + lines.join(eol) + close + raw.slice(whole.length)
}

export function renameSkill(files: SkillFile[], name: string) {
  return files.map(file =>
    file.path === 'SKILL.md'
      ? { ...file, content: Buffer.from(setFrontmatterName(file.content.toString(), name)) }
      : file,
  )
}
