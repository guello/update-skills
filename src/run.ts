import { randomUUID } from 'node:crypto'
import { appendFile, mkdir, writeFile } from 'node:fs/promises'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'

import { checkSkills } from './check.ts'
import type { GitHub, PullRequest } from './github.ts'
import { LockError, type Repo, readLock } from './lock.ts'
import { compareLink, renderReport } from './markdown.ts'
import { syncPullRequest } from './pull-request.ts'

export interface RunOptions {
  workspace: string
  lockFile: string
  createPullRequest: boolean
  repository: string
  ref: string
  sha: string
  tempDir: string
  outputFile?: string
  summaryFile?: string
  github: GitHub
  log: (line: string) => void
}

export function escapeCommand(value: string) {
  return value
    .replaceAll('%', '%25')
    .replaceAll('\r', '%0D')
    .replaceAll('\n', '%0A')
    .replaceAll('##[', '## [')
}

async function setOutputs(file: string | undefined, outputs: Record<string, string>) {
  if (!file) return
  const text = Object.entries(outputs)
    .map(([key, value]) => {
      const delimiter = `ghadelimiter_${randomUUID()}`
      return `${key}<<${delimiter}\n${value}\n${delimiter}\n`
    })
    .join('')
  await appendFile(file, text)
}

function repoOf(repository: string): Repo {
  const [owner = '', repo = ''] = repository.split('/')
  if (!owner || !repo) {
    throw new Error(`GITHUB_REPOSITORY is not in the owner/repo form: ${repository}`)
  }
  return { owner, repo }
}

export async function run(options: RunOptions) {
  const { workspace, log } = options
  const path = resolve(workspace, options.lockFile)
  const lockFile = relative(workspace, path).split(sep).join('/')
  if (lockFile === '' || lockFile.startsWith('../') || isAbsolute(lockFile)) {
    log(
      `::error::${escapeCommand(`The lock-file input must name a file inside the workspace: ${options.lockFile}`)}`,
    )
    return 1
  }
  let lock
  try {
    lock = await readLock(path, lockFile)
  } catch (error) {
    if (!(error instanceof LockError)) throw error
    log(`::error::${escapeCommand(error.message)}`)
    return 1
  }
  const branch = options.ref.startsWith('refs/heads/')
    ? options.ref.slice('refs/heads/'.length)
    : undefined
  if (options.createPullRequest && !branch) {
    log(
      `::error::${escapeCommand(`A pull request needs a branch to start from, and ${options.ref} is not a branch. Run the workflow on a branch or set create-pull-request to false.`)}`,
    )
    return 1
  }

  const results = await checkSkills(lock, options.github, workspace, log)
  for (const result of results) {
    log(
      escapeCommand(
        `${result.status.padEnd(8)} ${result.name}${result.reason ? `: ${result.reason}` : ''}`,
      ),
    )
    if (result.status === 'failed') {
      log(
        `::warning::${escapeCommand(`${result.name} could not be checked. ${result.reason ?? ''}`)}`,
      )
    }
  }
  const updates = results.filter(result => result.status === 'changed')
  const body = renderReport(results, {
    lockFile,
    upgradesLock: options.createPullRequest && lock.version === 1 && updates.length > 0,
  })
  const bodyPath = join(options.tempDir, `update-skills-${randomUUID()}.md`)
  await mkdir(options.tempDir, { recursive: true })
  await writeFile(bodyPath, body)
  if (options.summaryFile) await appendFile(options.summaryFile, body)

  let pull: PullRequest | undefined
  if (options.createPullRequest && branch) {
    pull = await syncPullRequest({
      github: options.github,
      repo: repoOf(options.repository),
      base: branch,
      baseSha: options.sha,
      lock,
      results,
      lockFile,
      workspace,
      body,
      log,
    })
  }

  const changed = updates.map(result => ({
    name: result.name,
    source: result.repo ? `${result.repo.owner}/${result.repo.repo}` : '',
    from: result.from,
    to: result.to,
    compareUrl: compareLink(result),
  }))
  await setOutputs(options.outputFile, {
    changed: String(updates.length > 0),
    'changed-skills': JSON.stringify(changed),
    'body-path': bodyPath,
    'pull-request-number': pull ? String(pull.number) : '',
    'pull-request-url': pull?.url ?? '',
  })
  return results.some(result => result.status === 'failed') ? 1 : 0
}
