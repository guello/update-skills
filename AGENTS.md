# AGENTS.md

- Text from upstream repositories is untrusted: file contents, paths, skill names and commit messages.
- Put upstream text in the report only through `code()` or `fenced()` in `src/markdown.ts`.
- Never give upstream text to a shell or to a workflow expression.
- The action finds its open pull request by the branch name from `branchOf()` in `src/pull-request.ts`.
- A change to that branch name leaves the old pull request open for each user, so it needs a new major version.
