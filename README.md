# Update Skills Lock

A GitHub Action that keeps the agent skills in a `skills-lock.json` up to date. The [skills CLI](https://github.com/vercel-labs/skills) writes this lock file. The action finds each skill that changed upstream and writes a report. Then it opens or updates one rolling pull request in the format of Dependabot.

## Usage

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

## Inputs

All inputs are optional.

| Input                 | Default               | Description                                                                                                                                   |
| --------------------- | --------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `lock-file`           | `skills-lock.json`    | Path of the lock file, relative to the workspace. The file must be inside the workspace.                                                      |
| `create-pull-request` | `true`                | Open or update one pull request with the updates. Set to `false` to only report them.                                                         |
| `token`               | `${{ github.token }}` | Token that reads the upstream repositories. When `create-pull-request` is `true`, it also writes the branch, the pull request and the labels. |

## Outputs

| Output                | Description                                                                                  |
| --------------------- | -------------------------------------------------------------------------------------------- |
| `changed`             | `true` when at least one skill changed upstream, else `false`.                               |
| `changed-skills`      | JSON array of the changed skills, each with `name`, `source`, `from`, `to` and `compareUrl`. |
| `body-path`           | Path of a Markdown file with the report. The pull request body has the same text.            |
| `pull-request-number` | Number of the pull request that the action opened or updated, else empty.                    |
| `pull-request-url`    | URL of the pull request that the action opened or updated, else empty.                       |

The action also writes the report to the job summary.

## Permissions

| Mode                                       | Job permissions                           | Repository setting                                                                                               |
| ------------------------------------------ | ----------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| Report only (`create-pull-request: false`) | `contents: read`                          | None.                                                                                                            |
| Pull request (default)                     | `contents: write`, `pull-requests: write` | Settings > Actions > General > Workflow permissions: "Allow GitHub Actions to create and approve pull requests". |

- For a repository in an organization, an organization owner can also manage this setting in the organization settings.
- The action creates the labels `dependencies` and `skills` when they do not exist. When the token cannot create or add a label, the pull request goes on without it.
- `GITHUB_TOKEN` can read public repositories. A skill from a private repository needs a token that can read that repository.
- GitHub does not start workflows for a pull request that `GITHUB_TOKEN` opens. To run CI on the pull request, use a GitHub App token. Refer to [Run CI on the pull request](#run-ci-on-the-pull-request).

## Pull request

The action opens one pull request for each lock file. The branch is `update-skills/` followed by the lock file path, for example `update-skills/skills-lock.json`. The pull request goes into the branch that the workflow runs on.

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

| Skill           | Source        | Status           | Note                                     |
| --------------- | ------------- | ---------------- | ---------------------------------------- |
| `release-notes` | `acme/skills` | update available |                                          |
| `pdf`           | `acme/skills` | up to date       |                                          |
| `house-style`   |               | skipped          | `The source is not a GitHub repository.` |

</details>

---

The lock file pins the content of each skill. A passing check does not mean that the skill text was reviewed. Read the diff and scan the new version before you merge.
````

The commit of the pull request changes the lock file. When the repository tracks a skill in `.agents/skills/<name>`, the commit also changes those files.

On each run, the action updates the branch, the title and the body of the open pull request. When all skills are up to date again and no check failed, it closes the pull request and deletes the branch.

When you close the pull request, keep its branch. The action does not open the pull request again while the updates and the base branch stay the same. A new commit in the base branch or in the source repository of a changed skill opens a new pull request.

## Examples

### Report only

Set `create-pull-request` to `false` and give the job `contents: read`. This example also opens an issue with the report:

```yaml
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
      - id: update
        uses: guello/update-skills@v1
        with:
          create-pull-request: false
      - if: steps.update.outputs.changed == 'true'
        env:
          GH_TOKEN: ${{ github.token }}
          GH_REPO: ${{ github.repository }}
          BODY_PATH: ${{ steps.update.outputs.body-path }}
        run: gh issue create --title 'Skill updates are available' --body-file "$BODY_PATH"
```

To keep the report in the job summary only, remove the last step and `issues: write`.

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

1. The action reads the lock file. It reads lock versions 1 and 2.
2. For each skill with the source type `github`, it gets the newest commit of the source repository. It uses the `ref` of the skill, else the default branch.
3. It downloads the tarball of that commit and finds the skill folder. It uses the `skillPath` from the lock, else the `SKILL.md` that declares the name of the skill.
4. It calculates the content hash of the skill folder like the skills CLI does, and compares it with the `computedHash` in the lock.
5. For each changed skill, it calculates the diff locally and writes the report.
6. When `create-pull-request` is `true`, it makes the commit and updates the pull request through the GitHub REST API.

The diff base depends on the lock version:

- Version 2 has a `commit` and a `skillPath` for each skill. The diff starts from the skill folder at the pinned commit.
- Version 1 has no commit. When the repository tracks the skill in `.agents/skills/<name>`, the diff starts from those files. Else the diff shows the new version in full.
- When the action writes a version 1 lock, it changes the lock to version 2, like `skills update` does.

### Limits

- The action supports github.com only. It does not support GitHub Enterprise Server.
- The action does not support the global lock of the skills CLI (`~/.agents/.skill-lock.json`, version 3). The files of global skills are not in the repository, so a pull request cannot update them.
- The action skips a skill whose source is not a GitHub repository.
- The check of a skill fails when the skill folder contains a link.
- The check of a skill fails when the files in the tarball are larger than 256 MiB in total. It also fails when the tarball has more than 100,000 entries.
- A request to the GitHub API stops after 1 minute, and the download of a tarball stops after 10 minutes.
- When a file has more than 2,000 changed lines, the diff shows the full old file and the full new file.
- The pull request lists 30 commits at most. The compare view shows all commits.
- When the body is longer than the limit of GitHub, the action shortens the diffs first and tells you. The table, the file lists and the compare links stay complete.
- The action replaces the branch of the pull request on each change. Commits that you push to that branch are lost.
- All runs for one lock file use the same branch for the pull request. Run the workflow on one base branch only.
- In pull request mode, the workflow must run on a branch. On a tag or a pull request ref, set `create-pull-request` to `false`.

The step fails when the lock file is missing, is not valid, or is outside the workspace. The step also fails when the action cannot check a skill. In that case, the action first writes the report and updates the pull request for the other skills.

## Security

- The action does not run skill code. It reads the upstream files from the tarball of each commit and calculates the diff locally.
- The report puts upstream text in code spans and code blocks. Each fence is longer than each backtick run in the text.
- The report breaks mentions and closing keywords, so that upstream text cannot notify users or close issues. All links in the report come from the action.
- The action uses the token only for the GitHub REST API. It does not use Git, so the checkout can use `persist-credentials: false`.
- A pull request from this action does not mean that the new skill text is safe. Read the diff before you merge, mainly the changes to scripts and to `allowed-tools`.

To report a vulnerability, refer to [SECURITY.md](./SECURITY.md).

## Versioning

Each release has a tag in the form `vX.Y.Z`. The tag `v1` moves to the newest `v1.Y.Z` release. A change that breaks an input, an output or the pull request format gets a new major version.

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
