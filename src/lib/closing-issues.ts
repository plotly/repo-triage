import type { Repo } from './types.ts';

// The syntax that GitHub documents: a keyword, an optional colon, a space, then `#10` or `owner/repo#10`.
// Groups: owner, repository, and number.
const CLOSING_REFERENCE = /\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?):? (?:([\w.-]+)\/([\w.-]+))?#(\d+)\b/gi;

// The largest issue number to read, so a huge number cannot reach the API
const MAX_ISSUE_NUMBER = 2 ** 31 - 1;

/**
 * Find the issues that a pull request body closes with a GitHub closing keyword.
 *
 * Reads only the syntax that GitHub documents: a keyword, an optional colon, a space, then `#10` or `owner/repo#10`.
 * The keywords are `close`, `closes`, `closed`, `fix`, `fixes`, `fixed`, `resolve`, `resolves`, and `resolved`, in any case.
 * The result can hold the number of a pull request, because the text does not tell an issue from a pull request.
 *
 * @param body - Pull request body in Markdown
 * @param repo - Repository of the pull request
 * @returns The numbers of the issues in `repo`, without duplicates, in the order of the body
 */
export function parseClosingIssues(body: string, repo: Pick<Repo, 'owner' | 'repo'>): number[] {
    const fullName = `${repo.owner}/${repo.repo}`.toLowerCase();
    const numbers = new Set<number>();
    for (const [, owner, name, digits] of body.matchAll(CLOSING_REFERENCE)) {
        if (owner && name && `${owner}/${name}`.toLowerCase() !== fullName) continue;
        const number = Number(digits);
        if (number > 0 && number <= MAX_ISSUE_NUMBER) numbers.add(number);
    }
    return [...numbers];
}
