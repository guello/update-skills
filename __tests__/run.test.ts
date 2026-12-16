import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

import { type SkillFile, legacySkillHash, skillHash } from '../src/hash.ts'
import { type Lock, stringifyLock } from '../src/lock.ts'
import { run } from '../src/run.ts'
import { type FakeRepo, type Files, fakeGitHub, sha, temporaryDir, writeFiles } from './helpers.ts'

const OLD = sha('a')
const NEW = sha('b')

const ALPHA_OLD: Files = {
  'SKILL.md': '---\nname: alpha\ndescription: Old alpha.\n---\n\nDo the old thing.\n',
}
const ALPHA_NEW: Files = {
  'SKILL.md':
    '---\nname: alpha\ndescription: New alpha.\nallowed-tools: Bash\n---\n\nDo the new thing.\n',
  'scripts/run.sh': { content: '#!/bin/sh\necho alpha\n', executable: true },
}
const BETA: Files = { 'SKILL.md': '---\nname: beta\ndescription: Beta.\n---\n\nBeta.\n' }

function inFolder(folder: string, files: Files) {
  return Object.fromEntries(
    Object.entries(files).map(([path, file]) => [`${folder}/${path}`, file]),
  )
}

function skillFiles(files: Files): SkillFile[] {
  return Object.entries(files).map(([path, file]) => {
    const { content, executable } =
      typeof file === 'string' ? { content: file, executable: false } : file
    return { path, content: Buffer.from(content), executable }
  })
}

const UPSTREAM: Record<string, FakeRepo> = {
  'acme/skills': {
    head: NEW,
    snapshots: {
      [OLD]: { ...inFolder('skills/alpha', ALPHA_OLD), ...inFolder('skills/beta', BETA) },
      [NEW]: { ...inFolder('skills/alpha', ALPHA_NEW), ...inFolder('skills/beta', BETA) },
    },
    commits: [
      { sha: NEW, message: 'Teach alpha the new thing\n\nDetails.', date: '2026-12-01T10:00:00Z' },
    ],
  },
}

const V2_LOCK = {
  version: 2,
  skills: {
    alpha: {
      commit: OLD,
      computedHash: skillHash(skillFiles(ALPHA_OLD)),
      skillPath: 'skills/alpha/SKILL.md',
      source: 'acme/skills',
      sourceType: 'github',
    },
    beta: {
      commit: OLD,
      computedHash: skillHash(skillFiles(BETA)),
      skillPath: 'skills/beta/SKILL.md',
      source: 'acme/skills',
      sourceType: 'github',
    },
    local: { computedHash: 'abc', source: './skills/local', sourceType: 'local' },
  },
}

async function setUp(lockFile: string, lock: Lock, files: Files = {}) {
  const workspace = await temporaryDir()
  const runner = await temporaryDir()
  await writeFiles(workspace, { ...files, [lockFile]: stringifyLock(lock) })
  return {
    workspace,
    lockFile,
    tempDir: runner,
    outputFile: join(runner, 'output'),
    summaryFile: join(runner, 'summary.md'),
    repository: 'acme/app',
    ref: 'refs/heads/main',
    sha: sha('f'),
  }
}

async function outputs(file: string) {
  const text = await readFile(file, 'utf8')
  const found: Record<string, string> = {}
  for (const [, key = '', , value = ''] of text.matchAll(/^([\w-]+)<<(\S+)\n([\s\S]*?)\n\2$/gm)) {
    found[key] = value
  }
  return found
}

