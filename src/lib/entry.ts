import * as core from '@actions/core';
import { context, getOctokit } from '@actions/github';
import { type AccessCheck, createAccessCheck } from './access.ts';
import { parseStartDate } from './inputs.ts';
import { createMessageLoader, type MessageLoader } from './messages.ts';
import { type Act, createAct } from './runner.ts';
import type { Context, GitHub, Logger, Repo } from './types.ts';

/** Everything that a check needs from the workflow */
export interface ActionEnvironment {
    github: GitHub;
    context: Context;
    repo: Repo;
    logger: Logger;
    act: Act;
    messages: MessageLoader;
    isMaintainer: AccessCheck;
    startTime: number | null;
}

async function getRepo(github: GitHub): Promise<Repo> {
    const { owner, repo } = context.repo;
    // A scheduled event can arrive without the repository in its payload
    const defaultBranch: string =
        context.payload.repository?.default_branch ??
        (await github.rest.repos.get({ owner, repo })).data.default_branch;
    return { owner, repo, defaultBranch };
}

/**
 * Read the shared inputs and run a check.
 *
 * Reads `github-token`, `dry-run`, and, when the action declares it, `start-date`.
 * Logs the number of changes at the end. Marks the step as failed when the check throws.
 *
 * @param check - Function that runs the check
 */
export async function runAction(check: (env: ActionEnvironment) => Promise<void>): Promise<void> {
    try {
        const github = getOctokit(core.getInput('github-token', { required: true }));
        const repo = await getRepo(github);
        const dryRun = core.getBooleanInput('dry-run');
        if (dryRun) core.info('Dry run: the action logs each change and makes none');

        const makeChange = createAct(core, dryRun);
        let changes = 0;
        await check({
            github,
            context,
            repo,
            logger: core,
            act: (item, description, action) => {
                changes++;
                return makeChange(item, description, action);
            },
            messages: createMessageLoader(repo),
            isMaintainer: createAccessCheck(github, repo),
            startTime: parseStartDate(core.getInput('start-date'))
        });
        // A run with no changes otherwise logs nothing, which looks the same as a run that found nothing to check
        core.info(
            `${dryRun ? 'Dry run finished' : 'Finished'} with ${changes} ${changes === 1 ? 'change' : 'changes'}`
        );
    } catch (error) {
        core.setFailed(error instanceof Error ? error.message : String(error));
    }
}
