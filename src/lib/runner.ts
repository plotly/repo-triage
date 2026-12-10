import type { Logger } from './types.ts';

/**
 * Function that logs one change and makes it, or only logs it in a dry run.
 *
 * @param item - Number of the issue or pull request
 * @param description - What the change does, for the log
 * @param action - Function that makes the change
 */
export type Act = (item: number, description: string, action: () => Promise<unknown>) => Promise<void>;

/**
 * Create the function that makes each change of a check.
 *
 * @param logger - Logger for each change
 * @param dryRun - If `true`, log each change and make none
 * @returns The function
 */
export function createAct(logger: Logger, dryRun: boolean): Act {
    return async (item, description, action) => {
        if (dryRun) {
            logger.info(`Dry run: #${item}: ${description}`);
            return;
        }
        logger.info(`#${item}: ${description}`);
        await action();
    };
}
