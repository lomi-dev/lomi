/** Delays before authorizing this device is tried again after a failure (API restarting, offline); then it waits for focus. */
const AUTHORIZE_RETRY_MS = [2_000, 4_000, 8_000, 16_000, 30_000, 30_000];

export const authorizeRetryDelay = (failures: number): number | undefined =>
  AUTHORIZE_RETRY_MS[failures - 1];
