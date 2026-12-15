import { describe, expect, it } from 'vitest';
import { type StaleIssuesOptions, staleIssues } from '../src/checks/stale-issues.ts';
import {
    createEnvironment,
    createMockGitHub,
    daysAgo,
    type EnvironmentOptions,
    firstComment,
    methods,
    NOW
} from './mock-github.ts';

interface Activity {
    events?: Record<string, unknown>[];
    prs?: Record<string, unknown>[];
}

const issue = (number: number, label: string, overrides: Record<string, unknown> = {}) => ({
    number,
    created_at: daysAgo(400),
    user: { login: 'reporter' },
    labels: [{ name: label }],
    assignees: [],
    ...overrides
});

const assigned = (login: string, days: number) => ({
    __typename: 'AssignedEvent',
    createdAt: daysAgo(days),
    assignee: { login }
});
const labeled = (name: string, days: number) => ({
    __typename: 'LabeledEvent',
    createdAt: daysAgo(days),
    label: { name }
});
const commented = (login: string, days: number) => ({
    __typename: 'IssueComment',
    createdAt: daysAgo(days),
    author: { login }
});

/** Pull request from `pulls.list` */
const pull = (number: number, base: string, body: string, overrides: Record<string, unknown> = {}) => ({
    number,
    base: { ref: base },
    body,
    state: 'open',
    created_at: daysAgo(200),
    updated_at: daysAgo(1),
    closed_at: null,
    merged_at: null,
    user: { login: 'busy' },
    ...overrides
});

async function run(
    issues: ReturnType<typeof issue>[],
    activity: Record<number, Activity>,
    { pulls, ...options }: EnvironmentOptions & Partial<StaleIssuesOptions> & { pulls?: ReturnType<typeof pull>[] } = {}
) {
    const { github, writes } = createMockGitHub({
        roles: { maintainer: 'write' },
        listedIssues: issues,
        pulls,
        graphql: (_query, { number }) => {
            const data = activity[number] ?? {};
            return {
                repository: {
                    issue: {
                        timelineItems: { nodes: data.events ?? [] },
                        closedByPullRequestsReferences: { nodes: data.prs ?? [] }
                    }
                }
            };
        }
    });
    const { env, logger } = createEnvironment(github, options);
    await staleIssues({
        ...env,
        readyLabel: 'ready-for-pr',
        needsInfoLabel: 'needs-info',
        daysBeforeUnassign: 30,
        daysBeforeUnready: 180,
        daysBeforeNeedsInfoClose: 21,
        now: NOW,
        ...options
    });
    return { writes, logger };
}

describe('staleIssues: ready rules', () => {
    it('removes an assignee without a pull request after the unassign period', async () => {
        const { writes } = await run([issue(1, 'ready-for-pr', { assignees: [{ login: 'idle' }] })], {
            1: { events: [labeled('ready-for-pr', 40), assigned('idle', 31)] }
        });
        expect(methods(writes)).toEqual(['issues.removeAssignees', 'issues.createComment']);
        expect(writes[0]?.[1]).toMatchObject({ assignees: ['idle'] });
        expect(firstComment(writes)).toContain("@idle, it's been 30 days");
    });

    it('keeps an assignee inside the unassign period', async () => {
        const { writes } = await run([issue(1, 'ready-for-pr', { assignees: [{ login: 'busy' }] })], {
            1: { events: [assigned('busy', 29)] }
        });
        expect(writes).toEqual([]);
    });

    it('keeps an assignee with triage access', async () => {
        const { writes } = await run([issue(1, 'ready-for-pr', { assignees: [{ login: 'maintainer' }] })], {
            1: { events: [assigned('maintainer', 300)] }
        });
        expect(writes).toEqual([]);
    });

    it('keeps an assignee with an open linked pull request', async () => {
        const { writes } = await run([issue(1, 'ready-for-pr', { assignees: [{ login: 'busy' }] })], {
            1: {
                events: [assigned('busy', 300)],
                prs: [{ number: 5, state: 'OPEN', createdAt: daysAgo(200), closedAt: null, author: { login: 'busy' } }]
            }
        });
        expect(writes).toEqual([]);
    });

    it('counts from the close of the latest pull request from the assignee', async () => {
        const { writes } = await run([issue(1, 'ready-for-pr', { assignees: [{ login: 'busy' }] })], {
            1: {
                events: [assigned('busy', 300)],
                prs: [
                    {
                        number: 5,
                        state: 'CLOSED',
                        createdAt: daysAgo(200),
                        closedAt: daysAgo(10),
                        author: { login: 'busy' }
                    }
                ]
            }
        });
        expect(writes).toEqual([]);
    });

    it('removes the ready label after the unready period', async () => {
        const { writes } = await run([issue(1, 'ready-for-pr')], { 1: { events: [labeled('ready-for-pr', 181)] } });
        expect(methods(writes)).toEqual(['issues.removeLabel', 'issues.createComment']);
        expect(firstComment(writes)).toContain("we've removed the `ready-for-pr` label");
    });

    it('keeps the ready label inside the unready period', async () => {
        const { writes } = await run([issue(1, 'ready-for-pr')], { 1: { events: [labeled('ready-for-pr', 179)] } });
        expect(writes).toEqual([]);
    });
});

