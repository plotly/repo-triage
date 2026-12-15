import { parseClosingIssues } from '../lib/closing-issues.ts';
import type { ActionEnvironment } from '../lib/entry.ts';
import { DAY_MS, isBeforeStart, latest } from '../lib/time.ts';

const ISSUE_ACTIVITY_QUERY = `
    query($owner: String!, $repo: String!, $number: Int!) {
        repository(owner: $owner, name: $repo) {
            issue(number: $number) {
                timelineItems(itemTypes: [ASSIGNED_EVENT, UNASSIGNED_EVENT, LABELED_EVENT], last: 100) {
                    nodes {
                        __typename
                        ... on AssignedEvent { createdAt assignee { ... on User { login } } }
                        ... on UnassignedEvent { createdAt }
                        ... on LabeledEvent { createdAt label { name } }
                    }
                }
                closedByPullRequestsReferences(first: 50, includeClosedPrs: true) {
                    nodes { number createdAt closedAt state author { login } }
                }
            }
        }
    }
`;

const NEEDS_INFO_QUERY = `
    query($owner: String!, $repo: String!, $number: Int!) {
        repository(owner: $owner, name: $repo) {
            issue(number: $number) {
                timelineItems(itemTypes: [LABELED_EVENT, ISSUE_COMMENT], last: 100) {
                    nodes {
                        __typename
                        ... on LabeledEvent { createdAt label { name } }
                        ... on IssueComment { createdAt author { login } }
                    }
                }
            }
        }
    }
`;

interface LinkedPr {
    number: number;
    createdAt: string;
    closedAt: string | null;
    state: string;
    author: { login: string } | null;
}

type TimelineEvent =
    | { __typename: 'AssignedEvent'; createdAt: string; assignee: { login?: string } | null }
    | { __typename: 'UnassignedEvent'; createdAt: string }
    | { __typename: 'LabeledEvent'; createdAt: string; label: { name: string } | null }
    | { __typename: 'IssueComment'; createdAt: string; author: { login: string } | null };

interface IssueActivityResult {
    repository: {
        issue: {
            timelineItems: { nodes: TimelineEvent[] };
            closedByPullRequestsReferences: { nodes: LinkedPr[] };
        };
    };
}

interface NeedsInfoResult {
    repository: { issue: { timelineItems: { nodes: TimelineEvent[] } } };
}

/** Fields of a REST issue that the check reads */
interface ListedIssue {
    number: number;
    created_at: string;
    pull_request?: unknown;
    user: { login: string } | null;
    assignees?: { login: string }[] | null;
}

// A closed pull request counts from the close, so a long review does not use up the wait
const prTime = (pr: LinkedPr) => Date.parse(pr.closedAt ?? pr.createdAt);

const eventTimes = (events: TimelineEvent[], test: (event: TimelineEvent) => boolean) =>
    events.filter(test).map((event) => Date.parse(event.createdAt));

export interface StaleIssuesOptions extends ActionEnvironment {
    readyLabel: string;
    needsInfoLabel: string;
    /** Days without a pull request from an assignee before the removal of the assignee */
    daysBeforeUnassign: number;
    /** Days without an assignee or a pull request before the removal of the ready label */
    daysBeforeUnready: number;
    /** Days without a reply from the author before the close of a needs-info issue */
    daysBeforeNeedsInfoClose: number;
    /** Base branches of the linked pull requests. The default is the default branch only. */
    baseBranches?: string[];
    /** Current time in milliseconds since the epoch */
    now?: number;
}

async function listOpenIssues(env: StaleIssuesOptions, label: string): Promise<ListedIssue[]> {
    const { github, repo, logger, startTime } = env;
    const items: ListedIssue[] = await github.paginate(github.rest.issues.listForRepo, {
        owner: repo.owner,
        repo: repo.repo,
        state: 'open',
        labels: label,
        per_page: 100
    });
    // The issues API also lists pull requests
    const issues = items.filter((issue) => !issue.pull_request);
    logger.info(`Found ${issues.length} open ${label} issues`);
    const current = issues.filter((issue) => !isBeforeStart(issue.created_at, startTime));
    if (current.length < issues.length) {
        logger.info(`Skip ${issues.length - current.length} ${label} issues opened before start-date`);
    }
    return current;
}

/**
 * Find the pull requests into the other base branches that close an issue with a closing keyword in the body.
 *
 * Lists every open pull request into each base branch other than the default branch.
 * Also lists the closed pull requests that changed in the longer of the two ready periods, because an older close cannot change a result.
 *
 * @param env - Environment of the action, the day counts, and the base branches
 * @param now - Current time in milliseconds since the epoch
 * @returns The pull requests, by the number of the issue that each one closes
 */
