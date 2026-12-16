import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

import { HttpError } from '../src/github.ts'
import { type Lock, stringifyLock } from '../src/lock.ts'
import { run } from '../src/run.ts'
import {
  BOT,
  type Files,
  fakeGitHub,
  folderHash,
  sha,
  temporaryDir,
  writeFiles,
} from './helpers.ts'

const LOCK_FILE = '.agents/.skill-lock.json'
const [V1, V2, V3] = [sha('1'), sha('2'), sha('3')]

function skill(name: string, text: string): Files {
  return { [`skills/${name}/SKILL.md`]: `---\nname: ${name}\n---\n\n${text}\n` }
}

const SNAPSHOTS: Record<string, Files> = {
  [V1]: { ...skill('alpha', 'One.'), ...skill('beta', 'One.') },
  [V2]: { ...skill('alpha', 'Two.'), ...skill('beta', 'One.') },
  [V3]: { ...skill('alpha', 'Two.'), ...skill('beta', 'Three.') },
}

function entry(name: string, commit: string, values = {}) {
  return {
    commit,
    skillFolderHash: folderHash(SNAPSHOTS[commit] ?? {}, `skills/${name}`),
    skillPath: `skills/${name}/SKILL.md`,
    source: 'acme/skills',
    sourceType: 'github',
    sourceUrl: 'https://github.com/acme/skills.git',
    ...values,
  }
}

const LOCKED = { alpha: entry('alpha', V1), beta: entry('beta', V1) }

async function setUp(skills: Lock['skills'] = LOCKED) {
  const workspace = await temporaryDir()
  const upstream = { head: V2, snapshots: SNAPSHOTS }
  const fake = fakeGitHub({ 'acme/skills': upstream })
  const lock = (next: Lock['skills']) =>
    writeFiles(workspace, { [LOCK_FILE]: stringifyLock({ version: 3, skills: next }) })
  await lock(skills)
  const start = async () => {
    const lines: string[] = []
    const outputFile = join(await temporaryDir(), 'output')
    fake.writes.length = 0
    const exitCode = await run({
      workspace,
      lockFile: LOCK_FILE,
      reportOnly: false,
      repository: 'acme/app',
      ref: 'refs/tags/v1',
      sha: sha('d'),
      tempDir: workspace,
      outputFile,
      github: fake.github,
      log: line => lines.push(line),
    })
    const outputs = await readFile(outputFile, 'utf8')
    return {
      exitCode,
      lines,
      output: (name: string) => outputs.split(`${name}<<`)[1]?.split('\n')[1],
    }
  }
  return { ...fake, upstream, lock, start }
}

describe('issue for a global lock', () => {
  it('opens one issue, updates it, and closes it when the skills are current', async () => {
    const { start, state, writes, upstream, lock } = await setUp()

    const first = await start()
    expect(first.output('issue-number')).toBe('1')
    expect(first.output('pull-request-number')).toBe('')
    expect(state.issues[0]?.title).toBe('Update global skill alpha')
    expect(state.issues[0]?.body).toContain('npx skills update -g')
    expect(state.issues[0]?.body).toContain('+Two.')

    await start()
    expect(writes).toEqual(['updateIssue'])

    upstream.head = V3
    await start()
    expect(state.issues).toHaveLength(1)
    expect(state.issues[0]?.title).toBe('Update 2 global skills')
    expect(state.issues[0]?.body).toContain('+Three.')

    await lock({ alpha: entry('alpha', V3), beta: entry('beta', V3) })
    const last = await start()
    expect(last.output('issue-number')).toBe('')
    expect(state.issues[0]).toMatchObject({ state: 'closed', reason: 'completed' })

    await lock(LOCKED)
    await start()
    expect(state.issues.map(issue => issue.state)).toEqual(['closed', 'open'])
  })

  it('opens an issue that was closed by hand again only for new updates', async () => {
    const { start, state, writes, upstream } = await setUp()
    await start()
    Object.assign(state.issues[0] ?? {}, { state: 'closed' })

    await start()
    expect(writes).toEqual([])

    upstream.head = V3
    await start()
    expect(state.issues.map(issue => issue.state)).toEqual(['closed', 'open'])
  })

  it('keeps the issue open when a check fails and no update is found', async () => {
    const { start, state, writes, lock } = await setUp()
    await start()
    await lock({
      beta: entry('beta', V1),
      alpha: entry('alpha', V1, {
        source: 'acme/gone',
        sourceUrl: 'https://github.com/acme/gone.git',
      }),
    })

    const { exitCode } = await start()

    expect(exitCode).toBe(1)
    expect(writes).toEqual([])
    expect(state.issues[0]?.state).toBe('open')
  })

  it('never writes to an issue of a person or of another lock file', async () => {
    const { start, state } = await setUp()
    await start()
    const body = state.issues[0]?.body ?? ''
    const own = { url: '', title: 'Own', state: 'open' }
    const others = [
      { ...own, number: 1, author: 'person', body },
      { ...own, number: 2, author: BOT, body: `Quoted:\n${body}` },
      { ...own, number: 3, author: BOT, body: body.replace('.skill-lock.json', 'other.json') },
    ]
    state.issues = structuredClone(others)

    await start()

    expect(state.issues.slice(0, 3)).toEqual(others)
    expect(state.issues).toHaveLength(4)
  })

  it('keeps one issue when two runs create one at the same time', async () => {
    const { start, state, github } = await setUp()
    const createIssue = github.createIssue.bind(github)
    const both = Promise.withResolvers<boolean>()
    let waiting = 0
    github.createIssue = async (repo, issue) => {
      waiting++
      if (waiting === 2) both.resolve(true)
      await both.promise
      return createIssue(repo, issue)
    }

    await Promise.all([start(), start()])

    expect(state.issues.filter(issue => issue.state === 'open').map(issue => issue.number)).toEqual(
      [1],
    )
  })

  it('names the missing permission', async () => {
    const { start, github } = await setUp()
    github.createIssue = () => Promise.reject(new HttpError(403, 'GitHub answered 403.'))

    await expect(start()).rejects.toThrow('"issues: write"')
  })

  it('does not call an unknown or pinned version current', async () => {
    const { start, state } = await setUp({
      alpha: entry('alpha', V1, { commit: undefined }),
      beta: entry('beta', V1, { skillPath: undefined }),
    })
    const { lines } = await start()
    expect(lines).toContain('changed  alpha')
    expect(lines.join('\n')).toContain('skipped  beta: The lock does not record the path')
    expect(state.issues[0]?.body).toContain('does not record the commit')

    const pinned = await setUp({ alpha: entry('alpha', V1, { ref: V1 }) })
    const result = await pinned.start()
    expect(result.lines.join('\n')).toContain('pinned   alpha: The lock pins this skill')
    expect(pinned.state.issues).toEqual([])
  })
})
