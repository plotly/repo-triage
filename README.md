# repo-triage

GitHub Actions that enforce an issue-first contribution process. A maintainer approves an issue with a label before anyone opens a pull request for it. The actions close pull requests and issues that skip the process, and release work that nobody does.

| Action         | Trigger               | What it does                                                                                                        |
| -------------- | --------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `check-pr`     | `pull_request_target` | Closes a pull request unless it links an issue, and every linked issue is open, ready, and free or the author's own |
| `check-issue`  | `issues: opened`      | Closes a new issue that did not come from an issue template                                                         |
| `stale-issues` | `schedule`            | Removes idle assignees and the ready label from ready issues. Closes needs-info issues whose author does not reply. |
| `stale-prs`    | `schedule`            | Warns, then closes, pull requests that wait on the author after a maintainer review                                 |

`check-pr`, `check-issue`, and `stale-prs` skip bots and users with the triage role or more. `stale-issues` keeps every assignee with the triage role or more, but its other rules apply to every issue.

`check-pr` ignores linked issues in other repositories. A pull request that links only such issues counts as a pull request with no linked issue.

Each action posts a message when it closes an item, warns, or removes an assignee or the ready label.

## Setup

1. Audit the labels and workflows of the repository. If `actions/stale` uses a `stale` label, remove that workflow or give the two workflows different labels. Otherwise `stale-prs` removes the label that `actions/stale` adds. Check what an existing `needs-info` label means.
2. Create the labels: `ready-for-pr`, `needs-info`, `stale`, and `skip-issue-check`.
3. Make each issue template apply at least one label, and make sure that the label exists. A template label that does not exist does not count. Set `blank_issues_enabled: false` in `.github/ISSUE_TEMPLATE/config.yml`.
4. Add the repository variable `ISSUE_CHECK_START_DATE`, for example `2026-12-15`, under Settings > Secrets and variables > Actions > Variables.
5. Add the Actions policy that allows `pull_request_target` for `.github/workflows/check-pr-linked-issue.yml`. Without the policy, the workflow fails with `startup_failure`.
6. Copy the workflows from [`examples/workflows/`](examples/workflows/) to `.github/workflows/`. Replace `<full-commit-sha>` with the commit of a release, and keep the version comment.
7. Update `CONTRIBUTING.md` and the pull request template. A contributor must link the issue with `Closes #<number>`. If a pull request links more than one issue, each issue must pass the check.
8. In the two check workflows, change `${{ inputs.dry-run || false }}` to `true`. Review the logs of the first few runs, then change it back.
9. Run the two stale workflows by hand, and review the log of each run. Then change `dry-run: true` to `${{ inputs.dry-run || false }}` in a reviewed pull request.

If the organization allows only selected actions, add `plotly/repo-triage` to the allowed list.

## Inputs

All actions take these inputs:

| Input          | Default                                              | Description                   |
| -------------- | ---------------------------------------------------- | ----------------------------- |
| `github-token` | `${{ github.token }}`                                | Token for the GitHub API      |
| `dry-run`      | `false` for the checks, `true` for the stale actions | Log each change and make none |

`check-pr`:

