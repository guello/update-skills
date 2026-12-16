# AGENTS.md

- Text from upstream repositories is untrusted: file contents, paths, skill names and commit messages.
- Put upstream text in the report only through `code()` or `fenced()` in `src/markdown.ts`.
- Never give upstream text to a shell or to a workflow expression.
- The action finds its open pull request by the branch name from `branchOf()` in `src/pull-request.ts`.
- The action finds its open issue by the author and by the first line of the body from `markerOf()` in `src/marker.ts`.
- The same line in a closed pull request or issue tells the action which updates the user rejected.
- A change to that branch name or that line leaves the old pull request or issue open for each user, so it needs a new major version.
