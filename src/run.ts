import { randomUUID } from 'node:crypto'
import { appendFile, mkdir, writeFile } from 'node:fs/promises'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'

import { checkSkills } from './check.ts'
import { type GitHub, HttpError, type Issue, type PullRequest } from './github.ts'
import { syncIssue } from './issue.ts'
import { LockError, type Repo, readLock } from './lock.ts'
import { BODY_LIMIT, compareLink, renderReport } from './markdown.ts'
import { markerOf } from './marker.ts'
import { syncPullRequest } from './pull-request.ts'

export interface RunOptions {
  workspace: string
  lockFile: string
  reportOnly: boolean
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

const PULL_REQUEST_ACCESS =
  'The token cannot write the pull request. Give the job the permissions "contents: write" and "pull-requests: write". In the repository settings, allow GitHub Actions to create pull requests.'

const ISSUE_ACCESS =
  'The token cannot write the issue. Give the job the permission "issues: write", and make sure that the repository has issues enabled.'

function explainDenied(help: string) {
  return (error: unknown): never => {
    if (
      error instanceof HttpError &&
      [401, 403, 404, 410].includes(error.status) &&
      !error.limited
    ) {
      throw new Error(`${help} ${error.message}`, { cause: error })
    }
    throw error
  }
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
  const global = lock.version === 3
  if (!options.reportOnly && !global && !branch) {
    log(
      `::error::${escapeCommand(`A pull request needs a branch to start from, and ${options.ref} is not a branch. Run the workflow on a branch or set report-only to true.`)}`,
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
  const upgradesLock = !options.reportOnly && lock.version === 1 && updates.length > 0
  const marker = `${markerOf(lockFile, updates)}\n`
  const body = renderReport(results, { lockFile, global, upgradesLock }, BODY_LIMIT - marker.length)
  const bodyPath = join(options.tempDir, `update-skills-${randomUUID()}.md`)
  await mkdir(options.tempDir, { recursive: true })
  await writeFile(bodyPath, body)
  if (options.summaryFile) await appendFile(options.summaryFile, body)

  let pull: PullRequest | undefined
  let issue: Issue | undefined
  if (!options.reportOnly && global) {
    issue = await syncIssue({
      github: options.github,
      repo: repoOf(options.repository),
      results,
      lockFile,
      body: marker + body,
      log,
    }).catch(explainDenied(ISSUE_ACCESS))
  } else if (!options.reportOnly && branch) {
    pull = await syncPullRequest({
      github: options.github,
      repo: repoOf(options.repository),
      base: branch,
      baseSha: options.sha,
      lock,
      results,
      lockFile,
      workspace,
      body: marker + body,
      log,
    }).catch(explainDenied(PULL_REQUEST_ACCESS))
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
    'issue-number': issue ? String(issue.number) : '',
    'issue-url': issue?.url ?? '',
  })
  return results.some(result => result.status === 'failed') ? 1 : 0
}
