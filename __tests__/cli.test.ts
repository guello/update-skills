import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

import { installSkills, listSkills } from 'skills'
import { describe, expect, it } from 'vitest'

import { readInstalled } from '../src/check.ts'
import { legacySkillHash, skillHash } from '../src/hash.ts'
import { temporaryDir, writeFiles } from './helpers.ts'

const SKILL = {
  'SKILL.md': '---\nname: demo\ndescription: A demo skill.\n---\r\n\r\n# Demo\r\n',
  'metadata.json': '{"source": "registry"}\n',
  'references/guide.md': '# Guide\n',
  'scripts/run.sh': { content: '#!/bin/sh\necho demo\n', executable: true },
}

async function install(lockfile: boolean) {
  const source = await temporaryDir()
  const project = await temporaryDir()
  await writeFiles(join(source, 'demo'), SKILL)
  await installSkills(join(source, 'demo'), {
    cwd: project,
    agents: ['universal'],
    mode: 'copy',
    lockfile,
    telemetry: false,
  })
  return project
}

describe('the skills CLI', () => {
  it('writes the same computedHash as skillHash', async () => {
    const project = await install(true)
    const lock = JSON.parse(await readFile(join(project, 'skills-lock.json'), 'utf8')) as {
      skills: { demo: { computedHash: string } }
    }
    const files = Object.entries(SKILL).map(([path, file]) => {
      const { content, executable } =
        typeof file === 'string' ? { content: file, executable: false } : file
      return { path, content: Buffer.from(content), executable }
    })
    expect(skillHash(files)).toBe(lock.skills.demo.computedHash)
  })

  it('migrates a version 1 hash from legacySkillHash', async () => {
    const project = await install(false)
    const files = await readInstalled(project, 'demo')
    const lock = {
      version: 1,
      skills: {
        demo: {
          source: 'acme/skills',
          sourceType: 'github',
          computedHash: legacySkillHash(files ?? []),
        },
      },
    }
    await writeFile(join(project, 'skills-lock.json'), JSON.stringify(lock))
    const listed = await listSkills({ cwd: project, scope: 'project' })
    expect(listed.skills.map(skill => [skill.name, skill.status])).toEqual([['demo', 'tracked']])
  })
})
