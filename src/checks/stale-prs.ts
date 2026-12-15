import type { ActionEnvironment } from '../lib/entry.ts';
import { DAY_MS, isBeforeStart, latest } from '../lib/time.ts';
import { labelName } from '../lib/types.ts';

// Only these review states wait on the author. A later approval leaves the next step with the maintainers.
const FEEDBACK_STATES = ['CHANGES_REQUESTED', 'COMMENTED'];
const APPROVED_STATE = 'APPROVED';

const PR_ACTIVITY_QUERY = `
    query($owner: String!, $repo: String!, $number: Int!) {
        repository(owner: $owner, name: $repo) {
            pullRequest(number: $number) {
                comments(last: 100) {
                    nodes { createdAt author { login } }
                }
                reviews(last: 50) {
                    nodes { state submittedAt author { login } }
                }
                timelineItems(itemTypes: [LABELED_EVENT], last: 50) {
                    nodes { ... on LabeledEvent { createdAt label { name } } }
                }
            }
        }
    }
`;

interface PrActivity {
    comments: { nodes: { createdAt: string; author: { login: string } | null }[] };
    reviews: { nodes: { state: string; submittedAt: string | null; author: { login: string } | null }[] };
    timelineItems: { nodes: { createdAt?: string; label?: { name: string } | null }[] };
}

interface PrActivityResult {
    repository: { pullRequest: PrActivity };
}

/**
 * Find the latest comment or review from the author of a pull request.
 *
 * A reply in a review thread counts, because GitHub records the reply as a review.
 *
 * @param data - Pull request data from `PR_ACTIVITY_QUERY`
 * @param author - Login of the pull request author
 * @returns The time in milliseconds since the epoch, or 0 when the author did not respond
 */
function latestAuthorResponse(data: PrActivity, author: string): number {
    return latest([
        ...data.comments.nodes
            .filter((comment) => comment.author?.login === author)
            .map((comment) => Date.parse(comment.createdAt)),
        ...data.reviews.nodes
            .filter((review) => review.author?.login === author && review.submittedAt)
            .map((review) => Date.parse(review.submittedAt ?? ''))
    ]);
}

export interface StalePrsOptions extends ActionEnvironment {
    staleLabel: string;
    /** Days without a response before the warning */
    daysBeforeStale: number;
    /** Days after the warning before the close */
    daysBeforeClose: number;
    /** Base branches to cover. The default is the default branch only. */
    baseBranches?: string[];
    /** Current time in milliseconds since the epoch */
    now?: number;
}

/**
 * Mark and close pull requests that wait on the author after a maintainer review.
 *
 * A pull request waits on the author when a user with triage access or more submitted a review that requests changes or leaves comments, and neither an approval from a user with triage access or more nor a response from the author came after that review.
 * A response is a comment or a review from the author anywhere on the pull request. A reaction or a push does not count.
 * After `daysBeforeStale` days of waiting, posts the warning message and adds the stale label.
 * After `daysBeforeClose` more days, posts the closing message with the days since the review and closes the pull request.
 * Removes the stale label when the author responds, a maintainer approves, or a maintainer submits a new review.
 * Skips pull requests into a branch not in `baseBranches`, bots, authors with triage access or more, and pull requests opened before the start date. Makes one GraphQL request for each open pull request.
 *
 * @param options - Environment of the action, the stale label, the day counts, and the base branches
 */
export async function stalePrs({
    github,
    repo,
    logger,
    act,
    messages,
    isMaintainer,
    startTime,
    staleLabel,
    daysBeforeStale,
    daysBeforeClose,
    baseBranches = [repo.defaultBranch],
    now = Date.now()
}: StalePrsOptions): Promise<void> {
    const { owner, repo: repoName } = repo;

    const prs = [];
    for (const base of baseBranches) {
        const branchPrs = await github.paginate(github.rest.pulls.list, {
            owner,
            repo: repoName,
            state: 'open',
            base,
            per_page: 100
        });
        logger.info(`Found ${branchPrs.length} open pull requests into ${base}`);
        prs.push(...branchPrs);
    }
    let skippedOld = 0;
    for (const pr of prs) {
        if (isBeforeStart(pr.created_at, startTime)) {
            skippedOld++;
            continue;
        }
        const author = pr.user?.login;
        if (!author || pr.user?.type === 'Bot' || (await isMaintainer(author))) continue;

        const { repository } = await github.graphql<PrActivityResult>(PR_ACTIVITY_QUERY, {
            owner,
            repo: repoName,
            number: pr.number
        });
        const data = repository.pullRequest;

        const reviewTimes: number[] = [];
        const approvalTimes: number[] = [];
        for (const review of data.reviews.nodes) {
            const reviewer = review.author?.login;
            if (!review.submittedAt || reviewer === author) continue;
            const isFeedback = FEEDBACK_STATES.includes(review.state);
            if (!isFeedback && review.state !== APPROVED_STATE) continue;
            if (!(await isMaintainer(reviewer))) continue;
            (isFeedback ? reviewTimes : approvalTimes).push(Date.parse(review.submittedAt));
        }
        const reviewTime = latest(reviewTimes);
        const waiting = reviewTime > latest(approvalTimes) && reviewTime > latestAuthorResponse(data, author);

        const hasStaleLabel = pr.labels.some((label) => labelName(label) === staleLabel);
        const staleTime = latest(
            data.timelineItems.nodes
                .filter((event) => event.label?.name === staleLabel && event.createdAt)
                .map((event) => Date.parse(event.createdAt ?? ''))
        );

        if (hasStaleLabel && (!waiting || reviewTime > staleTime)) {
            await act(pr.number, `remove the ${staleLabel} label`, () =>
                github.rest.issues.removeLabel({ owner, repo: repoName, issue_number: pr.number, name: staleLabel })
            );
            continue;
        }
        if (!waiting) continue;

        if (!hasStaleLabel) {
            if (now - reviewTime < daysBeforeStale * DAY_MS) continue;
            const body = messages('pr-stale-warning', { user: author, days: daysBeforeClose });
            // Post the warning first. If the run stops between the two calls, the next run warns again instead of closing without a warning.
            await act(pr.number, `post the pr-stale-warning message and add the ${staleLabel} label`, async () => {
                await github.rest.issues.createComment({ owner, repo: repoName, issue_number: pr.number, body });
                await github.rest.issues.addLabels({
                    owner,
                    repo: repoName,
                    issue_number: pr.number,
                    labels: [staleLabel]
                });
            });
            continue;
        }

        if (now - staleTime < daysBeforeClose * DAY_MS) continue;
        const body = messages('pr-stale-close', { user: author, days: Math.floor((now - reviewTime) / DAY_MS) });
        await act(pr.number, 'post the pr-stale-close message and close the pull request', async () => {
            await github.rest.issues.createComment({ owner, repo: repoName, issue_number: pr.number, body });
            await github.rest.pulls.update({ owner, repo: repoName, pull_number: pr.number, state: 'closed' });
        });
    }
    if (skippedOld > 0) logger.info(`Skip ${skippedOld} pull requests opened before start-date`);
}
