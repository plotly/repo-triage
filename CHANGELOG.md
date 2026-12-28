# repo-triage changelog

For more context, read the [release notes](https://github.com/plotly/repo-triage/releases).

To see all merged commits on the main branch that will be part of the next repo-triage release, go to:

<https://github.com/plotly/repo-triage/compare/vX.Y.Z...main>

where X.Y.Z is the semver of the most recent repo-triage release.

## [Unreleased] -- YYYY-MM-DD

### Changed

- State in the `pr-no-linked-issue` message that the linked issue must be in the same repository as the pull request [[#16](https://github.com/plotly/repo-triage/pull/16)]

### Fixed

- Close a pull request in `check-pr` when **any** linked issue is closed, not ready, or assigned to another user [[#16](https://github.com/plotly/repo-triage/pull/16)]

## [0.2.0] -- 2026-12-15

### Added

- Add the `base-branches` input to `check-pr`, `stale-prs`, and `stale-issues` to cover pull requests into more branches than the default branch [[#6](https://github.com/plotly/repo-triage/pull/6)]
- Add the `pull-request-number` input to `check-pr` and the `issue-number` input to `check-issue`, and a `workflow_dispatch` trigger to their example workflows, for a manual run [[#8](https://github.com/plotly/repo-triage/pull/8)]

## [0.1.1] -- 2026-12-11

### Fixed

- Run the `needs-info` rules of `stale-issues` when the ready rules fail, then fail the run

## [0.1.0] -- 2026-12-11

### Added

- Add `check-pr` to close a pull request that does not link an open issue with the ready label, unassigned or assigned to the author
- Add `check-issue` to close a new issue that did not come from an issue template
- Add `stale-issues` to remove idle assignees and the ready label from ready issues, and to close needs-info issues whose author does not reply
- Add `stale-prs` to warn, then close, pull requests that wait on the author after a maintainer review
