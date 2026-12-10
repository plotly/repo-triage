import issueNeedsInfoClose from '../../messages/issue-needs-info-close.md';
import issueNoTemplate from '../../messages/issue-no-template.md';
import issueReadyRemoved from '../../messages/issue-ready-removed.md';
import issueUnassigned from '../../messages/issue-unassigned.md';
import prIssueAssignedToOther from '../../messages/pr-issue-assigned-to-other.md';
import prIssueClosed from '../../messages/pr-issue-closed.md';
import prIssueNotReady from '../../messages/pr-issue-not-ready.md';
import prNoLinkedIssue from '../../messages/pr-no-linked-issue.md';
import prStaleClose from '../../messages/pr-stale-close.md';
import prStaleWarning from '../../messages/pr-stale-warning.md';
import type { Repo } from './types.ts';

/** Text of each message, bundled into the action */
export const MESSAGES = {
    'issue-needs-info-close': issueNeedsInfoClose,
    'issue-no-template': issueNoTemplate,
    'issue-ready-removed': issueReadyRemoved,
    'issue-unassigned': issueUnassigned,
    'pr-issue-assigned-to-other': prIssueAssignedToOther,
    'pr-issue-closed': prIssueClosed,
    'pr-issue-not-ready': prIssueNotReady,
    'pr-no-linked-issue': prNoLinkedIssue,
    'pr-stale-close': prStaleClose,
    'pr-stale-warning': prStaleWarning
};

export type MessageName = keyof typeof MESSAGES;

/** Values for the placeholders of a message */
export type MessageValues = Record<string, string | number>;

/** Function that gets the text of a message with its placeholders filled */
export type MessageLoader = (name: MessageName, values?: MessageValues) => string;

/**
 * Replace each `{name}` placeholder that has a value.
 *
 * @param text - Message text
 * @param values - Map of placeholder name to text
 * @returns The text, with unknown placeholders left as they are
 */
export const fillPlaceholders = (text: string, values: MessageValues): string =>
    text.replace(/\{(\w+)\}/g, (match, key: string) => (key in values ? String(values[key]) : match));

/**
 * Create a message loader for a repository.
 *
 * Fills the `{repository}` and `{default_branch}` placeholders in every message.
 *
 * @param repo - Repository that the messages link to
 * @returns The loader
 */
export function createMessageLoader(repo: Repo): MessageLoader {
    const repoValues = { repository: `${repo.owner}/${repo.repo}`, default_branch: repo.defaultBranch };
    return (name, values = {}) => fillPlaceholders(MESSAGES[name], { ...repoValues, ...values });
}
