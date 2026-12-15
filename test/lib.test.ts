import { describe, expect, it } from 'vitest';
import { parseClosingIssues } from '../src/lib/closing-issues.ts';
import { parseBaseBranches, parseDays, parseItemNumber, parseStartDate } from '../src/lib/inputs.ts';
import { createMessageLoader } from '../src/lib/messages.ts';
import { REPO } from './mock-github.ts';

describe('inputs', () => {
    it('parses day counts', () => {
        expect(parseDays('days', '14')).toBe(14);
        expect(parseDays('days', '0')).toBe(0);
        expect(() => parseDays('days', '-1')).toThrow('whole number of days');
        expect(() => parseDays('days', '1.5')).toThrow('whole number of days');
        expect(() => parseDays('days', '')).toThrow();
    });

    it('parses the start date', () => {
        expect(parseStartDate('')).toBeNull();
        expect(parseStartDate(' 2026-12-15 ')).toBe(Date.parse('2026-12-15'));
        expect(() => parseStartDate('soon')).toThrow('start-date');
    });

    it('parses the number of a pull request or an issue', () => {
        expect(parseItemNumber('issue-number', '')).toBeNull();
        expect(parseItemNumber('issue-number', ' 42 ')).toBe(42);
        expect(() => parseItemNumber('issue-number', '0')).toThrow('issue-number');
        expect(() => parseItemNumber('issue-number', '#42')).toThrow('whole number');
        expect(() => parseItemNumber('issue-number', '1.5')).toThrow('whole number');
        expect(() => parseItemNumber('issue-number', '1e3')).toThrow('whole number');
    });

    it('parses the base branches', () => {
        expect(parseBaseBranches('', 'main')).toEqual(['main']);
        expect(parseBaseBranches(' main, dev ', 'main')).toEqual(['main', 'dev']);
        expect(parseBaseBranches('main\ndev\nmain\n', 'main')).toEqual(['main', 'dev']);
        expect(parseBaseBranches('dev', 'main')).toEqual(['dev']);
    });
});

describe('parseClosingIssues', () => {
    const parse = (body: string) => parseClosingIssues(body, REPO);

    it.each([
        'close',
        'closes',
        'closed',
        'fix',
        'fixes',
        'fixed',
        'resolve',
        'resolves',
        'resolved',
        'CLOSES',
        'Fixes:'
    ])('reads the keyword %s', (keyword) => {
        expect(parse(`${keyword} #12`)).toEqual([12]);
    });

    it('reads the owner and repository form of the same repository', () => {
        expect(parse('Fixes plotly/example#3')).toEqual([3]);
        expect(parse('Fixes Plotly/Example#3')).toEqual([3]);
    });

    it('ignores a number outside the issue range', () => {
        expect(parse('Closes #0, closes #99999999999999999999, closes #2')).toEqual([2]);
    });

    it('reads each reference once, in order', () => {
        expect(parse('Closes #5, fixes #2. Also closes #5.')).toEqual([5, 2]);
    });

    it.each([
        ['another repository', 'Fixes plotly/other#3'],
        ['a reference without a keyword', 'See #3'],
        ['a second reference after one keyword', 'Closes #1, #3'],
        ['a keyword inside a word', 'enclose #3'],
        ['a number with letters', 'Closes #3abc'],
        ['a placeholder', 'Closes #<issue number>'],
        ['an undocumented form', 'Fixes GH-3, fixes https://github.com/plotly/example/issues/3, **Fixes** #3']
    ])('ignores %s', (_name, body) => {
        expect(parse(body).filter((number) => number === 3)).toEqual([]);
    });
});

describe('messages', () => {
    it('fills the repository placeholders in every message', () => {
        const load = createMessageLoader(REPO);
        expect(load('pr-stale-close', { user: 'x', days: 3 })).toContain("@x, it's been 3 days");
        expect(load('pr-no-linked-issue', { user: 'x' })).toContain('https://github.com/plotly/example/blob/main/');
    });
});
