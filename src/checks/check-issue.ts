import type { ActionEnvironment } from '../lib/entry.ts';
import { listRepoFiles, readRepoFile } from '../lib/repo-files.ts';
import { type GitHub, labelName, type Repo } from '../lib/types.ts';

/**
 * Collect the labels that one issue template applies.
 *
 * Reads the front matter of a Markdown template and the whole file of an issue form.
 * Accepts a `labels` value as one label, a comma-separated string, an inline list, or a block list.
 *
 * @param fileName - Name of the template file, which sets the format
 * @param content - Text of the template file
 * @returns The label names in the file
 */
export function parseTemplateLabels(fileName: string, content: string): string[] {
    let text = content.replace(/\r\n/g, '\n');
    if (fileName.endsWith('.md')) text = text.match(/^---\n([\s\S]*?)\n---/)?.[1] ?? '';

    const match = text.match(/^labels:[ \t]*(.*)\n?((?:[ \t]+-.*(?:\n|$))*)/m);
    if (!match) return [];

    const inline = (match[1] ?? '').trim();
    const items = inline
        ? inline.replace(/^\[|\]$/g, '').split(',')
        : (match[2] ?? '').split('\n').map((line) => line.replace(/^\s*-\s*/, ''));
    return items.map((item) => item.trim().replace(/^["']|["']$/g, '')).filter(Boolean);
}

/**
 * Collect the labels that the issue templates in a folder apply.
 *
 * Makes one GitHub API request for the folder and one for each template. Skips `config.yml`.
 *
 * @param github - Octokit client
 * @param repo - Repository that holds the templates
 * @param path - Path of the issue template folder
 * @returns The unique label names, in the order of first appearance
 */
export async function readTemplateLabels(github: GitHub, repo: Repo, path: string): Promise<string[]> {
    const labels = new Set<string>();
    for (const name of await listRepoFiles(github, repo, path)) {
        if (name === 'config.yml' || !/\.(md|ya?ml)$/.test(name)) continue;
        const content = await readRepoFile(github, repo, `${path}/${name}`);
        for (const label of parseTemplateLabels(name, content ?? '')) labels.add(label);
    }
    return [...labels];
}

/** Fields of the `issues` event payload that the check reads */
interface IssuePayload {
    number: number;
    user: { login: string; type: string };
    labels?: { name: string }[];
}

export interface CheckIssueOptions extends ActionEnvironment {
    templatesPath: string;
}

/**
 * Close a new issue that has no label from an issue template.
 *
 * Each issue template applies a label when a user opens an issue from it. An issue without one of those labels did not come from a template.
 * Ignores a template label that does not exist in the repository, because GitHub cannot apply it. Logs a warning for each one.
 * If no template label remains, logs a warning and leaves the issue open.
 * Skips an issue from a bot or from a user with triage access or more. Also skips an issue whose event a user with triage access or more triggered, for example by a transfer from another repository.
 *
 * @param options - Environment of the action and the template folder
 * @throws When the event has no issue
 */
export async function checkIssue({
    github,
    context,
    repo,
    logger,
    act,
    messages,
    isMaintainer,
    templatesPath
}: CheckIssueOptions): Promise<void> {
    const issue = context.payload.issue as IssuePayload | undefined;
    if (!issue) throw new Error('Run check-issue on an issues event');
    const author = issue.user.login;

    if (issue.user.type === 'Bot') {
        logger.info(`Skip: ${author} is a bot`);
        return;
    }
    if (await isMaintainer(author)) {
        logger.info(`Skip: ${author} has triage access`);
        return;
    }
    // A maintainer who transfers an issue from another repository triggers the event for an issue that the maintainer did not write
    const sender: string | undefined = context.payload.sender?.login;
    if (sender && sender !== author && (await isMaintainer(sender))) {
        logger.info(`Skip: ${sender} has triage access and triggered the event`);
        return;
    }

    const wanted = await readTemplateLabels(github, repo, templatesPath);
    const existing = new Set(
        (
            await github.paginate(github.rest.issues.listLabelsForRepo, {
                owner: repo.owner,
                repo: repo.repo,
                per_page: 100
            })
        ).map(labelName)
    );
    const missing = wanted.filter((label) => !existing.has(label));
    if (missing.length > 0) {
        logger.warning(
            `Template labels missing from the repository, so GitHub cannot apply them: ${missing.join(', ')}`
        );
    }
    const usable = wanted.filter((label) => existing.has(label));
    if (usable.length === 0) {
        // A parsing failure or a missing label must not close every new issue
        logger.warning(`Skip: found no usable template labels in ${templatesPath}`);
        return;
    }

    const labels = (issue.labels ?? []).map((label) => label.name);
    if (labels.some((label) => usable.includes(label))) {
        logger.info(`Pass: issue has a template label (${labels.join(', ')})`);
        return;
    }

    logger.info(`Issue has none of the template labels (${usable.join(', ')})`);
    const body = messages('issue-no-template', { user: author });
    await act(issue.number, 'post the issue-no-template message and close the issue', async () => {
        await github.rest.issues.createComment({
            owner: repo.owner,
            repo: repo.repo,
            issue_number: issue.number,
            body
        });
        await github.rest.issues.update({
            owner: repo.owner,
            repo: repo.repo,
            issue_number: issue.number,
            state: 'closed',
            state_reason: 'not_planned'
        });
    });
}