describe('run', () => {
  it('reports a changed, a current and a non-GitHub skill without writing in report-only mode', async () => {
    const options = await setUp('skills-lock.json', V2_LOCK)
    const { github, writes } = fakeGitHub(UPSTREAM)
    const lines: string[] = []
    const code = await run({
      ...options,
      reportOnly: true,
      github,
      log: line => lines.push(line),
    })

    expect(code).toBe(0)
    expect(writes).toEqual([])
    expect(lines).toEqual([
      'Checking acme/skills',
      'changed  alpha',
      'current  beta',
      'skipped  local: The source is not a repository on github.com.',
    ])
    const out = await outputs(options.outputFile)
    expect(out.changed).toBe('true')
    expect(JSON.parse(out['changed-skills'] ?? '')).toEqual([
      {
        name: 'alpha',
        source: 'acme/skills',
        from: OLD,
        to: NEW,
        compareUrl: `https://github.com/acme/skills/compare/${OLD}...${NEW}`,
      },
    ])
    expect(out['pull-request-number']).toBe('')
    const body = await readFile(out['body-path'] ?? '', 'utf8')
    expect(await readFile(options.summaryFile, 'utf8')).toBe(body)
    expect(body).toContain(
      `Updates [\`alpha\`](https://github.com/acme/skills/tree/${NEW}/skills/alpha) from [\`aaaaaaa\`](https://github.com/acme/skills/commit/${OLD}) to [\`bbbbbbb\`](https://github.com/acme/skills/commit/${NEW}) in \`skills-lock.json\`.`,
    )
    expect(body).toContain('- Scripts or executable files: `scripts/run.sh` (added).')
    expect(body).toContain(
      '- `SKILL.md` frontmatter: `allowed-tools` (added), `description` (modified).',
    )
    expect(body).toContain('- The previous content matches the hash in the lock.')
    expect(body).toContain('`Teach alpha the new thing` (2026-12-01)')
    expect(body).toContain('+Do the new thing.')
    expect(await readFile(join(options.workspace, 'skills-lock.json'), 'utf8')).toBe(
      stringifyLock(V2_LOCK),
    )
  })

  it('opens a pull request that updates the lock and the tracked skill files', async () => {
    const options = await setUp(
      'skills-lock.json',
      V2_LOCK,
      inFolder('.agents/skills/alpha', ALPHA_OLD),
    )
    const { github, writes, state } = fakeGitHub(UPSTREAM)
    const lines: string[] = []
    const code = await run({
      ...options,
      reportOnly: false,
      github,
      log: line => lines.push(line),
    })

    expect(code).toBe(0)
    expect(writes).toEqual([
      'createTree',
      'createCommit',
      'setBranch',
      'createPullRequest',
      'ensureLabel',
      'addLabels',
    ])
    expect(state.created).toMatchObject({
      head: 'update-skills/skills-lock.json',
      base: 'main',
      title: 'chore(deps): update alpha from aaaaaaa to bbbbbbb',
    })
    expect(state.labels).toEqual(['dependencies'])
    expect(lines).toContain(
      'The label skills does not exist and the token cannot create it, so the action does not add it.',
    )
    const changes = state.changes ?? []
    expect(changes.map(change => [change.path, change.executable ?? false])).toEqual([
      ['skills-lock.json', false],
      ['.agents/skills/alpha/SKILL.md', false],
      ['.agents/skills/alpha/scripts/run.sh', true],
    ])
    const lock = JSON.parse(changes[0]?.content?.toString() ?? '') as typeof V2_LOCK
    expect(lock.skills.alpha).toEqual({
      ...V2_LOCK.skills.alpha,
      commit: NEW,
      computedHash: skillHash(skillFiles(ALPHA_NEW)),
    })
    expect(lock.skills.beta).toEqual(V2_LOCK.skills.beta)
    expect((await outputs(options.outputFile))['pull-request-number']).toBe('7')
  })

  it('opens a closed pull request again only for new updates', async () => {
    const options = await setUp('skills-lock.json', V2_LOCK)
    const { github, state, writes } = fakeGitHub(UPSTREAM)
    const runOnce = () => run({ ...options, reportOnly: false, github, log: () => {} })
    await runOnce()
    const { body = '' } = state.created ?? {}
    writes.length = 0

    state.closed = [{ number: 7, body }]
    await runOnce()
    expect(writes).toEqual([])

    state.closed = [{ number: 7, body: body.replace(/updates=\S+/, 'updates=0123456789abcdef') }]
    await runOnce()
    expect(writes).toContain('createPullRequest')
  })

  it('opens the pull request when an earlier run only made the branch', async () => {
    const options = await setUp('skills-lock.json', V2_LOCK)
    const { github, state, writes } = fakeGitHub(UPSTREAM)
    state.branch = sha('c')
    state.branchTree = 'new-tree'
    await run({ ...options, reportOnly: false, github, log: () => {} })
    expect(writes).toContain('createPullRequest')
  })

  it('converts a version 1 lock in another folder to version 2', async () => {
    const lockFile = '.agents/skills-lock.json'
    const v1 = {
      version: 1,
      skills: {
        alpha: {
          source: 'acme/skills',
          sourceType: 'github',
          computedHash: legacySkillHash(skillFiles(ALPHA_OLD)),
        },
        beta: {
          source: 'acme/skills',
          sourceType: 'github',
          computedHash: legacySkillHash(skillFiles(BETA)),
        },
      },
    }
    const options = await setUp(lockFile, v1)
    const { github, state } = fakeGitHub(UPSTREAM)
    const code = await run({ ...options, reportOnly: false, github, log: () => {} })

    expect(code).toBe(0)
    expect(state.created).toMatchObject({
      head: 'update-skills/agents-skills-lock.json',
      title: 'chore(deps): update alpha to bbbbbbb',
    })
    expect(state.created?.body).toContain('the diff shows the new version in full')
    expect(state.created?.body).toContain('converts `.agents/skills-lock.json` to lock version 2')
    expect(state.changes?.map(change => change.path)).toEqual([lockFile])
    expect(JSON.parse(state.changes?.[0]?.content?.toString() ?? '')).toEqual({
      version: 2,
      skills: {
        alpha: {
          ...v1.skills.alpha,
          commit: NEW,
          computedHash: skillHash(skillFiles(ALPHA_NEW)),
          skillPath: 'skills/alpha/SKILL.md',
        },
        beta: {
          ...v1.skills.beta,
          commit: NEW,
          computedHash: skillHash(skillFiles(BETA)),
          skillPath: 'skills/beta/SKILL.md',
        },
      },
    })
  })

  it('keeps the commit of a pinned skill when it converts a version 1 lock', async () => {
    const entry = { source: 'acme/skills', sourceType: 'github' }
    const options = await setUp('skills-lock.json', {
      version: 1,
      skills: {
        alpha: { ...entry, ref: OLD, computedHash: legacySkillHash(skillFiles(ALPHA_OLD)) },
        beta: { ...entry, computedHash: 'old' },
      },
    })
    const { github, state } = fakeGitHub(UPSTREAM)
    const lines: string[] = []
    await run({ ...options, reportOnly: false, github, log: line => lines.push(line) })

    expect(lines.join('\n')).toContain('pinned   alpha')
    expect(JSON.parse(state.changes?.[0]?.content?.toString() ?? '')).toMatchObject({
      skills: { alpha: { commit: OLD, computedHash: skillHash(skillFiles(ALPHA_OLD)) } },
    })
  })

  it('fails after the report when an upstream repository cannot be read', async () => {
    const lock = { version: 2, skills: { gone: { ...V2_LOCK.skills.alpha, source: 'acme/gone' } } }
    const options = await setUp('skills-lock.json', lock)
    const { github, writes } = fakeGitHub(UPSTREAM)
    const lines: string[] = []
    const code = await run({
      ...options,
      reportOnly: false,
      github,
      log: line => lines.push(line),
    })

    expect(code).toBe(1)
    expect(writes).toEqual([])
    expect(lines).toContain(
      '::warning::gone could not be checked. GitHub answered 404 for acme/gone.',
    )
    expect((await outputs(options.outputFile)).changed).toBe('false')
  })

  it('keeps an upstream reason with a line break on one escaped log line', async () => {
    const options = await setUp('skills-lock.json', V2_LOCK)
    const { github } = fakeGitHub(UPSTREAM)
    const lines: string[] = []
    await run({
      ...options,
      reportOnly: true,
      github: {
        ...github,
        resolveCommit: () => Promise.reject(new Error('bad\n::error::x')),
      },
      log: line => lines.push(line),
    })

    expect(lines).toContain('failed   alpha: bad%0A::error::x')
    expect(lines.some(line => line.startsWith('::error::'))).toBe(false)
  })
})