async function listBodyLinkedPrs(env: StaleIssuesOptions, now: number): Promise<Map<number, LinkedPr[]>> {
    const { github, repo, logger, daysBeforeUnassign, daysBeforeUnready } = env;
    const linked = new Map<number, LinkedPr[]>();
    const cutoff = now - Math.max(daysBeforeUnassign, daysBeforeUnready) * DAY_MS;
    const branches = (env.baseBranches ?? []).filter((branch) => branch !== repo.defaultBranch);
    for (const base of branches) {
        const params = { owner: repo.owner, repo: repo.repo, base, per_page: 100 } as const;
        const open = await github.paginate(github.rest.pulls.list, { ...params, state: 'open' });
        const closed = await github.paginate(
            github.rest.pulls.list,
            { ...params, state: 'closed', sort: 'updated', direction: 'desc' },
            (response, done) => {
                const recent = response.data.filter((pr) => Date.parse(pr.updated_at) >= cutoff);
                if (recent.length < response.data.length) done();
                return recent;
            }
        );
        logger.info(`Found ${open.length} open and ${closed.length} recently closed pull requests into ${base}`);
        for (const pr of [...open, ...closed]) {
            const linkedPr: LinkedPr = {
                number: pr.number,
                createdAt: pr.created_at,
                closedAt: pr.closed_at,
                state: pr.state === 'open' ? 'OPEN' : pr.merged_at ? 'MERGED' : 'CLOSED',
                author: pr.user ? { login: pr.user.login } : null
            };
            for (const number of parseClosingIssues(pr.body ?? '', repo)) {
                linked.set(number, [...(linked.get(number) ?? []), linkedPr]);
            }
        }
    }
    return linked;
}

async function releaseReadyIssues(env: StaleIssuesOptions, now: number): Promise<void> {
    const { github, repo, act, messages, isMaintainer, readyLabel, daysBeforeUnassign, daysBeforeUnready } = env;
    const issues = await listOpenIssues(env, readyLabel);
    const bodyLinked = issues.length > 0 ? await listBodyLinkedPrs(env, now) : new Map<number, LinkedPr[]>();
    for (const issue of issues) {
        const { repository } = await github.graphql<IssueActivityResult>(ISSUE_ACTIVITY_QUERY, {
            owner: repo.owner,
            repo: repo.repo,
            number: issue.number
        });
        const events = repository.issue.timelineItems.nodes;
        const githubPrs = repository.issue.closedByPullRequestsReferences.nodes;
        const prs = [
            ...githubPrs,
            ...(bodyLinked.get(issue.number) ?? []).filter(
                (pr) => !githubPrs.some((other) => other.number === pr.number)
            )
        ];

        let unassignTime = latest(eventTimes(events, (event) => event.__typename === 'UnassignedEvent'));

        const remaining: string[] = [];
        for (const { login } of issue.assignees ?? []) {
            const ownPrs = prs.filter((pr) => pr.author?.login === login);
            if (ownPrs.some((pr) => pr.state === 'OPEN') || (await isMaintainer(login))) {
                remaining.push(login);
                continue;
            }
            const since = latest([
                ...eventTimes(
                    events,
                    (event) => event.__typename === 'AssignedEvent' && event.assignee?.login === login
                ),
                ...ownPrs.map(prTime)
            ]);
            if (now - since < daysBeforeUnassign * DAY_MS) {
                remaining.push(login);
                continue;
            }
            const body = messages('issue-unassigned', { user: login, days: daysBeforeUnassign });
            await act(issue.number, `remove the assignee ${login} and post the issue-unassigned message`, async () => {
                await github.rest.issues.removeAssignees({
                    owner: repo.owner,
                    repo: repo.repo,
                    issue_number: issue.number,
                    assignees: [login]
                });
                await github.rest.issues.createComment({
                    owner: repo.owner,
                    repo: repo.repo,
                    issue_number: issue.number,
                    body
                });
            });
            unassignTime = now;
        }

        if (remaining.length > 0 || prs.some((pr) => pr.state === 'OPEN')) continue;

        const since = latest([
            ...eventTimes(events, (event) => event.__typename === 'LabeledEvent' && event.label?.name === readyLabel),
            ...prs.map(prTime),
            unassignTime
        ]);
        if (now - since < daysBeforeUnready * DAY_MS) continue;

        const body = messages('issue-ready-removed', { days: daysBeforeUnready, ready_label: readyLabel });
        await act(issue.number, `remove the ${readyLabel} label and post the issue-ready-removed message`, async () => {
            await github.rest.issues.removeLabel({
                owner: repo.owner,
                repo: repo.repo,
                issue_number: issue.number,
                name: readyLabel
            });
            await github.rest.issues.createComment({
                owner: repo.owner,
                repo: repo.repo,
                issue_number: issue.number,
                body
            });
        });
    }
}

