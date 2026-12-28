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

const restIssue = (number: number, overrides: Record<string, unknown> = {}) => ({
    number,
    state: 'open',
    repository_url: `https://api.github.com/repos/${REPO.owner}/${REPO.repo}`,
    labels: [{ name: 'ready-for-pr' }],
    assignees: [],
    ...overrides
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
    readyLabel = 'ready-for-pr',
    baseBranches
}: {
    linked?: LinkedIssue[];
    pr?: Record<string, unknown>;
    action?: string;
    mock?: MockOptions;
    startTime?: number | null;
    readyLabel?: string;
    baseBranches?: string[];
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
    await checkPr({ ...env, readyLabel, skipLabels: ['skip-issue-check'], baseBranches, retryDelayMs: 0 });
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

    it('passes a pull request when every linked issue passes', async () => {
        const { writes, logger } = await run({
            linked: [
                { number: 7, labels: ['ready-for-pr'] },
                { number: 8, labels: ['ready-for-pr'], assignees: ['someone', 'drive-by'] }
            ]
        });
        expect(writes).toEqual([]);
        expect(logger.lines).toContain('Pass: every linked issue (#7, #8) is ready and open to drive-by');
    });

    it.each<[string, LinkedIssue, string]>([
        ['closed', { number: 8, state: 'CLOSED', labels: ['ready-for-pr'] }, 'the linked issue #8 has been closed'],
        ['not ready', { number: 8 }, "The linked issue #8 doesn't have the `ready-for-pr` label"],
        [
            'assigned to another user',
            { number: 8, labels: ['ready-for-pr'], assignees: ['someone'] },
            'The linked issue #8 is assigned to another user'
        ]
    ])('closes a pull request when one of its linked issues is %s', async (_name, issue, text) => {
        const ready = { number: 7, labels: ['ready-for-pr'] };
        for (const linked of [
            [ready, issue],
            [issue, ready]
        ]) {
            const { writes } = await run({ linked });
            expect(methods(writes)).toEqual(['issues.createComment', 'pulls.update']);
            expect(firstComment(writes)).toContain(text);
        }
    });

    it('closes a pull request when the last of 100 linked issues is not ready', async () => {
        const linked: LinkedIssue[] = Array.from({ length: 99 }, (_, index) => ({
            number: index + 1,
            labels: ['ready-for-pr']
        }));
        linked.push({ number: 100 });
        const { writes } = await run({
            mock: {
                // GitHub returns only as many issues as the query asks for
                graphql: (query) => {
                    const limit = Number(query.match(/closingIssuesReferences\(first: (\d+)\)/)?.[1]);
                    return linkedIssuesResponse(linked.slice(0, limit));
                }
            }
        });
        expect(firstComment(writes)).toContain('The linked issue #100 ');
    });

    it('ignores an issue in another repository when an issue in this repository passes', async () => {
        const { writes } = await run({
            linked: [
                { number: 7, labels: ['ready-for-pr'] },
                { number: 8, repository: 'plotly/other' }
            ]
        });
        expect(writes).toEqual([]);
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
        expect(firstComment(writes)).toContain("This pull request isn't linked to an issue in this repository.");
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
        const { writes, graphqlCalls, logger } = await run({ pr: { base: { ref: 'dev' } } });
        expect(graphqlCalls).toEqual([]);
        expect(writes).toEqual([]);
        expect(logger.lines).toContain('Skip: base branch dev is not in base-branches');
    });
});

