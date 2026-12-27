import type { PullRequestCheck, PullRequestDetail } from "@t3tools/contracts/pullRequest";
import { describe, expect, it } from "vite-plus/test";

import {
  pullRequestChecksState,
  resolveLatestPullRequestChecks,
  resolvePullRequestDetailChecks,
} from "./pullRequestChecks.ts";

const detail = (overrides: Partial<PullRequestDetail> = {}): PullRequestDetail =>
  ({
    title: "Cache the title",
    state: "open",
    checks: [],
    updatedAt: "2026-05-13T12:00:00Z",
    observedAt: 100,
    ...overrides,
  }) as PullRequestDetail;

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
  const rows = (status: PullRequestCheck["status"]) =>
    detail({ checks: [{ name: "build", status, url: null, description: null }] });
  const listRead = (checksState: "passing" | "failing" | "pending", observedAt: number) => ({
    checksState,
    observedAt,
    updatedAt: "2026-05-13T12:00:00Z",
  });
  /** A thread link's snapshot: the host's date, but no read time. */
  const saved = (updatedAt = "2026-05-13T12:01:00Z") => ({
    checksState: "passing" as const,
    updatedAt,
  });

  it.each([
    {
      name: "checks read after the list beat its older pending",
      status: "failure",
      summary: listRead("pending", 200),
      read: 300,
      expected: "failing",
      stale: false,
    },
    {
      name: "a list read after the checks beats their rows",
      status: "failure",
      summary: listRead("passing", 300),
      read: 200,
      expected: "passing",
      stale: true,
    },
    {
      name: "a list read before the rows loses, whatever the host's date",
      status: "failure",
      summary: { ...listRead("passing", 50), updatedAt: "2026-05-13T12:01:00Z" },
      read: null,
      expected: "failing",
      stale: false,
    },
    {
      name: "a later saved snapshot wins without a separate checks read",
      status: "failure",
      summary: saved(),
      read: null,
      expected: "passing",
      stale: true,
    },
    {
      name: "a later saved snapshot loses to a separate checks read",
      status: "failure",
      summary: saved(),
      read: 300,
      expected: "failing",
      stale: false,
    },
    {
      name: "a saved snapshot dated like the detail loses",
      status: "failure",
      summary: saved("2026-05-13T12:00:00Z"),
      read: null,
      expected: "failing",
      stale: false,
    },
    {
      name: "a newer passing summary cannot clear action-required rows",
      status: "action-required",
      summary: listRead("passing", 300),
      read: null,
      expected: "pending",
      stale: false,
    },
    {
      name: "a newer failing summary replaces action-required rows",
      status: "action-required",
      summary: listRead("failing", 300),
      read: null,
      expected: "failing",
      stale: true,
    },
  ] as const)("$name", ({ status, summary, read, expected, stale }) => {
    expect(
      resolveLatestPullRequestChecks(
        rows(status),
        summary,
        read === null ? null : { observedAt: read },
      ),
    ).toEqual({ checksState: expected, checksStale: stale });
  });

  it("falls back to whichever of the detail and the summary there is", () => {
    expect(resolveLatestPullRequestChecks(rows("action-required"), null)).toEqual({
      checksState: "pending",
      checksStale: false,
    });
    expect(resolveLatestPullRequestChecks(null, saved())).toEqual({
      checksState: "passing",
      checksStale: false,
    });
  });
});
