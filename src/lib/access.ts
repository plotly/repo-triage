import { type GitHub, isNotFound, type Repo } from './types.ts';

const TRIAGE_ROLES = ['admin', 'maintain', 'write', 'triage'];

/** Function that reports whether a user has triage access or more */
export type AccessCheck = (login: string | null | undefined) => Promise<boolean>;

/**
 * Report whether a user has triage access or more to the repository.
 *
 * Makes one GitHub API request.
 *
 * @param github - Octokit client
 * @param repo - Repository to test against
 * @param username - Login of the user to test
 * @returns `true` for the triage, write, maintain, and admin roles
 */
export async function hasTriageAccess(github: GitHub, repo: Repo, username: string): Promise<boolean> {
    try {
        const { data } = await github.rest.repos.getCollaboratorPermissionLevel({
            owner: repo.owner,
            repo: repo.repo,
            username
        });
        return TRIAGE_ROLES.includes(data.role_name);
    } catch (error) {
        // The API returns 404 for a user who is not a collaborator
        if (isNotFound(error)) return false;
        throw error;
    }
}

/**
 * Create an access check that asks GitHub once for each user.
 *
 * @param github - Octokit client
 * @param repo - Repository to test against
 * @returns A check that gives `false` for a missing login, for example a deleted account
 */
export function createAccessCheck(github: GitHub, repo: Repo): AccessCheck {
    const cache = new Map<string, Promise<boolean>>();
    return (login) => {
        if (!login) return Promise.resolve(false);
        let result = cache.get(login);
        if (!result) {
            result = hasTriageAccess(github, repo, login);
            cache.set(login, result);
        }
        return result;
    };
}
