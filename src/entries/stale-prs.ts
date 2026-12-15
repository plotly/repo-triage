import * as core from '@actions/core';
import { stalePrs } from '../checks/stale-prs.ts';
import { runAction } from '../lib/entry.ts';
import { parseBaseBranches, parseDays } from '../lib/inputs.ts';

const days = (name: string) => parseDays(name, core.getInput(name));

await runAction((env) =>
    stalePrs({
        ...env,
        staleLabel: core.getInput('stale-label', { required: true }),
        daysBeforeStale: days('days-before-stale'),
        daysBeforeClose: days('days-before-close'),
        baseBranches: parseBaseBranches(core.getInput('base-branches'), env.repo.defaultBranch)
    })
);