describe('staleIssues: base branches', () => {
    const baseBranches = ['main', 'dev'];
    const assignedIssue = () => issue(1, 'ready-for-pr', { assignees: [{ login: 'busy' }] });
    const oldAssignment = { 1: { events: [labeled('ready-for-pr', 300), assigned('busy', 300)] } };

    it('keeps an assignee with an open pull request into another listed branch that closes the issue', async () => {
        const { writes, logger } = await run([assignedIssue()], oldAssignment, {
            baseBranches,
            pulls: [pull(5, 'dev', 'Closes #1')]
        });
        expect(writes).toEqual([]);
        expect(logger.lines).toContain('Found 1 open and 0 recently closed pull requests into dev');
    });

    it('ignores pull requests into other branches with the default base branches', async () => {
        const { writes } = await run([assignedIssue()], oldAssignment, { pulls: [pull(5, 'dev', 'Closes #1')] });
        expect(methods(writes)).toEqual(['issues.removeAssignees', 'issues.createComment']);
    });

    it('ignores a pull request into another listed branch that closes a different issue', async () => {
        const { writes } = await run([assignedIssue()], oldAssignment, {
            baseBranches,
            pulls: [pull(5, 'dev', 'Closes #2. Refs #1')]
        });
        expect(methods(writes)).toEqual(['issues.removeAssignees', 'issues.createComment']);
    });

    it('counts from the close of a pull request into another listed branch', async () => {
        const closed = { state: 'closed', closed_at: daysAgo(10), updated_at: daysAgo(10) };
        const { writes } = await run([assignedIssue()], oldAssignment, {
            baseBranches,
            pulls: [pull(5, 'dev', 'Fixes #1', closed)]
        });
        expect(writes).toEqual([]);
    });

    it('ignores a pull request that closed before the longer ready period', async () => {
        const closed = { state: 'closed', closed_at: daysAgo(181), updated_at: daysAgo(181) };
        const { writes, logger } = await run([assignedIssue()], oldAssignment, {
            baseBranches,
            pulls: [pull(5, 'dev', 'Fixes #1', closed)]
        });
        expect(logger.lines).toContain('Found 0 open and 0 recently closed pull requests into dev');
        expect(methods(writes)).toEqual(['issues.removeAssignees', 'issues.createComment']);
    });

    it('counts the pull requests that GitHub links when the list does not include the default branch', async () => {
        const openPr = { number: 5, state: 'OPEN', createdAt: daysAgo(200), closedAt: null, author: { login: 'busy' } };
        const { writes } = await run(
            [assignedIssue()],
            { 1: { events: oldAssignment[1].events, prs: [openPr] } },
            { baseBranches: ['dev'] }
        );
        expect(writes).toEqual([]);
    });

    it('keeps the ready label while an open pull request into another listed branch closes the issue', async () => {
        const { writes } = await run(
            [issue(1, 'ready-for-pr')],
            { 1: { events: [labeled('ready-for-pr', 300)] } },
            {
                baseBranches,
                pulls: [pull(5, 'dev', 'Resolves plotly/example#1', { user: { login: 'drive-by' } })]
            }
        );
        expect(writes).toEqual([]);
    });
});

describe('staleIssues: errors', () => {
    it('runs the needs-info rule when the ready rules throw, then throws', async () => {
        const { github, writes } = createMockGitHub({
            listedIssues: [issue(1, 'ready-for-pr'), issue(2, 'needs-info')],
            graphql: (_query, { number }) => {
                if (number === 1) throw new Error('Server error');
                return { repository: { issue: { timelineItems: { nodes: [labeled('needs-info', 22)] } } } };
            }
        });
        const { env, logger } = createEnvironment(github);
        await expect(
            staleIssues({
                ...env,
                readyLabel: 'ready-for-pr',
                needsInfoLabel: 'needs-info',
                daysBeforeUnassign: 30,
                daysBeforeUnready: 180,
                daysBeforeNeedsInfoClose: 21,
                now: NOW
            })
        ).rejects.toThrow('Server error');
        expect(methods(writes)).toEqual(['issues.createComment', 'issues.update']);
        expect(logger.lines).toContain('Warning: The ready rules failed: Server error');
    });
});

describe('staleIssues: needs-info rule', () => {
    it('closes an issue whose author does not reply', async () => {
        const { writes } = await run([issue(2, 'needs-info')], { 2: { events: [labeled('needs-info', 22)] } });
        expect(methods(writes)).toEqual(['issues.createComment', 'issues.update']);
        expect(writes[1]?.[1]).toMatchObject({ state: 'closed', state_reason: 'not_planned' });
        expect(firstComment(writes)).toContain(
            "@reporter, we asked for more information on this issue but haven't heard back in 21 days"
        );
    });

    it('removes the label when the author replies', async () => {
        const { writes } = await run([issue(2, 'needs-info')], {
            2: { events: [labeled('needs-info', 30), commented('reporter', 5)] }
        });
        expect(methods(writes)).toEqual(['issues.removeLabel']);
    });

    it('ignores a comment from another user', async () => {
        const { writes } = await run([issue(2, 'needs-info')], {
            2: { events: [labeled('needs-info', 30), commented('someone', 5)] }
        });
        expect(methods(writes)).toEqual(['issues.createComment', 'issues.update']);
    });

    it('skips an issue whose label event is too old to find', async () => {
        const { writes } = await run([issue(2, 'needs-info')], { 2: { events: [] } });
        expect(writes).toEqual([]);
    });
});

describe('staleIssues: run controls', () => {
    const activity = {
        1: { events: [labeled('needs-info', 30)] },
        2: { events: [labeled('needs-info', 30)] },
        3: { events: [labeled('needs-info', 30)] }
    };

    it('skips issues opened before the start date', async () => {
        const issues = [
            issue(1, 'needs-info', { created_at: daysAgo(100) }),
            issue(2, 'needs-info', { created_at: daysAgo(10) })
        ];
        const { writes, logger } = await run(issues, activity, { startTime: Date.parse(daysAgo(50)) });
        expect(writes.map(([, params]) => params.issue_number)).toEqual([2, 2]);
        expect(logger.lines).toContain('Skip 1 needs-info issues opened before start-date');
    });
});
