import type {
  PullRequestCheck,
  PullRequestChecks,
  PullRequestChecksState,
  PullRequestDetail,
  PullRequestSummary,
} from "@t3tools/contracts/pullRequest";

export function acceptedPullRequestChecksObservedAt(
  detail: Pick<PullRequestDetail, "observedAt"> | null,
  checks: Pick<PullRequestChecks, "observedAt"> | null,
  checksAreNewer: boolean,
): number | undefined {
  if (detail === null || checks === null) return undefined;
  const newer =
    detail.observedAt !== undefined && checks.observedAt !== undefined
      ? checks.observedAt >= detail.observedAt
      : checksAreNewer;
  if (!newer) return undefined;
  // A checks read may be accepted without carrying its own timestamp. Return the best known row
  // age so callers can tell "a separate checks read happened" from "no checks read arrived".
  // Use Infinity when no timestamp exists: the read is known-fresh, so summary observedAt must not win.
  return checks.observedAt ?? detail.observedAt ?? Number.POSITIVE_INFINITY;
}

export function resolvePullRequestDetailChecks(
  detail: PullRequestDetail | null,
  checks: PullRequestChecks | null,
  checksAreNewer: boolean,
): PullRequestDetail | null {
  if (detail === null || checks === null) return detail;
  const acceptedAt = acceptedPullRequestChecksObservedAt(detail, checks, checksAreNewer);
  const newer =
    acceptedAt !== undefined ||
    (checksAreNewer && !(detail.observedAt !== undefined && checks.observedAt !== undefined));
  if (!newer) return detail;
  // Older servers omit the count. Their check rows can still confirm that nothing needs approval.
  const workflowApprovalsRequired =
    checks.workflowApprovalsRequired ??
    (detail.workflowApprovalsRequired !== undefined &&
    !checks.checks.some((check) => check.status === "action-required")
      ? 0
      : detail.workflowApprovalsRequired);
  return {
    ...detail,
    state: detail.state === "merged" ? "merged" : checks.state,
    checks: checks.checks,
    ...(workflowApprovalsRequired === undefined ? {} : { workflowApprovalsRequired }),
  };
}

/** Checks still running are worth a tighter poll than a settled head. */
export function pullRequestChecksRefreshIntervalMs(
  checks: ReadonlyArray<PullRequestCheck>,
): number {
  return checks.length === 0 ||
    checks.some((check) => check.status === "pending" || check.status === "action-required")
    ? 45_000
    : 60_000;
}

export function pullRequestChecksState(
  checks: ReadonlyArray<PullRequestCheck>,
): PullRequestChecksState | null {
  if (checks.length === 0) return null;
  const statuses = new Set(checks.map((check) => check.status));
  if (statuses.has("failure") || statuses.has("cancelled")) return "failing";
  if (statuses.has("pending") || statuses.has("action-required")) return "pending";
  return statuses.has("success") ? "passing" : null;
}

/**
 * The checks state to show when a summary may be newer than the detail. `checksStale` means the
 * detail's check rows no longer describe it, so they must not be shown as current.
 */
export function resolveLatestPullRequestChecks(
  detail: Pick<PullRequestDetail, "checks" | "observedAt" | "updatedAt"> | null,
  summary:
    | (Pick<PullRequestSummary, "checksState"> &
        Partial<Pick<PullRequestSummary, "observedAt" | "updatedAt">>)
    | null,
  options?: { checksObservedAt?: number | undefined },
): { checksState: PullRequestChecksState | null; checksStale: boolean } {
  const detailChecksState = detail ? pullRequestChecksState(detail.checks) : null;
  if (detail === null) {
    return { checksState: summary?.checksState ?? null, checksStale: false };
  }
  const rowAge = options?.checksObservedAt ?? detail.observedAt;
  let latestChecksState = detailChecksState;
  if (summary?.checksState !== undefined) {
    if (summary.observedAt !== undefined) {
      if (rowAge === undefined || summary.observedAt > rowAge) {
        latestChecksState = summary.checksState;
      }
    } else {
      // A saved thread snapshot has no CI read age. Trust it only when metadata is newer than the
      // detail and no separate checks read arrived; otherwise the live rows win.
      const noSeparateChecksRead = options?.checksObservedAt === undefined;
      const summaryNewerThanDetail =
        detail.updatedAt === undefined ||
        (summary.updatedAt !== undefined &&
          Date.parse(summary.updatedAt) > Date.parse(detail.updatedAt));
      if (noSeparateChecksRead && summaryNewerThanDetail) {
        latestChecksState = summary.checksState;
      }
    }
  }
  // List rollups can omit workflows awaiting approval. Only refreshed detail can clear those.
  const checksState =
    latestChecksState !== "failing" &&
    detail.checks.some((check) => check.status === "action-required")
      ? "pending"
      : latestChecksState;
  return { checksState, checksStale: checksState !== detailChecksState };
}
