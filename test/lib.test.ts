import { describe, expect, it } from 'vitest';
import { parseDays, parseStartDate } from '../src/lib/inputs.ts';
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
});

describe('messages', () => {
    it('fills the repository placeholders in every message', () => {
        const load = createMessageLoader(REPO);
        expect(load('pr-stale-close', { user: 'x', days: 3 })).toContain("@x, it's been 3 days");
        expect(load('pr-no-linked-issue', { user: 'x' })).toContain('https://github.com/plotly/example/blob/main/');
    });
});
