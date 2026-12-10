import { describe, expect, it } from 'vitest';
import { checkPr } from '../src/checks/check-pr.ts';
import { createEnvironment, createMockGitHub, firstComment, type MockOptions, methods, REPO } from './mock-github.ts';

interface LinkedIssue {
    number: number;
    state?: string;
    labels?: string[];
    assignees?: string[];
    repository?: string;
}

const linkedIssuesResponse = (issues: LinkedIssue[]) => ({
    repository: {
        pullRequest: {
            closingIssuesReferences: {
                nodes: issues.map((issue) => ({
                    number: issue.number,
                    state: issue.state ?? 'OPEN',
                    repository: { nameWithOwner: issue.repository ?? `${REPO.owner}/${REPO.repo}` },
                    labels: { nodes: (issue.labels ?? []).map((name) => ({ name })) },
                    assignees: { nodes: (issue.assignees ?? []).map((login) => ({ login })) }
                }))
            }
        }
    }
});

const pullRequest = (overrides: Record<string, unknown> = {}) => ({
    number: 50,
    state: 'open',
    created_at: '2026-12-20T00:00:00Z',
    user: { login: 'drive-by', type: 'User' },
    labels: [],
    base: { ref: 'main' },
    ...overrides
});

async function run({
    linked = [],
    pr = {},
    action = 'opened',
    mock = {},
    startTime = null,
    readyLabel = 'ready-for-pr'
}: {
    linked?: LinkedIssue[];
    pr?: Record<string, unknown>;
    action?: string;
    mock?: MockOptions;
    startTime?: number | null;
    readyLabel?: string;
} = {}) {
    const { github, writes, graphqlCalls } = createMockGitHub({
        roles: { maintainer: 'maintain' },
        labels: [readyLabel],
        graphql: () => linkedIssuesResponse(linked),
        ...mock
    });
    const { env, logger } = createEnvironment(github, {
        payload: { action, pull_request: pullRequest(pr) },
        startTime
    });
    await checkPr({ ...env, readyLabel, skipLabels: ['skip-issue-check'], retryDelayMs: 0 });
    return { writes, logger, graphqlCalls };
}

describe('checkPr', () => {
    it('passes a pull request that links an unassigned ready issue', async () => {
        const { writes } = await run({ linked: [{ number: 7, labels: ['ready-for-pr'] }] });
        expect(writes).toEqual([]);
    });

    it('passes a pull request that links a ready issue assigned to the author', async () => {
        const { writes } = await run({ linked: [{ number: 7, labels: ['ready-for-pr'], assignees: ['drive-by'] }] });
        expect(writes).toEqual([]);
    });

    it('closes a pull request that links no issue, after one retry', async () => {
        const { writes, graphqlCalls } = await run();
        expect(graphqlCalls).toHaveLength(2);
        expect(methods(writes)).toEqual(['issues.createComment', 'pulls.update']);
        expect(firstComment(writes)).toContain("This pull request isn't linked to an issue");
        expect(firstComment(writes)).toContain('https://github.com/plotly/example/blob/main/CONTRIBUTING.md');
    });

    it('does not retry for an edited pull request', async () => {
        const { graphqlCalls } = await run({ action: 'edited' });
        expect(graphqlCalls).toHaveLength(1);
    });

    it('closes a pull request whose linked issue is closed', async () => {
        const { writes } = await run({ linked: [{ number: 7, state: 'CLOSED', labels: ['ready-for-pr'] }] });
        expect(firstComment(writes)).toContain('the linked issue #7 has been closed');
    });

    it('closes a pull request whose linked issue is not ready', async () => {
        const { writes } = await run({ linked: [{ number: 7 }] });
        expect(firstComment(writes)).toContain("The linked issue #7 doesn't have the `ready-for-pr` label");
    });

    it('closes a pull request whose ready issue is assigned to another user', async () => {
        const { writes } = await run({ linked: [{ number: 7, labels: ['ready-for-pr'], assignees: ['someone'] }] });
        expect(firstComment(writes)).toContain('The linked issue #7 is assigned to another user');
    });

    it('encodes the ready label in the search link', async () => {
        const { writes } = await run({
            linked: [{ number: 7, labels: ['Status: Ready'], assignees: ['someone'] }],
            readyLabel: 'Status: Ready'
        });
        expect(firstComment(writes)).toContain(
            '[`Status: Ready` list](https://github.com/plotly/example/issues?q=is%3Aissue%20is%3Aopen%20label%3A%22Status%3A%20Ready%22%20no%3Aassignee)'
        );
    });

    it('ignores a linked issue in another repository', async () => {
        const { writes } = await run({
            linked: [{ number: 7, labels: ['ready-for-pr'], repository: 'plotly/other' }]
        });
        expect(firstComment(writes)).toContain("This pull request isn't linked to an issue");
    });

    it.each([
        ['a closed pull request', { pr: { state: 'closed' } }],
        ['a bot', { pr: { user: { login: 'dependabot[bot]', type: 'Bot' } } }],
        ['a skip label', { pr: { labels: [{ name: 'skip-issue-check' }] } }],
        ['a maintainer', { pr: { user: { login: 'maintainer', type: 'User' } } }],
        ['a pull request opened before the start date', { startTime: Date.parse('2027-01-01') }]
    ])('skips %s', async (_name, options) => {
        const { writes, graphqlCalls } = await run(options);
        expect(writes).toEqual([]);
        expect(graphqlCalls).toEqual([]);
    });

    it('logs the close and makes no change in a dry run', async () => {
        const { github, writes } = createMockGitHub({
            labels: ['ready-for-pr'],
            graphql: () => linkedIssuesResponse([])
        });
        const { env, logger } = createEnvironment(github, {
            payload: { action: 'edited', pull_request: pullRequest() },
            dryRun: true
        });
        await checkPr({ ...env, readyLabel: 'ready-for-pr', skipLabels: [], retryDelayMs: 0 });
        expect(writes).toEqual([]);
        expect(logger.lines.at(-1)).toBe(
            'Dry run: #50: post the pr-no-linked-issue message and close the pull request'
        );
    });

    it('skips every pull request when the ready label does not exist', async () => {
        const { writes, graphqlCalls, logger } = await run({ mock: { labels: [] } });
        expect(writes).toEqual([]);
        expect(graphqlCalls).toEqual([]);
        expect(logger.lines).toContain('Warning: Skip: the ready-for-pr label does not exist in the repository');
    });

    it('skips a pull request into another base branch', async () => {
        const { writes, graphqlCalls, logger } = await run({ pr: { base: { ref: 'next' } } });
        expect(graphqlCalls).toEqual([]);
        expect(writes).toEqual([]);
        expect(logger.lines).toContain('Skip: base branch next is not the default branch');
    });
});
