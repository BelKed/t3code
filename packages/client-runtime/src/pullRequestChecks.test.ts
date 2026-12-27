import type { PullRequestCheck, PullRequestDetail } from "@t3tools/contracts/pullRequest";
import { describe, expect, it } from "vite-plus/test";

import {
  pullRequestChecksState,
  resolveLatestPullRequestChecks,
  resolvePullRequestDetailChecks,
} from "./pullRequestChecks.ts";

const detail = (overrides: Partial<PullRequestDetail> = {}): PullRequestDetail =>
  ({ title: "Cache the title", state: "open", checks: [], ...overrides }) as PullRequestDetail;

describe("resolvePullRequestDetailChecks", () => {
  it("uses fresh checks for detail counts without replacing other PR fields", () => {
    const pending = (name: string): PullRequestCheck => ({
      name,
      status: "pending",
      url: null,
      description: null,
    });
    const original = detail({ checks: [pending("build"), pending("test")] });
    const checks = [pending("build"), { ...pending("test"), status: "success" as const }];
    expect(resolvePullRequestDetailChecks(original, { state: "closed", checks }, true)).toEqual({
      ...original,
      state: "closed",
      checks,
    });
    expect(resolvePullRequestDetailChecks(original, { state: "closed", checks }, false)).toBe(
      original,
    );
    expect(resolvePullRequestDetailChecks(original, null, true)).toBe(original);
    expect(resolvePullRequestDetailChecks(null, { state: "closed", checks }, true)).toBeNull();
  });

  it("keeps newer checks when an older cached detail arrives later", () => {
    const pending: PullRequestCheck = {
      name: "build",
      status: "pending",
      url: null,
      description: null,
    };
    const cached = detail({ observedAt: 1_000, checks: [pending], workflowApprovalsRequired: 1 });
    const checks = {
      state: "open" as const,
      checks: [{ ...pending, status: "success" as const }],
      observedAt: 2_000,
      workflowApprovalsRequired: 0,
    };
    const resolved = resolvePullRequestDetailChecks(cached, checks, false);
    expect(resolved?.checks).toEqual(checks.checks);
    expect(resolved?.workflowApprovalsRequired).toBe(0);
    expect(
      resolvePullRequestDetailChecks(cached, { ...checks, workflowApprovalsRequired: 2 }, false)
        ?.workflowApprovalsRequired,
    ).toBe(2);
    expect(resolved?.observedAt).toBe(1_000);
    expect(
      resolvePullRequestDetailChecks(cached, { state: checks.state, checks: checks.checks }, true)
        ?.workflowApprovalsRequired,
    ).toBe(0);
    expect(
      resolvePullRequestDetailChecks(
        cached,
        {
          state: checks.state,
          checks: [{ ...pending, status: "action-required", placeholder: true }],
        },
        true,
      )?.workflowApprovalsRequired,
    ).toBe(1);
    const refreshed = detail({ observedAt: 3_000, checks: [pending] });
    expect(resolvePullRequestDetailChecks(refreshed, checks, true)).toBe(refreshed);
  });
});

describe("pullRequestChecksState", () => {
  it("maps check rows to the rollup state", () => {
    expect(pullRequestChecksState([])).toBeNull();
    expect(pullRequestChecksState([{ status: "success" } as never])).toBe("passing");
    expect(pullRequestChecksState([{ status: "pending" } as never])).toBe("pending");
    expect(pullRequestChecksState([{ status: "action-required" } as never])).toBe("pending");
    expect(pullRequestChecksState([{ status: "failure" } as never])).toBe("failing");
    expect(
      pullRequestChecksState([{ status: "success" } as never, { status: "failure" } as never]),
    ).toBe("failing");
  });
});

describe("resolveLatestPullRequestChecks", () => {
  it("prefers a newer summary but keeps action-required rows visible", () => {
    const actionRequired = detail({
      checks: [{ name: "deploy", status: "action-required", url: null, description: null }],
    });

    // A passing summary cannot clear an action-required check the detail already shows.
    expect(resolveLatestPullRequestChecks(actionRequired, { checksState: "passing" })).toEqual({
      checksState: "pending",
      checksStale: false,
    });
    expect(resolveLatestPullRequestChecks(actionRequired, { checksState: "failing" })).toEqual({
      checksState: "failing",
      checksStale: true,
    });
    expect(resolveLatestPullRequestChecks(actionRequired, null)).toEqual({
      checksState: "pending",
      checksStale: false,
    });
    expect(
      resolveLatestPullRequestChecks(detail({ checks: [] }), { checksState: "passing" }),
    ).toEqual({
      checksState: "passing",
      checksStale: true,
    });
  });
});
