export const DAY_MS = 24 * 60 * 60 * 1000;

/** Get the latest of a list of times, or 0 for an empty list */
export const latest = (times: number[]): number => Math.max(0, ...times);

/**
 * Report whether an item was created before the start date.
 *
 * @param createdAt - Creation time of the item, as an ISO 8601 string
 * @param startTime - Start date in milliseconds since the epoch, or `null` for no start date
 * @returns `true` when the item is older than the start date
 */
export const isBeforeStart = (createdAt: string, startTime: number | null): boolean =>
    startTime !== null && Date.parse(createdAt) < startTime;
