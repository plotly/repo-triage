import { describe, expect, it } from 'vitest';
import { stalePrs } from '../src/checks/stale-prs.ts';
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
    comments?: { login: string; days: number }[];
    reviews?: { login: string; state: string; days: number }[];
    staleDays?: number;
}

const pr = (number: number, overrides: Record<string, unknown> = {}) => ({
    number,
    created_at: daysAgo(100),
    user: { login: 'contributor', type: 'User' },
    labels: [],
    base: { ref: 'main' },
    ...overrides
});

const staleLabel = [{ name: 'stale' }];

async function run(
    prs: ReturnType<typeof pr>[],
    activity: Record<number, Activity>,
    options: EnvironmentOptions & { baseBranches?: string[] } = {}
) {
    const { github, writes, graphqlCalls } = createMockGitHub({
        roles: { maintainer: 'maintain' },
        pulls: prs,
        graphql: (_query, { number }) => {
            const data = activity[number] ?? {};
            return {
                repository: {
                    pullRequest: {
                        comments: {
                            nodes: (data.comments ?? []).map((c) => ({
                                createdAt: daysAgo(c.days),
                                author: { login: c.login }
                            }))
                        },
                        reviews: {
                            nodes: (data.reviews ?? []).map((r) => ({
                                state: r.state,
                                submittedAt: daysAgo(r.days),
                                author: { login: r.login }
                            }))
                        },
                        timelineItems: {
                            nodes:
                                data.staleDays === undefined
                                    ? []
                                    : [{ createdAt: daysAgo(data.staleDays), label: { name: 'stale' } }]
                        }
                    }
                }
            };
        }
    });
    const { env, logger } = createEnvironment(github, options);
    await stalePrs({
        ...env,
        staleLabel: 'stale',
        daysBeforeStale: 14,
        daysBeforeClose: 14,
        baseBranches: options.baseBranches,
        now: NOW
    });
    return { writes, logger, graphqlCalls };
}

const review = (days: number, state = 'CHANGES_REQUESTED') => ({ login: 'maintainer', state, days });

describe('stalePrs', () => {
    it('warns and adds the stale label after the stale period', async () => {
        const { writes } = await run([pr(1)], { 1: { reviews: [review(15)] } });
        expect(methods(writes)).toEqual(['issues.createComment', 'issues.addLabels']);
        expect(firstComment(writes)).toContain("If we don't hear from you in 14 days");
    });

    it('does not warn inside the stale period', async () => {
        const { writes } = await run([pr(1)], { 1: { reviews: [review(13)] } });
        expect(writes).toEqual([]);
    });

    it('counts a comment review as feedback', async () => {
        const { writes } = await run([pr(1)], { 1: { reviews: [review(15, 'COMMENTED')] } });
        expect(methods(writes)).toEqual(['issues.createComment', 'issues.addLabels']);
    });

    it('ignores a review from a user without triage access', async () => {
        const { writes } = await run([pr(1)], {
            1: { reviews: [{ login: 'passer-by', state: 'CHANGES_REQUESTED', days: 30 }] }
        });
        expect(writes).toEqual([]);
    });

    it('does not wait on the author after a later approval', async () => {
        const { writes } = await run([pr(1)], { 1: { reviews: [review(30), review(20, 'APPROVED')] } });
        expect(writes).toEqual([]);
    });

    it('does not wait on the author after a later author comment', async () => {
        const { writes } = await run([pr(1)], {
            1: { reviews: [review(30)], comments: [{ login: 'contributor', days: 20 }] }
        });
        expect(writes).toEqual([]);
    });

    it('closes the pull request after the close period', async () => {
        const { writes } = await run([pr(1, { labels: staleLabel })], { 1: { reviews: [review(30)], staleDays: 15 } });
        expect(methods(writes)).toEqual(['issues.createComment', 'pulls.update']);
        expect(firstComment(writes)).toContain("it's been 30 days since the last review");
    });

    it('waits inside the close period', async () => {
        const { writes } = await run([pr(1, { labels: staleLabel })], { 1: { reviews: [review(30)], staleDays: 13 } });
        expect(writes).toEqual([]);
    });

    it('removes the stale label when the author responds', async () => {
        const { writes } = await run([pr(1, { labels: staleLabel })], {
            1: { reviews: [review(30)], staleDays: 15, comments: [{ login: 'contributor', days: 2 }] }
        });
        expect(methods(writes)).toEqual(['issues.removeLabel']);
    });

    it('removes the stale label after a new maintainer review', async () => {
        const { writes } = await run([pr(1, { labels: staleLabel })], {
            1: { reviews: [review(30), review(5)], staleDays: 15 }
        });
        expect(methods(writes)).toEqual(['issues.removeLabel']);
    });

    it.each([
        ['a bot', { user: { login: 'dependabot[bot]', type: 'Bot' } }],
        ['a maintainer', { user: { login: 'maintainer', type: 'User' } }]
    ])('skips %s', async (_name, overrides) => {
        const { writes, graphqlCalls } = await run([pr(1, overrides)], { 1: { reviews: [review(30)] } });
        expect(writes).toEqual([]);
        expect(graphqlCalls).toEqual([]);
    });

    it('skips pull requests opened before the start date', async () => {
        const { writes, logger } = await run(
            [pr(1, { created_at: daysAgo(100) }), pr(2, { created_at: daysAgo(40) })],
            { 1: { reviews: [review(30)] }, 2: { reviews: [review(30)] } },
            { startTime: Date.parse(daysAgo(50)) }
        );
        expect(writes.map(([, params]) => params.issue_number)).toEqual([2, 2]);
        expect(logger.lines).toContain('Skip 1 pull requests opened before start-date');
    });

    it('skips pull requests into another base branch', async () => {
        const { writes } = await run([pr(1, { base: { ref: 'dev' } })], { 1: { reviews: [review(30)] } });
        expect(writes).toEqual([]);
    });

    it('covers pull requests into each listed base branch', async () => {
        const { writes, logger } = await run(
            [pr(1), pr(2, { base: { ref: 'dev' } }), pr(3, { base: { ref: 'other' } })],
            { 1: { reviews: [review(30)] }, 2: { reviews: [review(30)] }, 3: { reviews: [review(30)] } },
            { baseBranches: ['main', 'dev'] }
        );
        expect(writes.map(([, params]) => params.issue_number)).toEqual([1, 1, 2, 2]);
        expect(logger.lines).toContain('Found 1 open pull requests into dev');
    });
});
