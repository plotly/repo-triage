import * as core from '@actions/core';
import { checkIssue } from '../checks/check-issue.ts';
import { runAction } from '../lib/entry.ts';
import { parseItemNumber } from '../lib/inputs.ts';

await runAction((env) =>
    checkIssue({
        ...env,
        templatesPath: core.getInput('templates-path', { required: true }),
        issueNumber: parseItemNumber('issue-number', core.getInput('issue-number'))
    })
);
