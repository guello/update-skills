import { entries } from 'tar'

import { type SkillFile, isHashedPath } from './hash.ts'

export interface Archive {
  files: Map<string, SkillFile>
  links: Map<string, string>
}

const MAX_BYTES = 256 * 1024 * 1024
const MAX_ENTRIES = 100_000

function archivePath(path: string) {
  const parts = path.replace(/\/+$/, '').split('/').slice(1)
  const invalid =
    parts.length === 0 || parts.some(part => part === '' || part === '.' || part === '..')
  return invalid ? undefined : parts.join('/')
}

export async function readArchive(chunks: AsyncIterable<Uint8Array> | Iterable<Uint8Array>) {
  const archive: Archive = { files: new Map(), links: new Map() }
  let bytes = 0
  let count = 0
  for await (const entry of entries(chunks, { strict: true })) {
    count++
    if (count > MAX_ENTRIES) throw new Error('The archive has too many entries.')
    const path = archivePath(entry.path)
    if (path === undefined || entry.type === 'Directory') continue
    if (entry.type !== 'File' && entry.type !== 'OldFile' && entry.type !== 'ContiguousFile') {
      archive.links.set(path, entry.linkpath ?? '')
      continue
    }
    bytes += entry.size
    if (bytes > MAX_BYTES) throw new Error('The archive is larger than 256 MiB.')
    archive.files.set(path, {
      path,
      content: Buffer.from(await entry.arrayBuffer()),
      executable: ((entry.mode ?? 0) & 0o111) !== 0,
    })
  }
  return archive
}

export function skillFiles(archive: Archive, dir: string, showLinks = false): SkillFile[] {
  const prefix = dir === '' ? '' : `${dir}/`
  const inside = (path: string) => path.startsWith(prefix)
  const link = [...archive.links.keys()].find(
    path => inside(path) && isHashedPath(path.slice(prefix.length)),
  )
  if (link !== undefined && !showLinks) {
    throw new Error(
      `The skill folder contains a link (${link}), which this action does not follow.`,
    )
  }
  const links = [...archive.links].map(([path, target]) => ({
    path,
    content: Buffer.from(target),
    executable: false,
    link: target,
  }))
  return [...archive.files.values(), ...links]
    .filter(file => inside(file.path))
    .map(file => ({
      path: file.path.slice(prefix.length),
      content: file.content,
      executable: file.executable,
      link: file.link,
    }))
}
