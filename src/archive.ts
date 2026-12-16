import { Parser, type ReadEntry } from 'tar'

import { type SkillFile, isHashedPath } from './hash.ts'

export interface Archive {
  files: Map<string, SkillFile>
  links: Set<string>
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
  const archive: Archive = { files: new Map(), links: new Set() }
  let bytes = 0
  let entries = 0
  const parser = new Parser({ strict: true })
  const failures: Error[] = []
  const done = new Promise<void>(resolve => {
    parser.on('end', resolve)
    parser.on('error', (error: Error) => {
      failures.push(error)
      resolve()
    })
  })
  const check = () => {
    const [failure] = failures
    if (failure) throw failure
  }
  parser.on('entry', (entry: ReadEntry) => {
    entries++
    const path = archivePath(entry.path)
    if (entries > MAX_ENTRIES) parser.abort(new Error('The archive has too many entries.'))
    if (path === undefined || entry.type === 'Directory') {
      entry.resume()
      return
    }
    if (entry.type !== 'File' && entry.type !== 'OldFile' && entry.type !== 'ContiguousFile') {
      archive.links.add(path)
      entry.resume()
      return
    }
    const parts: Buffer[] = []
    entry.on('data', (chunk: Buffer) => {
      bytes += chunk.length
      if (bytes > MAX_BYTES) parser.abort(new Error('The archive is larger than 256 MiB.'))
      parts.push(chunk)
    })
    entry.on('end', () => {
      archive.files.set(path, {
        path,
        content: Buffer.concat(parts),
        executable: ((entry.mode ?? 0) & 0o111) !== 0,
      })
    })
  })
  for await (const chunk of chunks) {
    parser.write(Buffer.from(chunk))
    check()
  }
  parser.end()
  await done
  check()
  return archive
}

export function skillFiles(archive: Archive, dir: string) {
  const prefix = dir === '' ? '' : `${dir}/`
  const inside = (path: string) => path.startsWith(prefix)
  const link = [...archive.links].find(
    path => inside(path) && isHashedPath(path.slice(prefix.length)),
  )
  if (link !== undefined) {
    throw new Error(
      `The skill folder contains a link (${link}), which this action does not follow.`,
    )
  }
  return [...archive.files.values()]
    .filter(file => inside(file.path))
    .map(file => ({
      path: file.path.slice(prefix.length),
      content: file.content,
      executable: file.executable,
    }))
}
