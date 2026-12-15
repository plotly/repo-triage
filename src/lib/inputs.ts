/**
 * Parse a day count.
 *
 * @param name - Name of the input, for the error message
 * @param value - Text of the input
 * @returns The day count
 * @throws When the value is not a whole number of 0 or more
 */
export function parseDays(name: string, value: string): number {
    const days = Number(value.trim());
    if (value.trim() === '' || !Number.isInteger(days) || days < 0) {
        throw new Error(`Input ${name} must be a whole number of days. The value is ${JSON.stringify(value)}.`);
    }
    return days;
}

/**
 * Parse the number of a pull request or an issue.
 *
 * @param name - Name of the input, for the error message
 * @param value - Text of the input
 * @returns The number, or `null` when the value is empty
 * @throws When the value is not a whole number of 1 or more
 */
export function parseItemNumber(name: string, value: string): number | null {
    const text = value.trim();
    if (!text) return null;
    const number = Number(text);
    if (!/^\d+$/.test(text) || !Number.isSafeInteger(number) || number < 1) {
        throw new Error(
            `Input ${name} must be a whole number of 1 or more, or empty. The value is ${JSON.stringify(value)}.`
        );
    }
    return number;
}

/**
 * Parse the start date.
 *
 * @param value - Text of the `start-date` input, for example `2026-12-15`
 * @returns The time in milliseconds since the epoch, or `null` when the value is empty
 * @throws When the value is not a date
 */
export function parseStartDate(value: string): number | null {
    const text = value.trim();
    if (!text) return null;
    const time = Date.parse(text);
    if (Number.isNaN(time)) {
        throw new Error(
            `Input start-date must be a date such as 2026-12-15, or empty. The value is ${JSON.stringify(value)}.`
        );
    }
    return time;
}

/**
 * Parse a list of names.
 *
 * @param value - Names, separated by commas or new lines
 * @returns The names without blank entries
 */
export const parseList = (value: string): string[] =>
    value
        .split(/[,\n]/)
        .map((item) => item.trim())
        .filter(Boolean);

/**
 * Parse the base branches.
 *
 * @param value - Text of the `base-branches` input, with names separated by commas or new lines
 * @param defaultBranch - Default branch of the repository
 * @returns The branch names without duplicates, or only the default branch when the value is empty
 */
export function parseBaseBranches(value: string, defaultBranch: string): string[] {
    const branches = [...new Set(parseList(value))];
    return branches.length > 0 ? branches : [defaultBranch];
}
