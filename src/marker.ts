import { createHash } from 'node:crypto'

import type { Result } from './check.ts'

const MARKER = /^<!-- update-skills lock=(\S*) updates=(\S*) -->/

function updateKey({ name, latest, computedHash = '' }: Result) {
  return createHash('sha256')
    .update(`${name}\0${latest ?? computedHash}`)
    .digest('hex')
    .slice(0, 16)
}

export function markerOf(lockFile: string, updates: Result[]) {
  return `<!-- update-skills lock=${encodeURIComponent(lockFile)} updates=${updates.map(update => updateKey(update)).join(',')} -->`
}

export function hasMarker(body: string, lockFile: string) {
  return MARKER.exec(body)?.[1] === encodeURIComponent(lockFile)
}

export function findDismissed<Item extends { body: string }>(
  closed: Item[],
  lockFile: string,
  updates: Result[],
) {
  const keys = updates.map(update => updateKey(update))
  return closed.find(({ body }) => {
    const dismissed = new Set(MARKER.exec(body)?.[2]?.split(','))
    return hasMarker(body, lockFile) && keys.every(key => dismissed.has(key))
  })
}
