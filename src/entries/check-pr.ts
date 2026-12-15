import * as core from '@actions/core';
import { checkPr } from '../checks/check-pr.ts';
import { runAction } from '../lib/entry.ts';
import { parseBaseBranches, parseItemNumber, parseList } from '../lib/inputs.ts';

await runAction((env) =>
    checkPr({
        ...env,
        readyLabel: core.getInput('ready-label', { required: true }),
        skipLabels: parseList(core.getInput('skip-labels')),
        baseBranches: parseBaseBranches(core.getInput('base-branches'), env.repo.defaultBranch),
        pullRequestNumber: parseItemNumber('pull-request-number', core.getInput('pull-request-number'))
    })
);
