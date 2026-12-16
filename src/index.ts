import { tmpdir } from 'node:os'

import { createGitHub } from './github.ts'
import { escapeCommand, run } from './run.ts'

function input(name: string) {
  return (process.env[`INPUT_${name.toUpperCase()}`] ?? '').trim()
}

function booleanInput(name: string) {
  const value = input(name)
  if (['true', 'True', 'TRUE'].includes(value)) return true
  if (['false', 'False', 'FALSE'].includes(value)) return false
  throw new Error(`The ${name} input must be true or false.`)
}

function log(line: string) {
  process.stdout.write(`${line}\n`)
}

try {
  const token = input('token')
  const reportOnly = booleanInput('report-only')
  if (!reportOnly && token === '') {
    throw new Error('The token input is empty. Give a token, or set report-only to true.')
  }
  process.exitCode = await run({
    workspace: process.env.GITHUB_WORKSPACE ?? process.cwd(),
    lockFile: input('lock-file') || 'skills-lock.json',
    reportOnly,
    repository: process.env.GITHUB_REPOSITORY ?? '',
    ref: process.env.GITHUB_REF ?? '',
    sha: process.env.GITHUB_SHA ?? '',
    tempDir: process.env.RUNNER_TEMP ?? tmpdir(),
    outputFile: process.env.GITHUB_OUTPUT,
    summaryFile: process.env.GITHUB_STEP_SUMMARY,
    github: createGitHub(token),
    log,
  })
} catch (error) {
  const message = error instanceof Error ? error.message : String(error)
  log(`::error::${escapeCommand(message)}`)
  process.exitCode = 1
}
