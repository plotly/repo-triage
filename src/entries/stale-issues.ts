import * as core from '@actions/core';
import { staleIssues } from '../checks/stale-issues.ts';
import { runAction } from '../lib/entry.ts';
import { parseBaseBranches, parseDays } from '../lib/inputs.ts';

const days = (name: string) => parseDays(name, core.getInput(name));

await runAction((env) =>
    staleIssues({
        ...env,
        readyLabel: core.getInput('ready-label', { required: true }),
        needsInfoLabel: core.getInput('needs-info-label', { required: true }),
        daysBeforeUnassign: days('days-before-unassign'),
        daysBeforeUnready: days('days-before-unready'),
        daysBeforeNeedsInfoClose: days('days-before-needs-info-close'),
        baseBranches: parseBaseBranches(core.getInput('base-branches'), env.repo.defaultBranch)
    })
);
