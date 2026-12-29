import { setTimeout as sleep } from 'node:timers/promises';
import { parseClosingIssues } from '../lib/closing-issues.ts';
import type { ActionEnvironment } from '../lib/entry.ts';
import type { MessageName } from '../lib/messages.ts';
import { isBeforeStart } from '../lib/time.ts';
import { type ApiLabel, type GitHub, isNotFound, labelName, type Repo } from '../lib/types.ts';

// GitHub can link the issues of a new pull request a few seconds after the `opened` event
const RETRY_DELAY_MS = 10_000;

// Each reference in a body costs a request, so a long body cannot cause many requests
const MAX_ISSUE_REQUESTS = 30;

// GitHub answers 404 for a number without an issue, 410 for a deleted issue, and 422 for a number that it rejects
const MISSING_ISSUE_STATUSES = [404, 410, 422];

// The GitHub docs say that a pull request can link 10 issues at most.
// The query asks for 100, the most that one request returns, so the check does not depend on that limit.
// https://docs.github.com/en/issues/tracking-your-work-with-issues/using-issues/linking-a-pull-request-to-an-issue
const LINKED_ISSUES_QUERY = `
    query($owner: String!, $repo: String!, $number: Int!) {
        repository(owner: $owner, name: $repo) {
            pullRequest(number: $number) {
                closingIssuesReferences(first: 100) {
                    nodes {
                        number
                        state
                        repository { nameWithOwner }
                        labels(first: 50) { nodes { name } }
                        assignees(first: 20) { nodes { login } }
                    }
                }
            }
        }
    }
`;

interface LinkedIssuesResult {
    repository: {
        pullRequest: {
            closingIssuesReferences: {
                nodes: {
                    number: number;
                    state: string;
                    repository: { nameWithOwner: string };
                    labels: { nodes: { name: string }[] };
                    assignees: { nodes: { login: string }[] };
                }[];
            };
        };
    };
}

/** Issue that a pull request closes */
interface LinkedIssue {
    number: number;
    isOpen: boolean;
    labels: string[];
    assignees: string[];
}

/** Fields of the `pull_request` event payload that the check reads */
interface PullRequestPayload {
    number: number;
    state: string;
    created_at: string;
    user: { login: string; type: string };
    labels: { name: string }[];
    base: { ref: string };
    body?: string | null;
}

/** Fields of a REST issue that the check reads */
interface RestIssue {
    number: number;
    state: string;
    repository_url: string;
    pull_request?: unknown;
    labels: ApiLabel[];
    assignees?: { login: string }[] | null;
}

async function labelExists(github: GitHub, repo: Repo, name: string): Promise<boolean> {
    try {
        await github.rest.issues.getLabel({ owner: repo.owner, repo: repo.repo, name });
        return true;
    } catch (error) {
        if (isNotFound(error)) return false;
        throw error;
    }
}

async function getLinkedIssues(github: GitHub, repo: Repo, number: number): Promise<LinkedIssue[]> {
    const result = await github.graphql<LinkedIssuesResult>(LINKED_ISSUES_QUERY, {
        owner: repo.owner,
        repo: repo.repo,
        number
    });
    return result.repository.pullRequest.closingIssuesReferences.nodes
        .filter((issue) => issue.repository.nameWithOwner.toLowerCase() === `${repo.owner}/${repo.repo}`.toLowerCase())
        .map((issue) => ({
            number: issue.number,
            isOpen: issue.state === 'OPEN',
            labels: issue.labels.nodes.map((label) => label.name),
            assignees: issue.assignees.nodes.map((assignee) => assignee.login)
        }));
}

/**
 * Get the issues that a pull request body closes with a closing keyword.
 *
 * Makes one REST request for each referenced number, and reads only the first 30 numbers.
 * Ignores a number that is a pull request, an issue that does not exist, and an issue that moved to another repository.
 *
 * @param github - Octokit client
 * @param repo - Repository of the pull request
 * @param body - Pull request body
 * @returns The linked issues
 */
async function getIssuesFromBody(github: GitHub, repo: Repo, body: string): Promise<LinkedIssue[]> {
    const issues: LinkedIssue[] = [];
    const repoUrl = `/repos/${repo.owner}/${repo.repo}`.toLowerCase();
    for (const number of parseClosingIssues(body, repo).slice(0, MAX_ISSUE_REQUESTS)) {
        let issue: RestIssue;
        try {
            issue = (await github.rest.issues.get({ owner: repo.owner, repo: repo.repo, issue_number: number }))
                .data as RestIssue;
        } catch (error) {
            if (MISSING_ISSUE_STATUSES.includes((error as { status?: number } | null)?.status ?? 0)) continue;
            throw error;
        }
        // The API follows the redirect of an issue that moved to another repository
        if (issue.pull_request || !issue.repository_url.toLowerCase().endsWith(repoUrl)) continue;
        issues.push({
            number: issue.number,
            isOpen: issue.state === 'open',
            labels: issue.labels.map(labelName),
            assignees: (issue.assignees ?? []).map((assignee) => assignee.login)
        });
    }
    return issues;
}

async function getPullRequest(github: GitHub, repo: Repo, number: number): Promise<PullRequestPayload> {
    try {
        return (await github.rest.pulls.get({ owner: repo.owner, repo: repo.repo, pull_number: number }))
            .data as PullRequestPayload;
    } catch (error) {
        // The API answers 404 for the number of an issue too
        if (isNotFound(error)) throw new Error(`#${number} is not a pull request in ${repo.owner}/${repo.repo}`);
        throw error;
    }
}

