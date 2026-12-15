import { describe, expect, it } from 'vitest';
import { checkIssue, parseTemplateLabels } from '../src/checks/check-issue.ts';
import { createEnvironment, createMockGitHub, firstComment, type MockOptions, methods } from './mock-github.ts';

const TEMPLATES: Record<string, string> = {
    '.github/ISSUE_TEMPLATE/1_bug.yml': 'name: Bug\nlabels: bug\nbody: []\n',
    '.github/ISSUE_TEMPLATE/2_feature.md': '---\nname: Feature\nlabels: [feature]\n---\nBody\n',
    '.github/ISSUE_TEMPLATE/config.yml': 'blank_issues_enabled: false\nlabels: not-a-template\n'
};

async function run({
    labels = [],
    author = 'drive-by',
    sender = author,
    mock = {}
}: {
    labels?: string[];
    author?: string;
    sender?: string;
    mock?: MockOptions;
} = {}) {
    const { github, writes } = createMockGitHub({
        roles: { maintainer: 'triage' },
        files: TEMPLATES,
        labels: ['bug', 'feature', 'not-a-template'],
        ...mock
    });
    const { env, logger } = createEnvironment(github, {
        payload: {
            action: 'opened',
            issue: {
                number: 9,
                user: { login: author, type: author.endsWith('[bot]') ? 'Bot' : 'User' },
                labels: labels.map((name) => ({ name }))
            },
            sender: { login: sender }
        }
    });
    await checkIssue({ ...env, templatesPath: '.github/ISSUE_TEMPLATE' });
    return { writes, logger };
}

describe('parseTemplateLabels', () => {
    it.each([
        ['one label', 'issue.yml', 'labels: bug', ['bug']],
        ['a comma-separated string', 'issue.yml', 'labels: bug, "needs triage"', ['bug', 'needs triage']],
        ['an inline list', 'issue.yml', "labels: ['bug', feature]", ['bug', 'feature']],
        ['a block list', 'issue.yml', 'name: x\nlabels:\n  - bug\n  - feature\nbody: []', ['bug', 'feature']],
        ['Markdown front matter', 'issue.md', '---\nlabels: bug\n---\nlabels: ignored', ['bug']],
        ['Markdown without front matter', 'issue.md', 'labels: bug', []],
        ['no labels', 'issue.yml', 'name: x', []]
    ])('reads %s', (_name, file, text, expected) => {
        expect(parseTemplateLabels(file, text)).toEqual(expected);
    });
});

describe('checkIssue', () => {
    it('passes an issue with a template label', async () => {
        const { writes } = await run({ labels: ['feature'] });
        expect(writes).toEqual([]);
    });

    it('closes an issue without a template label', async () => {
        const { writes } = await run({ labels: ['not-a-template'] });
        expect(methods(writes)).toEqual(['issues.createComment', 'issues.update']);
        expect(writes[1]?.[1]).toMatchObject({ state: 'closed', state_reason: 'not_planned' });
        expect(firstComment(writes)).toContain('https://github.com/plotly/example/issues/new/choose');
    });

    it.each([
        ['a bot', { author: 'renovate[bot]' }],
        ['a maintainer', { author: 'maintainer' }],
        ['an issue that a maintainer transferred', { sender: 'maintainer' }]
    ])('skips %s', async (_name, options) => {
        const { writes } = await run(options);
        expect(writes).toEqual([]);
    });

    it('ignores template labels that do not exist and warns', async () => {
        const { writes, logger } = await run({ mock: { labels: ['bug'] } });
        expect(methods(writes)).toEqual(['issues.createComment', 'issues.update']);
        expect(logger.lines).toContain(
            'Warning: Template labels missing from the repository, so GitHub cannot apply them: feature'
        );
    });

    describe('manual run', () => {
        const restIssue = (overrides: Record<string, unknown> = {}) => ({
            number: 9,
            state: 'open',
            user: { login: 'drive-by', type: 'User' },
            labels: [{ name: 'not-a-template' }],
            ...overrides
        });

        async function runManual(issue: Record<string, unknown>) {
            const { github, writes } = createMockGitHub({
                roles: { maintainer: 'triage' },
                files: TEMPLATES,
                labels: ['bug', 'feature'],
                issues: { 9: issue }
            });
            // The maintainer who starts the run is the sender of the workflow_dispatch event
            const { env, logger } = createEnvironment(github, { payload: { sender: { login: 'maintainer' } } });
            await checkIssue({ ...env, templatesPath: '.github/ISSUE_TEMPLATE', issueNumber: 9 });
            return { writes, logger };
        }

        it('closes the issue of the number when a maintainer starts the run', async () => {
            const { writes } = await runManual(restIssue());
            expect(methods(writes)).toEqual(['issues.createComment', 'issues.update']);
            expect(writes[0]?.[1]).toMatchObject({ issue_number: 9 });
        });

        it('passes the issue of the number when it has a template label', async () => {
            const { writes } = await runManual(restIssue({ labels: [{ name: 'bug' }] }));
            expect(writes).toEqual([]);
        });

        it('skips the issue of the number when it is closed', async () => {
            const { writes, logger } = await runManual(restIssue({ state: 'closed' }));
            expect(writes).toEqual([]);
            expect(logger.lines).toContain('Skip: issue is not open');
        });

        it.each([
            ['a bot', { user: { login: 'renovate[bot]', type: 'Bot' } }],
            ['a maintainer', { user: { login: 'maintainer', type: 'User' } }]
        ])('skips the issue of the number from %s', async (_name, overrides) => {
            const { writes } = await runManual(restIssue(overrides));
            expect(writes).toEqual([]);
        });

        it('fails when the number is a pull request', async () => {
            await expect(runManual(restIssue({ pull_request: {} }))).rejects.toThrow('#9 is a pull request');
        });

        it('fails when the event has no issue and no number is set', async () => {
            const { github } = createMockGitHub();
            const { env } = createEnvironment(github, { payload: {} });
            await expect(checkIssue({ ...env, templatesPath: '.github/ISSUE_TEMPLATE' })).rejects.toThrow(
                'set issue-number'
            );
        });
    });

    it('leaves the issue open when no template label exists', async () => {
        const { writes, logger } = await run({ mock: { labels: [] } });
        expect(writes).toEqual([]);
        expect(logger.lines.at(-1)).toBe('Warning: Skip: found no usable template labels in .github/ISSUE_TEMPLATE');
    });
});
