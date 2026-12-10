import { type GitHub, isNotFound, type Repo } from './types.ts';

/**
 * Read a text file from the default branch of the repository.
 *
 * Makes one GitHub API request. Reads through the API, so the workflow needs no checkout.
 *
 * @param github - Octokit client
 * @param repo - Repository to read from
 * @param path - Path of the file in the repository
 * @returns The file text, or `null` when the path does not exist or is not a file
 */
export async function readRepoFile(github: GitHub, repo: Repo, path: string): Promise<string | null> {
    try {
        const { data } = await github.rest.repos.getContent({
            owner: repo.owner,
            repo: repo.repo,
            path,
            ref: repo.defaultBranch
        });
        if (Array.isArray(data) || data.type !== 'file' || !('content' in data)) return null;
        return Buffer.from(data.content, 'base64').toString('utf8');
    } catch (error) {
        if (isNotFound(error)) return null;
        throw error;
    }
}

/**
 * List the files in a folder on the default branch of the repository.
 *
 * Makes one GitHub API request. Does not list subfolders or their files.
 *
 * @param github - Octokit client
 * @param repo - Repository to read from
 * @param path - Path of the folder in the repository
 * @returns The file names, sorted, or an empty list when the folder does not exist
 */
export async function listRepoFiles(github: GitHub, repo: Repo, path: string): Promise<string[]> {
    try {
        const { data } = await github.rest.repos.getContent({
            owner: repo.owner,
            repo: repo.repo,
            path,
            ref: repo.defaultBranch
        });
        if (!Array.isArray(data)) return [];
        return data
            .filter((entry) => entry.type === 'file')
            .map((entry) => entry.name)
            .sort();
    } catch (error) {
        if (isNotFound(error)) return [];
        throw error;
    }
}