export interface CheckPrOptions extends ActionEnvironment {
    readyLabel: string;
    skipLabels: string[];
    /** Base branches to check. The default is the default branch only. */
    baseBranches?: string[];
    /** Number of the pull request to check in place of the pull request of the event, for a manual run */
    pullRequestNumber?: number | null;
    retryDelayMs?: number;
}

/**
 * Close a pull request that links no issue, or links an issue that is not approved and open to its author.
 *
 * A pull request passes when it links an issue in this repository, and every such issue is open, has the ready label, and either has no assignee or has the author as an assignee.
 * Reads the first 100 issues that GitHub links or the first 30 references in the body, and ignores the issues in other repositories.
 * On a failure, posts the message for the first failed check, with the first issue that fails it, and closes the pull request.
 * Skips a pull request that is not open, targets a branch not in `baseBranches`, opened before the start date, from a bot, with a skip label, or from a user with triage access or more.
 * Also skips the pull request and logs a warning when the ready label does not exist in the repository.
 *
 * For a pull request into the default branch, the linked issues are the issues that GitHub links.
 * If a new pull request links no issue, waits 10 seconds and asks GitHub again.
 * For a pull request into another branch, the linked issues are the issues that the body closes with a closing keyword, such as `Closes #12`.
 *
 * When `pullRequestNumber` is set, gets that pull request from the API in place of the pull request of the event, and ignores the start date.
 * A manual run does not wait for GitHub to link the issues of a new pull request.
 *
 * @param options - Environment of the action, the ready label, the skip labels, the base branches, and the pull request number
 * @throws When the event has no pull request and `pullRequestNumber` is not set, or when `pullRequestNumber` is not a pull request in the repository
 */
export async function checkPr({
    github,
    context,
    repo,
    logger,
    act,
    messages,
    isMaintainer,
    startTime,
    readyLabel,
    skipLabels,
    baseBranches = [repo.defaultBranch],
    pullRequestNumber = null,
    retryDelayMs = RETRY_DELAY_MS
}: CheckPrOptions): Promise<void> {
    const pr = pullRequestNumber
        ? await getPullRequest(github, repo, pullRequestNumber)
        : (context.payload.pull_request as PullRequestPayload | undefined);
    if (!pr) throw new Error('Run check-pr on a pull_request_target event, or set pull-request-number');
    const author = pr.user.login;

    if (pr.state !== 'open') {
        logger.info('Skip: pull request is not open');
        return;
    }
    if (!baseBranches.includes(pr.base.ref)) {
        logger.info(`Skip: base branch ${pr.base.ref} is not in base-branches`);
        return;
    }
    if (pullRequestNumber) {
        // A maintainer who names a pull request wants it checked, also when it is older than start-date
        logger.info('Manual run, so the check ignores start-date');
    } else if (startTime === null) {
        logger.info('No start-date, so the check covers every pull request');
    } else if (isBeforeStart(pr.created_at, startTime)) {
        logger.info('Skip: pull request opened before start-date');
        return;
    }
    if (pr.user.type === 'Bot') {
        logger.info(`Skip: ${author} is a bot`);
        return;
    }
    const skipLabel = pr.labels.find((label) => skipLabels.includes(label.name));
    if (skipLabel) {
        logger.info(`Skip: pull request has the ${skipLabel.name} label`);
        return;
    }
    if (await isMaintainer(author)) {
        logger.info(`Skip: ${author} has triage access`);
        return;
    }
    // Without the label no issue can pass, so a missing or misspelled label would close every pull request
    if (!(await labelExists(github, repo, readyLabel))) {
        logger.warning(`Skip: the ${readyLabel} label does not exist in the repository`);
        return;
    }

    let issues: LinkedIssue[];
    if (pr.base.ref === repo.defaultBranch) {
        issues = await getLinkedIssues(github, repo, pr.number);
        if (issues.length === 0 && context.payload.action === 'opened') {
            await sleep(retryDelayMs);
            issues = await getLinkedIssues(github, repo, pr.number);
        }
    } else {
        // GitHub links issues only to pull requests into the default branch
        logger.info(`Read the linked issues from the body, because ${pr.base.ref} is not the default branch`);
        issues = await getIssuesFromBody(github, repo, pr.body ?? '');
    }

    // The pull request can hold work for every linked issue, so one approved issue does not approve the others.
    // A closed issue keeps its labels, so its ready label does not approve new work.
    const closedIssue = issues.find((issue) => !issue.isOpen);
    const notReadyIssue = issues.find((issue) => !issue.labels.includes(readyLabel));
    const takenIssue = issues.find((issue) => issue.assignees.length > 0 && !issue.assignees.includes(author));

    let failure: [MessageName, number?];
    if (issues.length === 0) failure = ['pr-no-linked-issue'];
    else if (closedIssue) failure = ['pr-issue-closed', closedIssue.number];
    else if (notReadyIssue) failure = ['pr-issue-not-ready', notReadyIssue.number];
    else if (takenIssue) failure = ['pr-issue-assigned-to-other', takenIssue.number];
    else {
        const numbers = issues.map((issue) => `#${issue.number}`).join(', ');
        logger.info(`Pass: every linked issue (${numbers}) is ready and open to ${author}`);
        return;
    }

    const [name, issue] = failure;
    const body = messages(name, {
        user: author,
        ready_label: readyLabel,
        // The quotes keep a label with a space or a colon as one search term
        ready_label_query: encodeURIComponent(`"${readyLabel}"`),
        issue: issue ?? ''
    });
    await act(pr.number, `post the ${name} message and close the pull request`, async () => {
        const { owner, repo: repoName } = repo;
        await github.rest.issues.createComment({ owner, repo: repoName, issue_number: pr.number, body });
        await github.rest.pulls.update({ owner, repo: repoName, pull_number: pr.number, state: 'closed' });
    });
}
