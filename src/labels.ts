import type { GitHub } from './github.ts'
import type { Repo } from './lock.ts'

const LABELS = [
  { name: 'dependencies', color: '0366d6', description: 'Updates of a dependency file' },
  { name: 'skills', color: '5319e7', description: 'Updates of agent skills' },
]

export async function addLabels(
  github: GitHub,
  repo: Repo,
  number: number,
  log: (line: string) => void,
) {
  const ready: string[] = []
  for (const label of LABELS) {
    try {
      await github.ensureLabel(repo, label)
      ready.push(label.name)
    } catch {
      log(
        `The label ${label.name} does not exist and the token cannot create it, so the action does not add it.`,
      )
    }
  }
  if (ready.length === 0) return
  try {
    await github.addLabels(repo, number, ready)
  } catch {
    log('The token cannot add labels, so the action adds none.')
  }
}
