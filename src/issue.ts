import type { Result } from './check.ts'
import type { GitHub, Issue } from './github.ts'
import { addLabels } from './labels.ts'
import type { Repo } from './lock.ts'
import { issueTitleOf } from './markdown.ts'
import { findDismissed, hasMarker, markerOf } from './marker.ts'

interface Sync {
  github: GitHub
  repo: Repo
  results: Result[]
  lockFile: string
  body: string
  log: (line: string) => void
}

export async function syncIssue(sync: Sync): Promise<Issue | undefined> {
  const { github, repo, results, lockFile, body, log } = sync
  const updates = results.filter(result => result.status === 'changed')
  const author = await github.login()
  const find = async (state: 'open' | 'closed') =>
    (await github.issues(repo, author, state))
      .filter(issue => issue.author === author && hasMarker(issue.body, lockFile))
      .toSorted((a, b) => a.number - b.number)
  const closeDuplicates = async (duplicates: Issue[], kept: Issue) => {
    for (const { number } of duplicates) {
      await github.updateIssue(repo, number, {
        state: 'closed',
        state_reason: 'not_planned',
        body: `${markerOf(lockFile, [])}\nDuplicate of #${kept.number}.\n`,
      })
      log(`Closed issue #${number}, because it is a duplicate of #${kept.number}.`)
    }
  }

  const [existing, ...duplicates] = await find('open')
  if (existing) await closeDuplicates(duplicates, existing)
  if (updates.length === 0) {
    if (!existing || results.some(result => result.status === 'failed')) return undefined
    await github.updateIssue(repo, existing.number, {
      state: 'closed',
      state_reason: 'completed',
      body,
    })
    log(`Closed issue #${existing.number}, because the skills are up to date.`)
    return undefined
  }
  const title = issueTitleOf(updates)
  if (existing) {
    await github.updateIssue(repo, existing.number, { title, body })
    log(`Updated issue #${existing.number}: ${existing.url}`)
    return existing
  }
  const dismissed = findDismissed(await find('closed'), lockFile, updates)
  if (dismissed) {
    log(
      `Issue #${dismissed.number} with these updates was closed, so the action does not open it again.`,
    )
    return undefined
  }
  const created = await github.createIssue(repo, { title, body })
  const [kept = created, ...later] = await find('open')
  if (kept.number < created.number) {
    await closeDuplicates(later, kept)
    return kept
  }
  await addLabels(github, repo, created.number, log)
  log(`Opened issue #${created.number}: ${created.url}`)
  return created
}
