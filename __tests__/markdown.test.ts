import { describe, expect, it } from 'vitest'

import type { Result } from '../src/check.ts'
import type { SkillFile } from '../src/hash.ts'
import { renderReport } from '../src/markdown.ts'

const ZWSP = String.fromCodePoint(0x20_0b)
const FROM = 'a'.repeat(40)
const TO = 'b'.repeat(40)

function file(path: string, content: string): SkillFile {
  return { path, content: Buffer.from(content), executable: false }
}

function changed(
  name: string,
  previous: SkillFile[],
  files: SkillFile[],
  message = 'Update',
): Result {
  return {
    name,
    entry: {},
    status: 'changed',
    repo: { owner: 'acme', repo: 'skills' },
    from: FROM,
    to: TO,
    dir: `skills/${name}`,
    previous,
    files,
    baseVerified: true,
    commits: [{ sha: TO, message, date: '2026-12-01T10:00:00Z' }],
  }
}

const options = { lockFile: 'skills-lock.json', global: false, upgradesLock: false }

describe('renderReport', () => {
  it('keeps hostile commit messages and file names inert', () => {
    const message = 'Fixes #1 @admin <img src=x onerror=alert(1)> [x](https://e.example) ``'
    const body = renderReport(
      [
        changed(
          'alpha',
          [file('SKILL.md', 'old\n')],
          [file('SKILL.md', 'new\n'), file('a`b|[x](y)<b>.md', 'x\n')],
          message,
        ),
      ],
      options,
    )

    expect(body).toContain(
      `\`\`\` F${ZWSP}ixes #1 @${ZWSP}admin <img src=x onerror=alert(1)> [x](https://e.example) \`\` \`\`\` (2026-12-01)`,
    )
    expect(body).toContain(`| \`\`a\`b\\|[x](y)<b>.md\`\` | added | +1 -0 |`)
    expect(body).not.toContain('@admin')
  })

  it('names a file that became a link', () => {
    const before = file('notes.md', '../../secret')
    const body = renderReport([changed('alpha', [before], [{ ...before, link: '../../secret' }])], {
      ...options,
      global: true,
    })

    expect(body).toContain('- Links: `notes.md` to `../../secret`.')
    expect(body).toContain('| `notes.md` | modified |')
  })

  it('shows invisible characters and breaks closing keywords in the diff', () => {
    const hidden = String.fromCodePoint(0xe0_061, 0x20_2e)
    const body = renderReport(
      [
        changed(
          'alpha',
          [file('SKILL.md', 'old\n')],
          [file('SKILL.md', `a${hidden}b ❤️\nCloses #1\n`)],
        ),
      ],
      options,
    )

    expect(body).toContain('+a<U+E0061><U+202E>b ❤️')
    expect(body).toContain('- Files with invisible characters: `SKILL.md`.')
    expect(body).not.toContain('Closes #1')
  })
})
