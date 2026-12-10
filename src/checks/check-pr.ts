import { setTimeout as sleep } from 'node:timers/promises';
import type { ActionEnvironment } from '../lib/entry.ts';
import type { MessageName } from '../lib/messages.ts';
import { isBeforeStart } from '../lib/time.ts';
import { type GitHub, isNotFound, type Repo } from '../lib/types.ts';

// GitHub can link the issues of a new pull request a few seconds after the `opened` event
const RETRY_DELAY_MS = 10_000;

const LINKED_ISSUES_QUERY = `
    query($owner: String!, $repo: String!, $number: Int!) {
        repository(owner: $owner, name: $repo) {
            pullRequest(number: $number) {
                closingIssuesReferences(first: 10) {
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

export interface CheckPrOptions extends ActionEnvironment {
    readyLabel: string;
    skipLabels: string[];
    retryDelayMs?: number;
}

/**
 * Close a pull request that does not link an approved issue open to its author.
 *
 * A pull request passes when one linked issue in this repository is open, has the ready label, and either has no assignee or has the author as an assignee.
 * On a failure, posts the message for the first failed check and closes the pull request.
 * Skips a pull request that is not open, targets a branch other than the default branch, opened before the start date, from a bot, with a skip label, or from a user with triage access or more.
 * Also skips the pull request and logs a warning when the ready label does not exist in the repository.
 * If a new pull request links no issue, waits 10 seconds and asks GitHub again.
 *
 * @param options - Environment of the action, the ready label, and the skip labels
 * @throws When the event has no pull request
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
    retryDelayMs = RETRY_DELAY_MS
}: CheckPrOptions): Promise<void> {
    const pr = context.payload.pull_request as PullRequestPayload | undefined;
    if (!pr) throw new Error('Run check-pr on a pull_request_target event');
    const author = pr.user.login;

    if (pr.state !== 'open') {
        logger.info('Skip: pull request is not open');
        return;
    }
    if (pr.base.ref !== repo.defaultBranch) {
        logger.info(`Skip: base branch ${pr.base.ref} is not the default branch`);
        return;
    }
    if (startTime === null) {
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

    let issues = await getLinkedIssues(github, repo, pr.number);
    if (issues.length === 0 && context.payload.action === 'opened') {
        await sleep(retryDelayMs);
        issues = await getLinkedIssues(github, repo, pr.number);
    }

    // A closed issue keeps its labels, so its ready label does not approve new work
    const openIssues = issues.filter((issue) => issue.isOpen);
    const readyIssues = openIssues.filter((issue) => issue.labels.includes(readyLabel));
    const authorIssue = readyIssues.find((issue) => issue.assignees.length === 0 || issue.assignees.includes(author));

    let failure: [MessageName, number?];
    if (issues.length === 0) failure = ['pr-no-linked-issue'];
    else if (openIssues.length === 0) failure = ['pr-issue-closed', issues[0]?.number];
    else if (readyIssues.length === 0) failure = ['pr-issue-not-ready', openIssues[0]?.number];
    else if (!authorIssue) failure = ['pr-issue-assigned-to-other', readyIssues[0]?.number];
    else {
        logger.info(`Pass: issue #${authorIssue.number} is ready and open to ${author}`);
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
