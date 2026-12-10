import type { context, getOctokit } from '@actions/github';

/** Octokit client from `getOctokit` */
export type GitHub = ReturnType<typeof getOctokit>;

/** Workflow context from `@actions/github` */
export type Context = typeof context;

/** Log output of a check */
export interface Logger {
    info(message: string): void;
    warning(message: string): void;
}

/** Repository that a check acts on */
export interface Repo {
    owner: string;
    repo: string;
    defaultBranch: string;
}

/** Label in a REST API response, which can be a plain name or an object */
export type ApiLabel = string | { name?: string };

/** Get the name of a label from a REST API response */
export const labelName = (label: ApiLabel): string => (typeof label === 'string' ? label : (label.name ?? ''));

/** Report whether an error from Octokit is a 404 response */
export const isNotFound = (error: unknown): boolean => (error as { status?: number } | null)?.status === 404;
