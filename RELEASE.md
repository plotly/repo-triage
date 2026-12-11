# Releasing repo-triage

1. In a pull request, run `npm version X.Y.Z --no-git-tag-version`, for example `npm version 0.2.0 --no-git-tag-version`. This command updates `package.json` and `package-lock.json`.
2. In the same pull request, move the entries under `## [Unreleased]` in [`CHANGELOG.md`](CHANGELOG.md) into a new section below it, with the heading `## [X.Y.Z] -- YYYY-MM-DD`. Keep the empty `## [Unreleased] -- YYYY-MM-DD` heading for the next release.
3. After the merge, run the Release workflow on `main`. The workflow reads the version from `package.json`, verifies the source and the bundles, and creates the release and its tag. The changelog section becomes the release notes.

The Release workflow fails in these cases:

- The workflow runs on a branch other than `main`
- A tag for the version already exists
- The version is lower than the latest release
- `CHANGELOG.md` has no section for the version

After the release, a consuming repository pins the commit of the tag. To get the SHA:

```bash
gh api repos/plotly/repo-triage/commits/vX.Y.Z --jq .sha
```
