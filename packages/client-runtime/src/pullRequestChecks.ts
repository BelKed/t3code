import type {
  PullRequestCheck,
  PullRequestChecks,
  PullRequestChecksState,
  PullRequestDetail,
  PullRequestSummary,
} from "@t3tools/contracts/pullRequest";

/** The checks read whose rows replace the detail's, or null when the detail's own rows stand. */
export function acceptedPullRequestChecks<Checks extends Pick<PullRequestChecks, "observedAt">>(
  detail: Pick<PullRequestDetail, "observedAt"> | null,
  checks: Checks | null,
  checksAreNewer: boolean,
): Checks | null {
  if (detail === null || checks === null) return null;
  const newer =
    detail.observedAt !== undefined && checks.observedAt !== undefined
      ? checks.observedAt >= detail.observedAt
      : checksAreNewer;
  return newer ? checks : null;
}

export function resolvePullRequestDetailChecks(
  detail: PullRequestDetail | null,
  checks: PullRequestChecks | null,
  checksAreNewer: boolean,
): PullRequestDetail | null {
  const read = acceptedPullRequestChecks(detail, checks, checksAreNewer);
  if (detail === null || read === null) return detail;
  // Older servers omit the count. Their check rows can still confirm that nothing needs approval.
  const workflowApprovalsRequired =
    read.workflowApprovalsRequired ??
    (detail.workflowApprovalsRequired !== undefined &&
    !read.checks.some((check) => check.status === "action-required")
      ? 0
      : detail.workflowApprovalsRequired);
  return {
    ...detail,
    state: detail.state === "merged" ? "merged" : read.state,
    checks: read.checks,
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
 *
 * CI has its own age, apart from the title and draft state: a rerun does not move `updatedAt`.
 * Pass the detail as read, before a summary is laid over it, and the accepted checks read.
 */
export function resolveLatestPullRequestChecks(
  detail: Pick<PullRequestDetail, "checks" | "observedAt" | "updatedAt"> | null,
  summary: Pick<PullRequestSummary, "checksState" | "observedAt" | "updatedAt"> | null,
  checksRead: Pick<PullRequestChecks, "observedAt"> | null = null,
): { checksState: PullRequestChecksState | null; checksStale: boolean } {
  if (detail === null) {
    return { checksState: summary?.checksState ?? null, checksStale: false };
  }
  const detailChecksState = pullRequestChecksState(detail.checks);
  let latestChecksState = detailChecksState;
  if (summary?.checksState !== undefined) {
    const rowsAge = checksRead?.observedAt ?? detail.observedAt;
    // A saved thread snapshot has no CI read age, so it never outranks a separate checks read.
    const summaryIsNewer =
      summary.observedAt === undefined
        ? checksRead === null && Date.parse(summary.updatedAt) > Date.parse(detail.updatedAt)
        : rowsAge === undefined
          ? checksRead === null
          : summary.observedAt > rowsAge;
    if (summaryIsNewer) latestChecksState = summary.checksState;
  }
  // List rollups can omit workflows awaiting approval. Only refreshed detail can clear those.
  const checksState =
    latestChecksState !== "failing" &&
    detail.checks.some((check) => check.status === "action-required")
      ? "pending"
      : latestChecksState;
  return { checksState, checksStale: checksState !== detailChecksState };
}