describe('checkPr: manual run', () => {
    async function runManual(
        pr: Record<string, unknown> | undefined,
        linked: LinkedIssue[] = [],
        startTime: number | null = null,
        { baseBranches, issues }: { baseBranches?: string[]; issues?: Record<number, unknown> } = {}
    ) {
        const { github, writes, graphqlCalls } = createMockGitHub({
            roles: { maintainer: 'maintain' },
            labels: ['ready-for-pr'],
            pullRequests: pr ? { 50: pr } : {},
            issues,
            graphql: () => linkedIssuesResponse(linked)
        });
        // A workflow_dispatch event has no pull request
        const { env, logger } = createEnvironment(github, { payload: { inputs: {} }, startTime });
        await checkPr({
            ...env,
            readyLabel: 'ready-for-pr',
            skipLabels: ['skip-issue-check'],
            baseBranches,
            pullRequestNumber: 50,
            retryDelayMs: 0
        });
        return { writes, graphqlCalls, logger };
    }

    it('checks the pull request of the number and closes it without a retry', async () => {
        const { writes, graphqlCalls } = await runManual(pullRequest());
        expect(graphqlCalls).toHaveLength(1);
        expect(methods(writes)).toEqual(['issues.createComment', 'pulls.update']);
        expect(writes[0]?.[1]).toMatchObject({ issue_number: 50 });
    });

    it('passes the pull request of the number when it links a ready issue', async () => {
        const { writes } = await runManual(pullRequest(), [{ number: 7, labels: ['ready-for-pr'] }]);
        expect(writes).toEqual([]);
    });

    it('checks the pull request of the number when it opened before the start date', async () => {
        const { writes, logger } = await runManual(pullRequest(), [], Date.parse('2027-01-01'));
        expect(methods(writes)).toEqual(['issues.createComment', 'pulls.update']);
        expect(logger.lines).toContain('Manual run, so the check ignores start-date');
    });

    it('skips the pull request of the number when it is closed', async () => {
        const { writes, logger } = await runManual(pullRequest({ state: 'closed' }));
        expect(writes).toEqual([]);
        expect(logger.lines).toContain('Skip: pull request is not open');
    });

    it.each([
        ['a bot', { user: { login: 'dependabot[bot]', type: 'Bot' } }],
        ['a skip label', { labels: [{ name: 'skip-issue-check' }] }],
        ['a maintainer', { user: { login: 'maintainer', type: 'User' } }],
        ['a base branch that is not listed', { base: { ref: 'dev' } }]
    ])('skips the pull request of the number from %s', async (_name, overrides) => {
        const { writes, graphqlCalls } = await runManual(pullRequest(overrides), [], Date.parse('2027-01-01'));
        expect(writes).toEqual([]);
        expect(graphqlCalls).toEqual([]);
    });

    it('reads the body of the pull request of the number when its base is another listed branch', async () => {
        const { writes, graphqlCalls } = await runManual(
            pullRequest({ base: { ref: 'dev' }, body: 'Closes #7' }),
            [],
            null,
            { baseBranches: ['main', 'dev'], issues: { 7: restIssue(7) } }
        );
        expect(graphqlCalls).toEqual([]);
        expect(writes).toEqual([]);
    });

    it('fails when the number is not a pull request', async () => {
        await expect(runManual(undefined)).rejects.toThrow('#50 is not a pull request in plotly/example');
    });

    it('fails when the event has no pull request and no number is set', async () => {
        const { github } = createMockGitHub();
        const { env } = createEnvironment(github, { payload: {} });
        await expect(checkPr({ ...env, readyLabel: 'ready-for-pr', skipLabels: [] })).rejects.toThrow(
            'set pull-request-number'
        );
    });
});

