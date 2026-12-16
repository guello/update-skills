# Update Skills Lock

A GitHub Action that finds updates for the agent skills in a lock file of the [skills CLI](https://github.com/vercel-labs/skills). For each skill that changed upstream, it reports the commits and the diff.

The result depends on the lock file:

| Lock file                        | Lock version | Result                                                                  |
| -------------------------------- | ------------ | ----------------------------------------------------------------------- |
| Project lock, `skills-lock.json` | 1 or 2       | One rolling pull request in the format of Dependabot.                   |
| Global lock, `.skill-lock.json`  | 3            | One rolling issue. The action does not change the lock file or a skill. |

## Usage

### Project lock

This workflow checks `skills-lock.json` each Monday and opens a pull request when a skill changed:

```yaml
name: Update skills

on:
  schedule:
    - cron: '0 6 * * 1'
  workflow_dispatch:

permissions: {}

jobs:
  update-skills:
    runs-on: ubuntu-latest
    permissions:
      contents: write
      pull-requests: write
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
        with:
          persist-credentials: false
      - uses: guello/update-skills@v1
```

In the repository settings, enable "Allow GitHub Actions to create and approve pull requests". Refer to [Permissions](#permissions).

### Global lock

Use this workflow in the repository that tracks the global lock of your computer, for example a dotfiles repository. The skills CLI writes that lock to `~/.agents/.skill-lock.json`. The workflow opens an issue when a skill changed:

```yaml
name: Update skills

on:
  schedule:
    - cron: '0 6 * * 1'
  workflow_dispatch:

permissions: {}

concurrency:
  group: update-skills

jobs:
  update-skills:
    runs-on: ubuntu-latest
    permissions:
      contents: read
      issues: write
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
        with:
          persist-credentials: false
      - uses: guello/update-skills@v1
        with:
          lock-file: .agents/.skill-lock.json
```

The action reads the lock file from the repository, not from your computer. Commit and push the lock file before the first run and after each update.

## Inputs

All inputs are optional.

| Input         | Default               | Description                                                                                                              |
| ------------- | --------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `lock-file`   | `skills-lock.json`    | Path of the lock file, relative to the workspace. The file must be inside the workspace.                                 |
| `report-only` | `false`               | Set to `true` to only report the updates and write nothing to the repository.                                            |
| `token`       | `${{ github.token }}` | Token that reads the upstream repositories. When `report-only` is `false`, it also writes the pull request or the issue. |

## Outputs

| Output                | Description                                                                                  |
| --------------------- | -------------------------------------------------------------------------------------------- |
| `changed`             | `true` when at least one skill changed upstream, else `false`.                               |
| `changed-skills`      | JSON array of the changed skills, each with `name`, `source`, `from`, `to` and `compareUrl`. |
| `body-path`           | Path of a Markdown file with the report. The pull request or the issue has the same text.    |
| `pull-request-number` | Number of the pull request that the action opened or updated, else empty.                    |
| `pull-request-url`    | URL of the pull request that the action opened or updated, else empty.                       |
| `issue-number`        | Number of the issue that the action opened or updated, else empty.                           |
| `issue-url`           | URL of the issue that the action opened or updated, else empty.                              |

The action also writes the report to the job summary.

## Permissions

| Mode                              | Job permissions                           | Repository setting                                                                                               |
| --------------------------------- | ----------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| Report only (`report-only: true`) | `contents: read`                          | None.                                                                                                            |
| Issue (global lock)               | `contents: read`, `issues: write`         | Settings > General > Features: "Issues".                                                                         |
| Pull request (project lock)       | `contents: write`, `pull-requests: write` | Settings > Actions > General > Workflow permissions: "Allow GitHub Actions to create and approve pull requests". |

- For a repository in an organization, an organization owner can also manage this setting in the organization settings.
- The action creates the labels `dependencies` and `skills` when they do not exist. When the token cannot create or add a label, the action continues without it.
- `GITHUB_TOKEN` can read public repositories. A skill from a private repository needs a token that can read that repository.
- GitHub does not start workflows for a pull request that `GITHUB_TOKEN` opens. To run CI on the pull request, use a GitHub App token. Refer to [Run CI on the pull request](#run-ci-on-the-pull-request).

## Pull request

The action opens one pull request for each lock file. The branch name is `update-skills/` and the lock file path, for example `update-skills/skills-lock.json`. The pull request goes into the branch that the workflow runs on.

When one skill changed, the title is `chore(deps): update <skill> from <sha> to <sha>`. When more skills changed, the title is `chore(deps): update <n> skills` and the body starts with a table of the updates. For each skill, the body shows:

- Plain facts: scripts or executable files that changed, files that were added, and changes to the `SKILL.md` frontmatter.
- The commits that touched the skill folder, with a link to the compare view.
- A table of the changed files, and the diff.

This is the body for one skill:

````markdown
Updates [`release-notes`](https://github.com/acme/skills/tree/9b8c7d6e5f4a3b2c1d0e9f8a7b6c5d4e3f2a1b07/skills/release-notes) from [`4f2a9c1`](https://github.com/acme/skills/commit/4f2a9c1d8e7b6a5f4e3d2c1b0a9f8e7d6c5b4a39) to [`9b8c7d6`](https://github.com/acme/skills/commit/9b8c7d6e5f4a3b2c1d0e9f8a7b6c5d4e3f2a1b07) in `skills-lock.json`.

- Scripts or executable files: `scripts/collect.sh` (added).
- Files added: `scripts/collect.sh`.
- `SKILL.md` frontmatter: `allowed-tools` (added), `description` (modified).
- The previous content matches the hash in the lock.

<details>
<summary>Commits</summary>

- [`9b8c7d6`](https://github.com/acme/skills/commit/9b8c7d6e5f4a3b2c1d0e9f8a7b6c5d4e3f2a1b07) `Link each release note to its pull request` (2026-12-03)
- [`1c2d3e4`](https://github.com/acme/skills/commit/1c2d3e4f5a6b7c8d9e0f1a2b3c4d5e6f7a8b9c0d) `Add a script that lists merged pull requests` (2026-12-02)
- See full diff in [compare view](https://github.com/acme/skills/compare/4f2a9c1d8e7b6a5f4e3d2c1b0a9f8e7d6c5b4a39...9b8c7d6e5f4a3b2c1d0e9f8a7b6c5d4e3f2a1b07)
- [History of the skill folder](https://github.com/acme/skills/commits/9b8c7d6e5f4a3b2c1d0e9f8a7b6c5d4e3f2a1b07/skills/release-notes)

</details>

<details>
<summary>Changes (2 files)</summary>

| File                 | Status   | Lines |
| -------------------- | -------- | ----- |
| `SKILL.md`           | modified | +4 -2 |
| `scripts/collect.sh` | added    | +3 -0 |

```diff
--- a/SKILL.md
+++ b/SKILL.md
@@ -1,10 +1,12 @@
 ---
 name: release-notes
-description: Write release notes from merged pull requests.
+description: Write release notes from merged pull requests and the changelog.
+allowed-tools: Bash(git log:*)
 ---

 # Release notes

-Read the merged pull requests since the last tag.
+Run scripts/collect.sh to list the merged pull requests since the last tag.
 Group them by type.
 Write one line per change.
+Link each line to its pull request.
--- /dev/null
+++ b/scripts/collect.sh
@@ -0,0 +1,3 @@
+#!/bin/sh
+set -eu
+git log --merges --format=%s "$(git describe --tags --abbrev=0)..HEAD"
```

</details>

<details>
<summary>All skills (3)</summary>

| Skill           | Source        | Status           | Note                                            |
| --------------- | ------------- | ---------------- | ----------------------------------------------- |
| `release-notes` | `acme/skills` | update available |                                                 |
| `pdf`           | `acme/skills` | up to date       |                                                 |
| `house-style`   |               | skipped          | `The source is not a repository on github.com.` |

</details>

---

The lock file pins the content of each skill. A passing check does not mean that the skill text was reviewed. Read the diff and scan the new version before you merge.
````

The commit of the pull request changes the lock file. When the repository tracks a skill in `.agents/skills/<name>`, the commit also changes those files.

On each run, the action updates the branch, the title and the body of the open pull request. When all skills are up to date again and no check failed, it closes the pull request and deletes the branch.

When you close the pull request without a merge, the action does not open it again for the same updates. A new update opens a new pull request. The action finds the closed updates in a hidden comment in the first line of the body, so do not remove that line.

## Issue

The action opens one issue for each global lock file. The issue has the same report as a pull request, and the steps to install the updates: run `npx skills update -g`, compare the hashes, then commit and push the lock file. The CLI installs the newest version, which can be newer than the version in the issue. The hashes show this difference.

- On each run, the action updates the title and the body of the open issue.
- When no skill has an update and no check failed, the action closes the issue.
- When you close the issue, the action does not open it again for the same updates. A new update opens a new issue.
- The action finds its issue by the account of the token and by a hidden comment in the first line of the body. It does not change an issue from another account. When you change to a token of another account, close the old issue.
- Do not edit the body of the issue, because the next run replaces it.
- Keep the `concurrency` group in the workflow. Without it, two runs at the same time can open two issues. The next run then closes the newer issue as a duplicate.

When the `ref` of a skill is a full commit SHA, the skill is pinned. The report shows when the default branch has a different version, but a pinned skill does not open an issue or keep it open. This is also true for a project lock and its pull request.

## Examples

### Report only

Set `report-only` to `true` and give the job `contents: read`. The report goes to the job summary and to the file in the `body-path` output:

```yaml
- uses: guello/update-skills@v1
  with:
    report-only: true
```

### Another lock file path

```yaml
- uses: guello/update-skills@v1
  with:
    lock-file: .agents/skills-lock.json
```

### Run CI on the pull request

Give the action a GitHub App token. The app needs read and write access to contents and pull requests. To add the labels, it also needs read and write access to issues.

```yaml
jobs:
  update-skills:
    runs-on: ubuntu-latest
    permissions:
      contents: read
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
        with:
          persist-credentials: false
      - id: app-token
        uses: actions/create-github-app-token@f418cff399f7aef4c2f0ad47e25ca7a6abbdd6fc # v3.4.0
        with:
          client-id: ${{ vars.APP_CLIENT_ID }}
          private-key: ${{ secrets.APP_PRIVATE_KEY }}
      - uses: guello/update-skills@v1
        with:
          token: ${{ steps.app-token.outputs.token }}
```

### Pin to a commit

To get no change until you update the workflow, replace `v1` with the full commit SHA of a release. Add the version as a comment, so that Dependabot can update the pin:

```yaml
- uses: guello/update-skills@<full commit SHA> # v1.0.0
```

## How it works

1. The action reads the lock file. It reads lock versions 1, 2 and 3.
2. For each skill with the source type `github`, it gets the newest commit of the source repository. It uses the `ref` of the skill, else the default branch.
3. It downloads the tarball of that commit and finds the skill folder. It uses the `skillPath` from the lock, else the `SKILL.md` that declares the name of the skill.
4. It calculates the content hash of the skill folder like the skills CLI does, and compares it with the hash in the lock. For a global lock, this hash is the Git hash of the folder, so the action downloads only the skills that changed.
5. For each changed skill, it calculates the diff locally and writes the report.
6. When `report-only` is `false`, it updates the pull request or the issue through the GitHub API.

The diff base depends on the lock version:

- Version 2 has a `commit` and a `skillPath` for each skill. The diff starts from the skill folder at the pinned commit.
- Version 1 has no commit. When the repository tracks the skill in `.agents/skills/<name>`, the diff starts from those files. Else the diff shows the new version in full.
- Version 3 has a `commit` for each skill that a recent skills CLI installed. Without a commit, the action uses the same rule as for version 1.
- When the action writes a version 1 lock, it changes the lock to version 2, like `skills update` does.

### Limits

- The action supports github.com only. It does not support GitHub Enterprise Server.
- The action skips a skill whose source is not a repository on github.com.
- The action skips a global skill without a `skillPath`, because the skills CLI cannot update it. Add the skill again to record the path.
- For a global skill in the root folder of its repository, each new commit is an update, like in the skills CLI.
- In a project lock, the check of a skill fails when the skill folder contains a link. For a global lock, the report lists the link and its target, but not the content of the target.
- The check of a skill fails when the files in the tarball are larger than 256 MiB in total. It also fails when the tarball has more than 100,000 entries.
- A request to the GitHub API stops after 1 minute, and the download of a tarball stops after 10 minutes. The action tries a failed read or an interrupted download 2 more times.
- When a file has more than 2,000 changed lines, the diff shows the full old file and the full new file.
- The report lists 30 commits at most. The compare view shows all commits.
- When the body is longer than the limit of GitHub, the action shortens the diffs first and tells you. The table, the file lists and the compare links stay complete.
- The action replaces the branch of the pull request on each change. Commits that you push to that branch are lost.
- All runs for one lock file use the same branch for the pull request. Run the workflow on one base branch only.
- In pull request mode, the workflow must run on a branch. On a tag or a pull request ref, set `report-only` to `true`.

The step fails when the lock file is missing, is not valid, or is outside the workspace. The step also fails when the action cannot check a skill. In that case, the action first writes the report and updates the pull request or the issue for the other skills.

## Security

- The action does not run skill code. It reads the upstream files from the tarball of each commit and calculates the diff locally.
- The report puts upstream text in code spans and code blocks. Each fence is longer than each backtick run in the text.
- The report breaks mentions and closing keywords, so that upstream text cannot notify users or close issues. It shows invisible characters as their code, for example `<U+200B>`. All links in the report come from the action.
- The action uses the token only for the GitHub API. It does not use Git, so the checkout can use `persist-credentials: false`.
- A pull request or an issue from this action does not mean that the new skill text is safe. Read the diff before you install the update, mainly the changes to scripts and to `allowed-tools`.

To report a vulnerability, refer to [SECURITY.md](./SECURITY.md).

## Versioning

Each release has a tag in the form `vX.Y.Z`. The tag `v1` moves to the newest `v1.Y.Z` release. A change that breaks an input, an output, the pull request format or the issue format gets a new major version.

Use `@v1` to get the fixes and the new features of version 1. Use a full commit SHA to get no change until you update it.

## Development

Use the Node.js version in `.node-version` and the pnpm version in the `packageManager` field of `package.json`.

```sh
pnpm install
pnpm run ci
```

| Command                   | Result                                                                |
| ------------------------- | --------------------------------------------------------------------- |
| `pnpm run check`          | Runs oxfmt, Knip, oxlint and the type checks.                         |
| `pnpm test`               | Runs the Vitest tests in `__tests__/`. They use fakes and no network. |
| `pnpm run build`          | Bundles `src/index.ts` to `dist/index.mjs`.                           |
| `pnpm run ci`             | Runs `check`, then `test`, then `build`.                              |
| `pnpm run fix`            | Runs the oxlint fixes, then oxfmt.                                    |
| `pnpm run lint:workflows` | Runs actionlint, zizmor and ShellCheck.                               |

GitHub runs `dist/index.mjs`, so commit the build output with each source change. CI fails when `dist/` does not match the sources.

To release, publish a GitHub release with a new `vX.Y.Z` tag from `main`. The release workflow then moves the major tag to the release.

## License

[MIT](./LICENSE)