| Input                 | Default            | Description                                                                                                                                   |
| --------------------- | ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `ready-label`         | `ready-for-pr`     | Label that marks an issue as approved for a pull request. If the label does not exist, the check skips every pull request and logs a warning. |
| `skip-labels`         | `skip-issue-check` | Labels that turn off the check for a pull request, separated by commas                                                                        |
| `start-date`          | empty              | Skip pull requests opened before this date. Empty means no cutoff.                                                                            |
| `base-branches`       | empty              | Base branches to cover, separated by commas or new lines. Empty means the default branch only.                                                |
| `pull-request-number` | empty              | Number of the pull request to check in a manual run. Empty means the pull request of the event. See [Manual runs](#manual-runs).              |

`check-issue`:

| Input            | Default                  | Description                                                                                                        |
| ---------------- | ------------------------ | ------------------------------------------------------------------------------------------------------------------ |
| `templates-path` | `.github/ISSUE_TEMPLATE` | Folder of the issue templates on the default branch                                                                |
| `issue-number`   | empty                    | Number of the issue to check in a manual run. Empty means the issue of the event. See [Manual runs](#manual-runs). |

`stale-issues`:

| Input                          | Default        | Description                                                                                                       |
| ------------------------------ | -------------- | ----------------------------------------------------------------------------------------------------------------- |
| `ready-label`                  | `ready-for-pr` | Label that marks an issue as approved for a pull request                                                          |
| `needs-info-label`             | `needs-info`   | Label that marks an issue that waits for information from its author                                              |
| `days-before-unassign`         | `30`           | Days without a pull request from an assignee before the removal of the assignee                                   |
| `days-before-unready`          | `180`          | Days without an assignee or a pull request before the removal of the ready label                                  |
| `days-before-needs-info-close` | `21`           | Days without a reply from the author before the close                                                             |
| `start-date`                   | empty          | Skip issues opened before this date. Empty means no cutoff.                                                       |
| `base-branches`                | empty          | Base branches of the linked pull requests, separated by commas or new lines. Empty means the default branch only. |

`stale-prs`:

| Input               | Default | Description                                                                                    |
| ------------------- | ------- | ---------------------------------------------------------------------------------------------- |
| `stale-label`       | `stale` | Label that marks a pull request after the warning                                              |
| `days-before-stale` | `14`    | Days without a response from the author before the warning                                     |
| `days-before-close` | `14`    | Days after the warning before the close                                                        |
| `start-date`        | empty   | Skip pull requests opened before this date. Empty means no cutoff.                             |
| `base-branches`     | empty   | Base branches to cover, separated by commas or new lines. Empty means the default branch only. |

## Dry run

A dry run logs each change and makes none. The stale actions default to a dry run, because the first live run acts on the whole backlog after `start-date`.

Each run logs the number of changes at the end. The stale actions also log the number of open items that they found. If `stale-issues` finds 0 issues for a label, compare the label inputs with the labels of the repository.

## Manual runs

Each example workflow has a `workflow_dispatch` trigger. To start a run, go to the Actions tab, select the workflow, and click **Run workflow**.

- `check-pr` takes the number of one pull request. A manual run ignores `start-date`, so it can close a pull request opened before that date. The other skip rules still apply. A manual run fails for a number that is not a pull request.
- `check-issue` takes the number of one issue. A manual run skips a closed issue, and fails for the number of a pull request. It does not skip the issue when the user who starts the run has the triage role or more.
- The stale workflows take no number. A manual run covers the same items as a scheduled run, and `start-date` applies.

## Reopen a pull request

`check-pr` runs again when a pull request reopens, and it checks the author, not the user who reopened it. To keep a pull request that fails the check, add the `skip-issue-check` label before you reopen it. Otherwise `check-pr` closes it again.

## Messages

The actions bundle their messages. The text of each message is in [`messages/`](messages/).

| File                            | Action         | Posted when                                                                  |
| ------------------------------- | -------------- | ---------------------------------------------------------------------------- |
| `pr-no-linked-issue.md`         | `check-pr`     | A pull request links no issue                                                |
| `pr-issue-closed.md`            | `check-pr`     | A linked issue is closed                                                     |
| `pr-issue-not-ready.md`         | `check-pr`     | No linked issue is closed, but one does not have the ready label             |
| `pr-issue-assigned-to-other.md` | `check-pr`     | Every linked issue is open and ready, but one is assigned only to others     |
| `issue-no-template.md`          | `check-issue`  | An issue opens without a label from an issue template                        |
| `issue-unassigned.md`           | `stale-issues` | An assignee opens no pull request for a ready issue in the unassign period   |
| `issue-ready-removed.md`        | `stale-issues` | A ready issue has no assignee and no new pull request for the unready period |
| `issue-needs-info-close.md`     | `stale-issues` | A needs-info issue gets no comment from its author for the needs-info period |
| `pr-stale-warning.md`           | `stale-prs`    | The author does not respond to a maintainer review for the stale period      |
| `pr-stale-close.md`             | `stale-prs`    | The author does not respond for the close period after the warning           |

Placeholders:

- `{user}`: the login of the user that the message addresses
- `{issue}`: the number of the first linked issue with the problem that the message describes
- `{days}`: the number of days in the rule that the message describes
- `{ready_label}`: the value of `ready-label`
- `{ready_label_query}`: the value of `ready-label` in quotes, encoded for a search URL
- `{repository}`: the repository as `owner/name`
- `{default_branch}`: the default branch of the repository

## Base branches

By default, the actions cover only pull requests into the default branch. To cover more branches, set `base-branches` to the full list, for example `main, dev`. If you want to cover the default branch, include it in the list. Give the same list to `check-pr`, `stale-prs`, and `stale-issues`.

GitHub links an issue only to a pull request into the default branch. For a pull request into another listed branch, `check-pr` and `stale-issues` read the closing keywords in the pull request body:

- A keyword is `close`, `closes`, `closed`, `fix`, `fixes`, `fixed`, `resolve`, `resolves`, or `resolved`, in any case
- After the keyword comes an optional colon, a space, and `#12` or `owner/repo#12`
- The issue must be in the same repository
- Each issue needs its own keyword, for example `Closes #10, closes #12`

The actions read only this syntax, which GitHub documents in [Linking a pull request to an issue](https://docs.github.com/en/issues/tracking-your-work-with-issues/using-issues/linking-a-pull-request-to-an-issue).

Each action handles the listed branches as follows:

- `check-pr` checks the issues that the body closes, with the same rules as the issues that GitHub links. It reads the first 30 references in the body, or the first 100 issues that GitHub links.
- `stale-prs` lists the open pull requests of each branch
- `stale-issues` counts a pull request as linked when its body closes the issue. It reads the open pull requests, and the closed pull requests that changed in the longer of the two ready periods. It always counts the pull requests that GitHub links, also when the list does not include the default branch.

- **NOTE:** A merge into a branch other than the default branch does not close the issue. After the merge, `stale-issues` counts the pull request as closed. The unassign period of the assignee then starts at the merge.

## Identity

With the default `github.token`, comments come from `github-actions[bot]`. To post as a GitHub App, create a token in a step before the action, and pass it to `github-token`:

```yaml
- id: app-token
  uses: actions/create-github-app-token@<full-commit-sha> # vX.Y.Z
  with:
    client-id: ${{ vars.APP_CLIENT_ID }}
    private-key: ${{ secrets.APP_PRIVATE_KEY }}
- uses: plotly/repo-triage/stale-prs@<full-commit-sha> # vX.Y.Z
  with:
    github-token: ${{ steps.app-token.outputs.token }}
```

The app needs these repository permissions: Issues read and write, Pull requests read and write, Contents read for `check-issue`, and Metadata read.

- **CAUTION:** If you use an app token, each comment, label, and close from the action triggers other workflows, for example on `issue_comment` or `pull_request: closed`. Changes from `github.token` trigger no workflows. Audit the other workflows of the repository before you switch.
- **CAUTION:** If you use one app in many repositories, all of them share one API rate limit. Give each repository a different cron minute.
- **WARNING:** A leaked private key gives write access to issues and pull requests in every repository where the app is installed. Install the app only on the repositories that use it, and give only those repositories access to the secret.

## Security

- The actions never check out or run code from a pull request. They read files only from the default branch through the API, and they run no shell commands.
- Pin each action to a full commit SHA with a version comment. This repository publishes no major version tag such as `v1`. Let Dependabot update the pin, and read [`CHANGELOG.md`](CHANGELOG.md) before you merge an update:

  ```yaml
  # .github/dependabot.yml
  version: 2
  updates:
    - package-ecosystem: github-actions
      directory: /
      schedule:
        interval: weekly
      cooldown:
        default-days: 7
  ```

- Before you merge a pin update, review the source diff between the two tags, for example `https://github.com/plotly/repo-triage/compare/v0.1.0...v0.2.0`. The minified bundles in `dist/` are hard to read. The Release workflow makes sure that each bundle matches the source of its tag.

## Scheduled workflows

- **CAUTION:** GitHub turns off scheduled workflows in a public repository after 60 days without activity in the repository. The stale actions then stop without a warning. If a repository is quiet, look at the workflow runs from time to time.

## Development

The source is TypeScript in `src/`. Each action folder holds an `action.yml` and a bundle in `dist/`.

```bash
npm ci
npm run verify
```

`npm run verify` runs the linter, the type check, the tests, and the build. Commit the changed bundles in `*/dist/` with the source. CI fails when the bundles do not match the source.

To release a new version, follow [RELEASE.md](RELEASE.md).

## Flowchart

```mermaid
flowchart TD
    A[Contributor opens an issue] --> B{check-issue:<br>label from a template?}
    B -- No --> B1[Close the issue]
    B -- Yes --> C{Maintainer triage}
    C -- Needs information --> N[needs-info label]
    N -- Author replies --> C
    N -- No reply in 21 days --> N1[stale-issues: close the issue]
    C -- Approved --> D[ready-for-pr label]
    D -- No assignee or pull request in 180 days --> D1[stale-issues: remove the label]
    D --> E[Contributor opens a pull request<br>that closes the issue]
    D -. Assignee opens no pull request in 30 days .-> D2[stale-issues: remove the assignee]
    E --> F{check-pr:<br>every linked issue open, ready,<br>and free or assigned to the author?}
    F -- No --> F1[Close the pull request]
    F -- Yes --> G[Maintainer review]
    G -- Changes requested --> H{Author responds?}
    H -- Yes --> G
    H -- No for 14 days --> H1[stale-prs: warn and add the stale label]
    H1 -- No for 14 more days --> H2[stale-prs: close the pull request]
    H1 -- Author responds --> G
    G -- Approved --> M[Merge]
```

The day counts are the defaults.