async function closeNeedsInfoIssues(env: StaleIssuesOptions, now: number): Promise<void> {
    const { github, repo, logger, act, messages, needsInfoLabel, daysBeforeNeedsInfoClose } = env;
    for (const issue of await listOpenIssues(env, needsInfoLabel)) {
        const { repository } = await github.graphql<NeedsInfoResult>(NEEDS_INFO_QUERY, {
            owner: repo.owner,
            repo: repo.repo,
            number: issue.number
        });
        const events = repository.issue.timelineItems.nodes;

        const labelTime = latest(
            eventTimes(events, (event) => event.__typename === 'LabeledEvent' && event.label?.name === needsInfoLabel)
        );
        if (labelTime === 0) {
            logger.info(`#${issue.number}: skip, the ${needsInfoLabel} label event is too old to find`);
            continue;
        }

        const author = issue.user?.login;
        const replied = events.some(
            (event) =>
                event.__typename === 'IssueComment' &&
                event.author?.login === author &&
                Date.parse(event.createdAt) > labelTime
        );
        if (replied) {
            await act(issue.number, `remove the ${needsInfoLabel} label`, () =>
                github.rest.issues.removeLabel({
                    owner: repo.owner,
                    repo: repo.repo,
                    issue_number: issue.number,
                    name: needsInfoLabel
                })
            );
            continue;
        }

        if (now - labelTime < daysBeforeNeedsInfoClose * DAY_MS) continue;

        const body = messages('issue-needs-info-close', { user: author ?? '', days: daysBeforeNeedsInfoClose });
        await act(issue.number, 'post the issue-needs-info-close message and close the issue', async () => {
            await github.rest.issues.createComment({
                owner: repo.owner,
                repo: repo.repo,
                issue_number: issue.number,
                body
            });
            await github.rest.issues.update({
                owner: repo.owner,
                repo: repo.repo,
                issue_number: issue.number,
                state: 'closed',
                state_reason: 'not_planned'
            });
        });
    }
}

/**
 * Release ready issues that nobody works on, and close needs-info issues whose author does not reply.
 *
 * The ready rules:
 * - Remove an assignee after `daysBeforeUnassign` days in which the assignee opened no linked pull request.
 *   The count starts at the assignment, or at the close of the latest linked pull request from the assignee if that is later.
 *   Keep an assignee who has an open linked pull request, and every assignee with triage access or more.
 * - Remove the ready label after `daysBeforeUnready` days with no assignee and no open linked pull request.
 *   The count starts at the latest of the label, the close of a linked pull request, and an assignee removal.
 *
 * A linked pull request is one that GitHub links to the issue. GitHub links only pull requests into the default branch.
 * A pull request into another branch in `baseBranches` is also linked when its body closes the issue with a closing keyword, such as `Closes #12`.
 * For those branches, the rules see open pull requests and pull requests that closed in the longer of the two ready periods.
 *
 * The needs-info rule counts from the latest time a user added the needs-info label. A reply is a comment from the issue author after that time.
 * Removes the label from an issue whose author replied. Closes an issue as not planned after `daysBeforeNeedsInfoClose` days without a reply.
 *
 * Posts a message for each removal and each close. Skips issues opened before the start date.
 * Makes one GraphQL request for each open ready issue and each open needs-info issue.
 * Lists the pull requests of each base branch other than the default branch once per run.
 *
 * Runs the needs-info rules even when the ready rules throw, then throws the error of the ready rules.
 *
 * @param options - Environment of the action, the labels, the day counts, and the base branches
 */
export async function staleIssues(options: StaleIssuesOptions): Promise<void> {
    const now = options.now ?? Date.now();
    let readyFailed = false;
    let readyError: unknown;
    try {
        await releaseReadyIssues(options, now);
    } catch (error) {
        // An error in the ready rules must not stop the needs-info rules for the day
        readyFailed = true;
        readyError = error;
        options.logger.warning(`The ready rules failed: ${error instanceof Error ? error.message : String(error)}`);
    }
    await closeNeedsInfoIssues(options, now);
    if (readyFailed) throw readyError;
}