describe('checkPr: base branches', () => {
    const baseBranches = ['main', 'dev'];
    const intoDev = (body: string | null) => ({ base: { ref: 'dev' }, body });

    it('uses the issues that GitHub links for a pull request into the default branch', async () => {
        const { writes, graphqlCalls } = await run({
            baseBranches,
            linked: [{ number: 7, labels: ['ready-for-pr'] }],
            pr: { body: 'Closes #8' }
        });
        expect(graphqlCalls).toHaveLength(1);
        expect(writes).toEqual([]);
    });

    it('passes a pull request into another listed branch whose body closes a ready issue', async () => {
        const { writes, graphqlCalls, logger } = await run({
            baseBranches,
            pr: intoDev('Closes #7'),
            mock: { issues: { 7: restIssue(7) } }
        });
        expect(graphqlCalls).toEqual([]);
        expect(writes).toEqual([]);
        expect(logger.lines).toContain('Pass: every linked issue (#7) is ready and open to drive-by');
    });

    it('closes a pull request into another listed branch whose body closes no issue, without a retry', async () => {
        const { writes, graphqlCalls } = await run({ baseBranches, pr: intoDev(null) });
        expect(graphqlCalls).toEqual([]);
        expect(methods(writes)).toEqual(['issues.createComment', 'pulls.update']);
        expect(firstComment(writes)).toContain("This pull request isn't linked to an issue");
    });

    it.each([
        ['an issue that is not ready', restIssue(7, { labels: [] }), "The linked issue #7 doesn't have the"],
        ['a closed issue', restIssue(7, { state: 'closed' }), 'the linked issue #7 has been closed'],
        [
            'an issue assigned to another user',
            restIssue(7, { assignees: [{ login: 'someone' }] }),
            'The linked issue #7 is assigned to another user'
        ]
    ])('closes a pull request into another listed branch whose body closes %s', async (_name, issue, text) => {
        const { writes } = await run({ baseBranches, pr: intoDev('Fixes #7'), mock: { issues: { 7: issue } } });
        expect(methods(writes)).toEqual(['issues.createComment', 'pulls.update']);
        expect(firstComment(writes)).toContain(text);
    });

    it.each([
        ['a pull request', restIssue(7, { pull_request: {} })],
        [
            'an issue that moved to another repository',
            restIssue(7, { repository_url: 'https://api.github.com/repos/plotly/other' })
        ],
        ['an issue that does not exist', undefined]
    ])('ignores a reference to %s', async (_name, issue) => {
        const { writes } = await run({
            baseBranches,
            pr: intoDev('Resolves #7'),
            mock: { issues: issue ? { 7: issue } : {} }
        });
        expect(firstComment(writes)).toContain("This pull request isn't linked to an issue");
    });

    it('closes a pull request when one of the referenced issues fails', async () => {
        const { writes } = await run({
            baseBranches,
            pr: intoDev('Fixes #6\nCloses plotly/example#7'),
            mock: { issues: { 6: restIssue(6), 7: restIssue(7, { labels: [] }) } }
        });
        expect(methods(writes)).toEqual(['issues.createComment', 'pulls.update']);
        expect(firstComment(writes)).toContain("The linked issue #7 doesn't have the");
    });

    it.each([
        ['closes a pull request when the last of 30 references fails', 17, ['issues.createComment', 'pulls.update']],
        ['does not read a reference after the first 30', 18, []]
    ])('%s', async (_name, readyCount, expected) => {
        const pulls = Object.fromEntries(
            Array.from({ length: 12 }, (_, index) => [index + 1, restIssue(index + 1, { pull_request: {} })])
        );
        const ready = Object.fromEntries(
            Array.from({ length: readyCount }, (_, index) => [index + 20, restIssue(index + 20)])
        );
        const references = [...Object.keys(pulls), ...Object.keys(ready), '40'].map((number) => `Closes #${number}`);
        const { writes } = await run({
            baseBranches,
            pr: intoDev(references.join('\n')),
            mock: { issues: { ...pulls, ...ready, 40: restIssue(40, { labels: [] }) } }
        });
        expect(methods(writes)).toEqual(expected);
    });

    it('fails the run on an unexpected error from the issue request', async () => {
        const { github } = createMockGitHub({ labels: ['ready-for-pr'] });
        github.rest.issues.get = (async () => {
            throw Object.assign(new Error('Server error'), { status: 500 });
        }) as unknown as typeof github.rest.issues.get;
        const { env } = createEnvironment(github, {
            payload: { action: 'opened', pull_request: pullRequest(intoDev('Closes #7')) }
        });
        await expect(checkPr({ ...env, readyLabel: 'ready-for-pr', skipLabels: [], baseBranches })).rejects.toThrow(
            'Server error'
        );
    });

    it('skips a pull request into the default branch when the list does not include it', async () => {
        const { writes, graphqlCalls } = await run({ baseBranches: ['dev'], pr: { body: 'Closes #7' } });
        expect(graphqlCalls).toEqual([]);
        expect(writes).toEqual([]);
    });

    it('skips a pull request into a branch that is not listed', async () => {
        const { writes, graphqlCalls } = await run({ baseBranches, pr: { base: { ref: 'other' }, body: 'Closes #7' } });
        expect(graphqlCalls).toEqual([]);
        expect(writes).toEqual([]);
    });
});
