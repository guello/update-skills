import type { Result } from './check.ts'
import { type Facts, type FileChange, INVISIBLE, compareFiles, factsOf } from './diff.ts'
import type { Repo } from './lock.ts'

export const BODY_LIMIT = 65_536
const TITLE_LIMIT = 72
const MAX_COMMITS = 30
const DIFF_OVERHEAD = 400
const ZWSP = String.fromCodePoint(0x20_0b)
const CONTROL = /[^\P{Cc}\t]/gu

interface Update {
  result: Result
  changes: FileChange[]
  facts: Facts
}

interface Options {
  lockFile: string
  global: boolean
  upgradesLock: boolean
}

interface Level {
  diffChars: number
  commits: boolean
}

function neutralize(value: string) {
  return value
    .replaceAll(CONTROL, '�')
    .replaceAll(
      INVISIBLE,
      match => `<U+${(match.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, '0')}>`,
    )
    .replaceAll('@', `@${ZWSP}`)
    .replaceAll(
      /\b(c)(lose[sd]?)\b|\b(f)(ix(?:e[sd])?)\b|\b(r)(esolve[sd]?)\b/gi,
      match => `${match.slice(0, 1)}${ZWSP}${match.slice(1)}`,
    )
}

function code(value: string, inTable = false) {
  const clean = neutralize(value.replaceAll(/\r?\n|\r/g, ' '))
  if (clean.trim() === '') return '` `'
  const longest = Math.max(0, ...(clean.match(/`+/g) ?? []).map(run => run.length))
  const fence = '`'.repeat(longest + 1)
  const pad =
    clean.startsWith('`') || clean.endsWith('`') || (clean.startsWith(' ') && clean.endsWith(' '))
      ? ' '
      : ''
  return `${fence}${pad}${inTable ? clean.replaceAll('|', '\\|') : clean}${pad}${fence}`
}

function fenced(lines: string[], info: string) {
  const content = lines.join('\n')
  const longest = Math.max(0, ...(content.match(/`+/g) ?? []).map(run => run.length))
  const fence = '`'.repeat(Math.max(3, longest + 1))
  return `${fence}${info}\n${content}\n${fence}`
}

function short(sha: string) {
  return sha.slice(0, 7)
}
function segments(path: string) {
  return path
    .split('/')
    .map(part => encodeURIComponent(part).replaceAll('(', '%28').replaceAll(')', '%29'))
    .join('/')
}
function repoUrl({ owner, repo }: Repo) {
  return `https://github.com/${segments(owner)}/${segments(repo)}`
}
function commitLink(repo: Repo, sha: string) {
  return `[${code(short(sha))}](${repoUrl(repo)}/commit/${sha})`
}
function compareUrl(repo: Repo, from: string, to: string) {
  return `${repoUrl(repo)}/compare/${from}...${to}`
}
function historyUrl(repo: Repo, sha: string, dir: string) {
  return `${repoUrl(repo)}/commits/${sha}${dir === '' ? '' : `/${segments(dir)}`}`
}
function folderUrl(repo: Repo, sha: string, dir: string) {
  return `${repoUrl(repo)}/tree/${sha}${dir === '' ? '' : `/${segments(dir)}`}`
}

export function compareLink(result: Result): string | undefined {
  if (!result.repo || !result.to) return undefined
  return result.from
    ? compareUrl(result.repo, result.from, result.to)
    : historyUrl(result.repo, result.to, result.dir ?? '')
}

function skillLink(result: Result, inTable = false) {
  return result.repo && result.to
    ? `[${code(result.name, inTable)}](${folderUrl(result.repo, result.to, result.dir ?? '')})`
    : code(result.name, inTable)
}

function sentence(result: Result, { lockFile, global }: Options) {
  const { repo, from, to } = result
  if (!repo || !to) return ''
  const versions = from
    ? `from ${commitLink(repo, from)} to ${commitLink(repo, to)}`
    : `to ${commitLink(repo, to)}`
  return global
    ? `${skillLink(result)} has an update ${versions}.`
    : `Updates ${skillLink(result)} ${versions} in ${code(lockFile)}.`
}

function lineCount(change: FileChange) {
  if (change.binary) return 'binary'
  return change.status === 'renamed' ? '' : `+${change.additions} -${change.deletions}`
}

function fileList(changes: FileChange[]) {
  return changes.map(change => `${code(change.path)} (${change.status})`).join(', ')
}

function factLines({ result, facts }: Update) {
  const lines: string[] = []
  if (facts.scripts.length > 0) {
    lines.push(`- Scripts or executable files: ${fileList(facts.scripts)}.`)
  }
  if (facts.added.length > 0) {
    lines.push(`- Files added: ${facts.added.map(change => code(change.path)).join(', ')}.`)
  }
  if (facts.invisible.length > 0) {
    lines.push(
      `- Files with invisible characters: ${facts.invisible.map(change => code(change.path)).join(', ')}.`,
    )
  }
  if (facts.links.length > 0) {
    const links = facts.links.map(({ path, link = '' }) => `${code(path)} to ${code(link)}`)
    lines.push(
      `- Links: ${links.join(', ')}. The report does not show the content of a link target.`,
    )
  }
  if (facts.frontmatter === 'unreadable') {
    lines.push(`- ${code('SKILL.md')} frontmatter: the YAML could not be parsed.`)
  } else if (facts.frontmatter) {
    const keys = facts.frontmatter.map(({ key, status }) => `${code(key)} (${status})`)
    lines.push(`- ${code('SKILL.md')} frontmatter: ${keys.join(', ')}.`)
  }
  const { skillPath } = result.entry
  if (typeof skillPath === 'string' && result.skillPath && skillPath !== result.skillPath) {
    lines.push(`- The skill moved from ${code(skillPath)} to ${code(result.skillPath)}.`)
  }
  if (!result.previous) {
    lines.push(
      result.from
        ? '- The pinned version could not be read, so the diff shows the new version in full.'
        : '- The lock does not record the commit of the installed version, so the diff shows the new version in full.',
    )
  } else if (result.baseVerified === undefined) {
    lines.push(
      '- The lock does not record the commit of the installed version, so the diff starts from the files of the skill in this repository.',
    )
  } else {
    lines.push(
      result.baseVerified
        ? '- The previous content matches the hash in the lock.'
        : '- The previous content does not match the hash in the lock, so the diff base can differ from the pinned skill.',
    )
  }
  if (result.latest) {
    lines.push(`- Expected ${code('skillFolderHash')} after the update: ${code(result.latest)}.`)
  }
  return lines
}

function commitsBlock({ result }: Update, level: Level) {
  const { repo, from, to, commits, totalCommits } = result
  if (!repo || !to) return []
  const lines: string[] = []
  if (level.commits && commits) {
    for (const commit of commits.slice(0, MAX_COMMITS)) {
      const [subject = ''] = commit.message.split(/\r?\n|\r/)
      const text = subject.length > 72 ? `${subject.slice(0, 72)}...` : subject
      lines.push(`- ${commitLink(repo, commit.sha)} ${code(text)} (${commit.date.slice(0, 10)})`)
    }
  }
  if (from) {
    const url = compareUrl(repo, from, to)
    const listed = level.commits && commits !== undefined
    const more = listed && (commits.length > MAX_COMMITS || (totalCommits ?? 0) > 250)
    lines.push(
      listed
        ? `- ${more ? 'Additional commits viewable' : 'See full diff'} in [compare view](${url})`
        : `- Commits and full diff in [compare view](${url})`,
    )
  }
  lines.push(`- [History of the skill folder](${historyUrl(repo, to, result.dir ?? '')})`)
  return ['<details>', '<summary>Commits</summary>', '', ...lines, '', '</details>']
}

function diffBlock(changes: FileChange[], diffChars: number) {
  const lines = changes
    .flatMap(change => change.patch)
    .map(line => (line.startsWith('@@ ') ? line : neutralize(line)))
  if (lines.length === 0) return []
  if (diffChars <= 0) {
    return [
      'The diff is not shown because the description is too long. Open the compare view or the history link to read it.',
    ]
  }
  const kept: string[] = []
  let size = 0
  for (const line of lines) {
    if (size + line.length + 1 > diffChars - DIFF_OVERHEAD) break
    kept.push(line)
    size += line.length + 1
  }
  const block = [fenced(kept, 'diff')]
  if (kept.length < lines.length) {
    block.push(
      '',
      `The diff was shortened to fit the description: ${kept.length} of ${lines.length} lines are shown.`,
    )
  }
  return block
}

function changesBlock({ changes }: Update, level: Level) {
  const rows = changes.map(change => {
    const path = change.from
      ? `${code(change.from, true)} to ${code(change.path, true)}`
      : code(change.path, true)
    return `| ${path} | ${change.status} | ${lineCount(change)} |`
  })
  return [
    '<details>',
    `<summary>Changes (${changes.length} ${changes.length === 1 ? 'file' : 'files'})</summary>`,
    '',
    '| File | Status | Lines |',
    '| --- | --- | --- |',
    ...rows,
    '',
    ...diffBlock(changes, level.diffChars),
    '',
    '</details>',
  ]
}

function table(updates: Update[]) {
  const rows = updates.map(({ result, changes }) => {
    const { repo, from, to } = result
    if (!repo || !to) return ''
    const source = `[${code(`${repo.owner}/${repo.repo}`, true)}](${repoUrl(repo)})`
    const link = compareLink(result)
    const compare = from ? `[compare view](${link})` : `[history](${link})`
    const fromCell = from ? commitLink(repo, from) : 'not recorded'
    return `| ${skillLink(result, true)} | ${source} | ${fromCell} | ${commitLink(repo, to)} | ${changes.length} | ${compare} |`
  })
  return [
    '| Skill | Source | From | To | Files | Compare |',
    '| --- | --- | --- | --- | --- | --- |',
    ...rows,
  ]
}

const STATUS = {
  changed: 'update available',
  current: 'up to date',
  pinned: 'pinned',
  skipped: 'skipped',
  failed: 'not checked',
}

function overview(results: Result[]) {
  const rows = results.map(result => {
    const source = result.repo ? code(`${result.repo.owner}/${result.repo.repo}`, true) : ''
    const reason = result.reason ? code(result.reason, true) : ''
    return `| ${code(result.name, true)} | ${source} | ${STATUS[result.status]} | ${reason} |`
  })
  return [
    '<details>',
    `<summary>All skills (${results.length})</summary>`,
    '',
    '| Skill | Source | Status | Note |',
    '| --- | --- | --- | --- |',
    ...rows,
    '',
    '</details>',
  ]
}

function compose(updates: Update[], results: Result[], options: Options, level: Level) {
  const blocks: string[][] = []
  const failed = results.filter(result => result.status === 'failed')
  const [first] = updates
  if (!first) {
    blocks.push([
      results.every(result => result.status === 'current')
        ? `All skills in ${code(options.lockFile)} are up to date.`
        : `No skill in ${code(options.lockFile)} has an update to install.`,
    ])
  } else if (updates.length === 1) {
    blocks.push([sentence(first.result, options)])
  } else {
    const { length } = updates
    blocks.push(
      [
        options.global
          ? `${length} skills in ${code(options.lockFile)} have updates:`
          : `Updates ${length} skills in ${code(options.lockFile)}:`,
      ],
      table(updates),
    )
  }
  for (const update of updates) {
    const lines = updates.length > 1 ? [sentence(update.result, options), ''] : []
    blocks.push(
      [...lines, ...factLines(update)],
      commitsBlock(update, level),
      changesBlock(update, level),
    )
  }
  if (failed.length > 0) {
    blocks.push([
      `${failed.length} ${failed.length === 1 ? 'skill' : 'skills'} could not be checked: ${failed.map(result => code(result.name)).join(', ')}. The table below shows why.`,
    ])
  }
  blocks.push(overview(results))
  if (options.upgradesLock) {
    blocks.push([
      `This pull request also converts ${code(options.lockFile)} to lock version 2, which records the commit of each skill.`,
    ])
  }
  if (!options.global) {
    blocks.push([
      '---',
      '',
      'The lock file pins the content of each skill. A passing check does not mean that the skill text was reviewed. Read the diff and scan the new version before you merge.',
    ])
  } else if (first) {
    blocks.push([
      '---',
      '',
      'The action does not change the lock file or the skills. To install the updates:',
      '',
      '1. Read each diff in this report.',
      `2. Run ${code('npx skills update -g')} on the computer that has the skills.`,
      `3. In ${code(options.lockFile)}, compare the ${code('skillFolderHash')} of each updated skill with the hash in this report. A different hash shows that the CLI installed a newer version. Read that version before you use the skill.`,
      `4. Commit and push ${code(options.lockFile)}.`,
    ])
  }
  return `${blocks.map(block => block.join('\n')).join('\n\n')}\n`
}

export function renderReport(results: Result[], options: Options, limit = BODY_LIMIT) {
  const updates = results
    .filter(result => result.status === 'changed' && result.files)
    .map(result => {
      const changes = compareFiles(result.previous, result.files ?? [])
      return { result, changes, facts: factsOf(result.previous, result.files ?? [], changes) }
    })
  const full = compose(updates, results, options, { diffChars: Infinity, commits: true })
  if (full.length <= limit) return full
  const fixed = compose(updates, results, options, { diffChars: 0, commits: true })
  if (fixed.length <= limit) {
    const diffs = updates.filter(update =>
      update.changes.some(change => change.patch.length > 0),
    ).length
    const diffChars = Math.floor((limit - fixed.length) / Math.max(1, diffs))
    const shortened = compose(updates, results, options, { diffChars, commits: true })
    return shortened.length <= limit ? shortened : fixed
  }
  const lean = compose(updates, results, options, { diffChars: 0, commits: false })
  if (lean.length <= limit) return lean
  const notice = '\n\n_Description has been truncated_\n'
  const cut = lean.slice(0, limit - notice.length)
  return cut.slice(0, cut.lastIndexOf('\n')) + notice
}

export function titleOf(updates: Result[]) {
  const [first] = updates
  if (!first || updates.length > 1) return `chore(deps): update ${updates.length} skills`
  const name = first.name.replaceAll(/\s+/g, ' ')
  const to = first.to ? short(first.to) : ''
  const full = first.from
    ? `chore(deps): update ${name} from ${short(first.from)} to ${to}`
    : `chore(deps): update ${name} to ${to}`
  if (full.length <= TITLE_LIMIT) return full
  const plain = `chore(deps): update ${name}`
  return plain.length <= TITLE_LIMIT ? plain : 'chore(deps): update 1 skill'
}

export function issueTitleOf(updates: Result[]) {
  const [first] = updates
  const title = first && `Update global skill ${first.name.replaceAll(/\s+/g, ' ')}`
  return title && updates.length === 1 && title.length <= TITLE_LIMIT
    ? title
    : `Update ${updates.length} global ${updates.length === 1 ? 'skill' : 'skills'}`
}

export function commitMessage(updates: Result[]) {
  const lines = updates.map(result => {
    const to = result.to ? short(result.to) : ''
    return result.from
      ? `Updates ${result.name} from ${short(result.from)} to ${to}.`
      : `Updates ${result.name} to ${to}.`
  })
  return `${titleOf(updates)}\n\n${lines.join('\n')}\n`
}
