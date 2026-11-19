/** Explicit permanent failures need a changed prerequisite, rather than another request. */
export function permanentModelFailure(error: unknown): boolean {
  const text = typeof error === 'string' ? error : JSON.stringify(error ?? '');
  return /\b(?:401|403|402)\b|unauthorized|authentication[_ ]error|invalid[_ -]api[_ -]key|insufficient[_ ]quota|usageLimitExceeded|subscription_sharing_usage|billing[_ ]hard[_ ]limit|contextWindowExceeded|context[_ ]length[_ ]exceeded|model[_ ]not[_ ]found|invalid_request_error|badRequest/i.test(text);
}

export const GOAL_RECOVERY_DELAYS = [15_000, 30_000, 60_000, 120_000, 300_000];
export const GOAL_CONTINUATION = 'The existing persistent goal is still active. Resume it in this same thread. First read the existing task state, journal, outstanding approvals, and external receipts. Reuse the existing background executor; do not create a second controller, replay the original request, repeat a submission, or repeat an outside action whose outcome is uncertain. A finished batch or a pending external result is not completion of the goal. Continue useful work, or report the specific prerequisite that actually blocks further progress. Respect the user\'s pause/stop, budget, permission and resource limits.';
