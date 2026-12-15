import { createAccessCheck } from '../src/lib/access.ts';
import type { ActionEnvironment } from '../src/lib/entry.ts';
import { createMessageLoader } from '../src/lib/messages.ts';
import { createAct } from '../src/lib/runner.ts';
import type { Context, GitHub, Repo } from '../src/lib/types.ts';

export const REPO: Repo = { owner: 'plotly', repo: 'example', defaultBranch: 'main' };

export const DAY_MS = 24 * 60 * 60 * 1000;
export const NOW = Date.parse('2026-12-01T00:00:00Z');

/** Get an ISO 8601 time a number of days before `NOW` */
export const daysAgo = (days: number) => new Date(NOW - days * DAY_MS).toISOString();

export interface MockOptions {
    /** Repository role of each collaborator. Other users are not collaborators. */
    roles?: Record<string, string>;
    /** Text of each file on the default branch, by path */
    files?: Record<string, string>;
    /** Labels that exist in the repository */
    labels?: string[];
    /** Items for `issues.listForRepo`. The mock filters them by label. */
    listedIssues?: { labels: { name: string }[] }[];
    /** Items for `pulls.list`. The mock filters them by base branch and by state, which defaults to `open`. */
    pulls?: { base: { ref: string }; state?: string }[];
    /** Response of `issues.get`, by issue number. Other numbers do not exist. */
    issues?: Record<number, unknown>;
    /** Response of `pulls.get`, by pull request number. Other numbers do not exist. */
    pullRequests?: Record<number, unknown>;
    /** Response of a GraphQL request, by the `number` variable */
    graphql?: (query: string, variables: { number: number }) => unknown;
}

/** One write request that a check made */
export type Write = [method: string, params: Record<string, unknown>];

const notFound = () => Object.assign(new Error('Not Found'), { status: 404 });

/**
 * Create a mock Octokit client that serves fixed data and records every write.
 *
 * @param options - Data that the mock serves
 * @returns The client, the list of writes, and the list of GraphQL requests
 */
export function createMockGitHub(options: MockOptions = {}) {
    const writes: Write[] = [];
    const graphqlCalls: { query: string; variables: { number: number } }[] = [];
    const files = options.files ?? {};

    const write = (method: string) => async (params: Record<string, unknown>) => {
        writes.push([method, params]);
        return { data: {} };
    };

    const github = {
        rest: {
            issues: {
                createComment: write('issues.createComment'),
                update: write('issues.update'),
                removeLabel: write('issues.removeLabel'),
                addLabels: write('issues.addLabels'),
                removeAssignees: write('issues.removeAssignees'),
                listForRepo: async ({ labels }: { labels: string }) => ({
                    data: (options.listedIssues ?? []).filter((issue) =>
                        issue.labels.some((label) => label.name === labels)
                    )
                }),
                get: async ({ issue_number }: { issue_number: number }) => {
                    const issue = options.issues?.[issue_number];
                    if (!issue) throw notFound();
                    return { data: issue };
                },
                getLabel: async ({ name }: { name: string }) => {
                    if (!options.labels?.includes(name)) throw notFound();
                    return { data: { name } };
                },
                listLabelsForRepo: async () => ({ data: (options.labels ?? []).map((name) => ({ name })) })
            },
            pulls: {
                update: write('pulls.update'),
                get: async ({ pull_number }: { pull_number: number }) => {
                    const pr = options.pullRequests?.[pull_number];
                    if (!pr) throw notFound();
                    return { data: pr };
                },
                list: async ({ base, state = 'open' }: { base: string; state?: string }) => ({
                    data: (options.pulls ?? []).filter(
                        (pr) => pr.base.ref === base && (state === 'all' || (pr.state ?? 'open') === state)
                    )
                })
            },
            repos: {
                getCollaboratorPermissionLevel: async ({ username }: { username: string }) => {
                    const role = options.roles?.[username];
                    if (!role) throw notFound();
                    return { data: { role_name: role } };
                },
                getContent: async ({ path }: { path: string }) => {
                    const text = files[path];
                    if (text !== undefined) {
                        return { data: { type: 'file', content: Buffer.from(text).toString('base64') } };
                    }
                    const entries = Object.keys(files)
                        .filter((file) => file.startsWith(`${path}/`) && !file.slice(path.length + 1).includes('/'))
                        .map((file) => ({ type: 'file', name: file.slice(path.length + 1) }));
                    if (entries.length === 0) throw notFound();
                    return { data: entries };
                }
            }
        },
        graphql: async (query: string, variables: { number: number }) => {
            graphqlCalls.push({ query, variables });
            return options.graphql?.(query, variables);
        },
        paginate: async (
            method: (params: Record<string, unknown>) => Promise<{ data: unknown[] }>,
            params: Record<string, unknown>,
            map?: (response: { data: unknown[] }, done: () => void) => unknown[]
        ) => {
            // The mock serves one page, so `done` has nothing to stop
            const response = await method(params);
            return map ? map(response, () => {}) : response.data;
        }
    };

    return { github: github as unknown as GitHub, writes, graphqlCalls };
}

/** Logger that keeps every line */
export function createLogger() {
    const lines: string[] = [];
    return {
        lines,
        info: (message: string) => lines.push(message),
        warning: (message: string) => lines.push(`Warning: ${message}`)
    };
}

export interface EnvironmentOptions {
    payload?: Record<string, unknown>;
    dryRun?: boolean;
    startTime?: number | null;
}

/**
 * Create the environment of an action around a mock client.
 *
 * @param github - Mock client from `createMockGitHub`
 * @param options - Event payload, dry run, and start date
 * @returns The environment and its logger
 */
export function createEnvironment(github: GitHub, options: EnvironmentOptions = {}) {
    const logger = createLogger();
    const env: ActionEnvironment = {
        github,
        context: { payload: options.payload ?? {}, repo: { owner: REPO.owner, repo: REPO.repo } } as unknown as Context,
        repo: REPO,
        logger,
        act: createAct(logger, options.dryRun ?? false),
        messages: createMessageLoader(REPO),
        isMaintainer: createAccessCheck(github, REPO),
        startTime: options.startTime ?? null
    };
    return { env, logger };
}

/** Get the methods of the writes, in order */
export const methods = (writes: Write[]) => writes.map(([method]) => method);

/** Get the body of the first comment */
export const firstComment = (writes: Write[]) =>
    writes.find(([method]) => method === 'issues.createComment')?.[1].body as string | undefined;
