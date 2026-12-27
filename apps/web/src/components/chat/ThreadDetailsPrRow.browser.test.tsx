import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { PullRequestCheck, PullRequestSummary } from "@t3tools/contracts/pullRequest";
import { SourceControlProviderKind } from "@t3tools/contracts/sourceControl";
import { DraftId } from "~/composerDraftStore";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";

const state = vi.hoisted(() => ({
  title: "Test PR",
  issuesSupported: false,
  isDraft: false,
  unresolvedThreadsBlockMerge: false,
  headSha: "shown-head",
  status: "success" as PullRequestCheck["status"],
  extraStatus: null as PullRequestCheck["status"] | null,
  mergeMethods: ["merge"] as Array<"merge" | "squash" | "rebase">,
  perform: vi.fn(),
  newThread: vi.fn(),
  prepareThread: vi.fn(),
  checkoutError: null as Error | null,
  addToast: vi.fn(),
  updateToast: vi.fn(),
  projects: [] as unknown[],
  pullRequests: [] as unknown[],
  projectMergeMethods: {} as Record<string, "merge" | "squash" | "rebase">,
  summary: null as PullRequestSummary | null,
  checksSupported: true,
  panelData: new Map<string, object>(),
  // Queries read through `useEnvironmentQuery`, and checks answers that reached only one query.
  queried: new Set<unknown>(),
  answered: new Map<unknown, PullRequestCheck["status"]>(),
}));

vi.mock(import("~/state/use-atom-command"), () => ({
  useAtomCommand: (() => state.perform) as never,
}));

vi.mock(import("~/state/entities"), async (importOriginal) => ({
  ...(await importOriginal()),
  // Rows render a pull request only with a project, so this does not reach tests that pass none.
  useServerConfigs: (() =>
    new Map([
      [
        EnvironmentId.make("environment"),
        {
          environment: {
            capabilities: {
              pullRequests: true,
              pullRequestChecks: state.checksSupported,
              issues: state.issuesSupported,
            },
          },
        },
      ],
    ])) as never,
  useServerConfigEnvironmentIds: () => new Set([EnvironmentId.make("environment")]),
  useProjects: (() => state.projects) as never,
  useQuietThreadShell: ((ref: unknown) =>
    ref === null ? null : { branch: null, pullRequests: state.pullRequests }) as never,
}));
vi.mock(import("~/state/issues"), () => ({ useLinkedIssueDetail: () => null }));
vi.mock(import("~/state/pullRequests"), async (importOriginal) => ({
  ...(await importOriginal()),
  useSharedPullRequestSummary: () => state.summary,
}));

const queryData = (atom: unknown) => ({
  projectId: ProjectId.make("project"),
  workspaceRoot: "/workspace",
  url: "https://github.com/owner/repo/pull/1",
  number: 1,
  title: state.title,
  state: "open",
  isDraft: state.isDraft,
  unresolvedThreadsBlockMerge: state.unresolvedThreadsBlockMerge,
  headSha: state.headSha,
  updatedAt: "2026-11-18T12:00:00.000Z",
  observedAt: 100,
  mergeability: "mergeable",
  headBranch: "feature",
  baseBranch: "main",
  changedFiles: 1,
  additions: 1,
  deletions: 0,
  checks: [
    state.answered.get(atom) ?? state.status,
    ...(state.extraStatus ? [state.extraStatus] : []),
  ].map((status) => ({
    name: `CI-${status}`,
    status,
    description: null,
    url: null,
  })),
  capabilities: { actions: ["merge", "ready"], mergeMethods: state.mergeMethods },
  viewerPermissions: { actions: ["merge", "ready"] },
  mergeCapabilities: {
    merge: state.mergeMethods.includes("merge"),
    squash: state.mergeMethods.includes("squash"),
    rebase: state.mergeMethods.includes("rebase"),
  },
});
// One object per content: the panel's hook compares reads by identity.
const readData = (atom: unknown) => {
  state.queried.add(atom);
  const data = {
    ...queryData(atom),
    code: { additions: 1, deletions: 0 },
    tests: { additions: 0, deletions: 0 },
    mocks: { additions: 0, deletions: 0 },
    generated: { additions: 0, deletions: 0 },
    docs: { additions: 7, deletions: 3 },
  };
  const key = JSON.stringify(data);
  if (!state.panelData.has(key)) state.panelData.set(key, data);
  return state.panelData.get(key)!;
};
vi.mock(import("~/state/query"), async (importOriginal) => ({
  ...(await importOriginal()),
  useEnvironmentQuerySelector: ((atom: unknown, select: (result: unknown) => unknown) =>
    select(atom === null ? AsyncResult.initial() : AsyncResult.success(queryData(atom)))) as never,
  useEnvironmentQueryIsNewer: () => true,
  useEnvironmentQueryRefresh: () => ({ refresh: vi.fn(), isPending: () => false }),
  useEnvironmentQuery: ((atom: unknown) => ({
    data: atom === null ? null : readData(atom),
    dataUpdatedAt: 0,
    isPending: false,
    isSuccess: atom !== null,
    refresh: vi.fn(),
  })) as never,
}));
vi.mock(import("../pullRequest/usePullRequestActions"), async (importOriginal) => ({
  ...(await importOriginal()),
  usePullRequestDefaultMergeMethodResolver: ((_environmentId: unknown, projectId: unknown) => () =>
    state.projectMergeMethods[String(projectId)]) as never,
}));

vi.mock(import("~/hooks/useHandleNewThread"), async (original) => ({
  ...(await original()),
  useNewThreadHandler: (() => state.newThread) as never,
}));
vi.mock(import("~/state/sourceControlActions"), async (original) => ({
  ...(await original()),
  usePreparePullRequestThreadAction: (() => ({
    run: state.prepareThread,
    isAllowed: true,
    error: state.checkoutError,
  })) as never,
}));
vi.mock(import("../ui/toast"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    toastManager: {
      ...actual.toastManager,
      add: state.addToast,
      update: state.updateToast,
    } as never,
  };
});

import { act, render as renderUi } from "../../../test/render";
import { useComposerDraftStore } from "~/composerDraftStore";
import { removeThreadDetailsExpanded } from "~/threadDetailsExpandedStore";
import { useUiStateStore } from "~/uiStateStore";
import { ThreadDetailsPrRow } from "./ThreadDetailsPrRow";
import { ThreadDetailsThreadPrRows } from "./ThreadDetailsPrRows";
import { usePullRequestDetail } from "../pullRequest/usePullRequestDetail";

const threadRef: ScopedThreadRef = {
  environmentId: EnvironmentId.make("environment"),
  threadId: ThreadId.make("thread"),
};
const scratchProject = {
  id: ProjectId.make("scratch"),
  environmentId: EnvironmentId.make("environment"),
  title: "No project",
  workspaceRoot: "/home/user/.t3/scratch",
  scripts: [],
};
const repositoryProject = {
  id: ProjectId.make("repository"),
  environmentId: EnvironmentId.make("environment"),
  title: "repo",
  workspaceRoot: "/work/repo",
  defaultModelSelection: null,
  createdAt: "2026-11-18T00:00:00.000Z",
  updatedAt: "2026-11-18T00:00:00.000Z",
  scripts: [],
  repositoryIdentity: {
    canonicalKey: "github.com/owner/repo",
    locator: {
      source: "git-remote",
      remoteName: "origin",
      remoteUrl: "https://github.com/owner/repo.git",
    },
    provider: SourceControlProviderKind.make("github"),
    owner: "owner",
    name: "repo",
    displayName: "owner/repo",
  },
} satisfies EnvironmentProject;

const clickButton = async (scope: ParentNode, label: string) =>
  await act(async () => {
    [...scope.querySelectorAll("button")]
      .find((button) => button.textContent?.trim() === label)!
      .click();
  });

it("merges with the last selected merge method", async () => {
  await using screen = await setup();
  const { container } = screen;
  state.mergeMethods = ["merge", "squash"];
  useUiStateStore.getState().setPullRequestMergeMethod("squash");
  const rerender = () =>
    act(async () => {
      await screen.rerender(
        <ThreadDetailsPrRow
          environmentId={EnvironmentId.make("environment")}
          pr={null}
          number={1}
          status={null}
          project={repositoryProject}
          label="Test PR"
          onOpen={vi.fn()}
        />,
      );
    });
  await rerender();
  const clickMerge = async (scope: ParentNode) =>
    await act(async () => {
      [...scope.querySelectorAll("button")]
        .find((button) => button.textContent?.trim() === "Merge")!
        .click();
    });
  await clickMerge(container);
  const dialog = document.querySelector('[role="alertdialog"]')!;
  expect(dialog.textContent).toContain("using squash");
  // A push that a background refresh picks up while the confirmation is open.
  state.headSha = "pushed-head";
  await rerender();
  await clickMerge(dialog);
  expect(state.perform).toHaveBeenCalledWith(
    expect.objectContaining({
      input: expect.objectContaining({
        action: "merge",
        mergeMethod: "squash",
        expectedHeadSha: "shown-head",
      }),
    }),
  );
});

it("names the unresolved threads that block a merge instead of asking to confirm it", async () => {
  await using screen = await setup();
  state.unresolvedThreadsBlockMerge = true;
  await act(async () => {
    await screen.rerender(
      <ThreadDetailsPrRow
        environmentId={EnvironmentId.make("environment")}
        pr={null}
        number={1}
        status={null}
        project={repositoryProject}
        label="Test PR"
        onOpen={vi.fn()}
      />,
    );
  });
  await expect
    .element(screen.getByRole("button", { name: "Merge" }))
    .toHaveAccessibleDescription("Resolve all threads before merging");
  await clickButton(screen.container, "Merge");
  expect(document.querySelector('[role="alertdialog"]')).toBeNull();
});

async function setup() {
  state.perform.mockReset().mockResolvedValue({ _tag: "Success", value: undefined });
  state.checkoutError = null;
  state.newThread.mockReset().mockResolvedValue({
    draftId: DraftId.make("new-draft"),
    threadId: ThreadId.make("new-thread"),
  });
  state.prepareThread.mockReset();
  state.addToast.mockReset().mockReturnValue("checkout-toast");
  state.updateToast.mockReset();

  state.issuesSupported = false;
  state.title = "Test PR";
  state.headSha = "shown-head";
  state.isDraft = false;
  state.unresolvedThreadsBlockMerge = false;
  state.status = "success";
  state.extraStatus = null;
  state.mergeMethods = ["merge"];
  state.projects = [];
  state.pullRequests = [];
  state.projectMergeMethods = {};
  state.summary = null;
  state.checksSupported = true;
  state.queried.clear();
  state.answered.clear();
  useComposerDraftStore.getState().clearComposerContent(threadRef);
  removeThreadDetailsExpanded(threadRef);
  useUiStateStore.getState().setPullRequestMergeMethod("merge");
  return renderUi(null);
}

it("adds the failing checks to a given composer instead of opening a new thread", async () => {
  await using screen = await setup();
  state.status = "failure";
  await act(async () => {
    await screen.rerender(
      <ThreadDetailsPrRow
        environmentId={EnvironmentId.make("environment")}
        pr={null}
        number={1}
        status={null}
        project={repositoryProject}
        label="Test PR"
        onOpen={vi.fn()}
        composerTarget={threadRef}
      />,
    );
  });
  await clickButton(screen.container, "Fix");
  expect(state.newThread).not.toHaveBeenCalled();
  expect(state.prepareThread).not.toHaveBeenCalled();
  expect(useComposerDraftStore.getState().getComposerDraft(threadRef)?.prompt).toContain(
    "https://github.com/owner/repo/pull/1",
  );
});

const repositoryClone = {
  ...repositoryProject,
  id: ProjectId.make("clone"),
  workspaceRoot: "/work/clone",
};

it.each([
  {
    name: "the thread's own project when it holds the repository too",
    thread: repositoryClone,
    repository: "owner/repo",
    expected: "merge",
  },
])("merges a linked pull request with $name", async ({ thread, repository, expected }) => {
  await using screen = await setup();
  state.mergeMethods = ["merge", "squash", "rebase"];
  state.projects = [scratchProject, repositoryProject, repositoryClone];
  state.projectMergeMethods = { scratch: "squash", repository: "rebase", clone: "merge" };
  useUiStateStore.getState().setPullRequestMergeMethod("squash");
  state.pullRequests = [
    {
      host: "github.com",
      repository,
      number: 1,
      url: `https://github.com/${repository}/pull/1`,
      source: "manual",
      linkedAt: "2026-10-30T00:00:00.000Z",
      snapshot: null,
      stack: null,
    },
  ];
  await act(async () => {
    await screen.rerender(
      <ThreadDetailsThreadPrRows threadRef={threadRef} project={thread as never} />,
    );
  });
  await clickButton(screen.container, "Merge");
  expect(document.querySelector('[role="alertdialog"]')!.textContent).toContain(
    `using ${expected}`,
  );
});

const summary = (overrides: Partial<PullRequestSummary>): PullRequestSummary => ({
  provider: SourceControlProviderKind.make("github"),
  projectId: repositoryProject.id,
  repository: "owner/repo",
  number: 1,
  title: "Test PR",
  url: "https://github.com/owner/repo/pull/1",
  state: "open",
  isDraft: false,
  headBranch: "feature",
  baseBranch: "main",
  updatedAt: "2026-11-18T13:00:00.000Z",
  // Read after the detail, as a list or thread read that saw the change first would be.
  observedAt: 200,
  changedFiles: 84,
  checksState: "pending",
  ...overrides,
});

/** The thread link's stored snapshot, which carries no read time. */
const savedSummary = (overrides: Partial<PullRequestSummary>): PullRequestSummary => {
  const { observedAt: _, ...saved } = summary(overrides);
  return saved;
};

async function rerenderRow(screen: Awaited<ReturnType<typeof setup>>) {
  await act(async () => {
    await screen.rerender(
      <ThreadDetailsPrRow
        environmentId={EnvironmentId.make("environment")}
        pr={null}
        number={1}
        status={null}
        project={repositoryProject}
        label="Test PR"
        onOpen={vi.fn()}
      />,
    );
  });
}

// The card kept offering Merge after the thread had seen the pull request change.
it.each([
  { name: "draft", overrides: { isDraft: true }, label: "draft", action: "Ready" },
  { name: "running checks", overrides: {}, label: "open", action: null },
  { name: "merge", overrides: { state: "merged" as const }, label: "merged", action: null },
])("shows a newer $name over the older detail", async ({ overrides, label, action }) => {
  await using screen = await setup();
  state.summary = summary(overrides);
  await rerenderRow(screen);
  const open = screen.getByRole("button", { name: `Pull request #1, ${label}: Test PR` });
  await expect.element(open).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Merge" })).not.toBeInTheDocument();
  if (action !== null) {
    await expect.element(screen.getByRole("button", { name: action })).toBeVisible();
  }
  expect(screen.container.querySelector('[aria-label*="All checks passed"]')).toBeNull();
  await userEvent.hover(open);
  await expect.element(page.getByText(/^84 files/)).toBeVisible();
  await expect.element(page.getByText("All checks passed")).not.toBeInTheDocument();
});

it("keeps the detail when the saved summary is older", async () => {
  await using screen = await setup();
  state.summary = savedSummary({ isDraft: true, updatedAt: "2026-11-18T11:00:00.000Z" });
  await rerenderRow(screen);
  await expect.element(screen.getByRole("button", { name: "Merge" })).toBeVisible();
  const open = screen.getByRole("button", { name: "Pull request #1, open: Test PR" });
  await userEvent.hover(open);
  await expect.element(page.getByText(/^1 file/)).toBeVisible();
  await expect.element(page.getByText("All checks passed")).toBeVisible();
});

it.each(["failure", "pending"] as const)(
  "offers Merge instead of the cached %s check once a newer summary says the checks passed",
  async (status) => {
    await using screen = await setup();
    state.status = status;
    await rerenderRow(screen);
    await expect.element(screen.getByRole("button", { name: "Merge" })).not.toBeInTheDocument();
    if (status === "failure") {
      await expect.element(screen.getByRole("button", { name: "Fix" })).toBeVisible();
      await expect.element(screen.getByText("1 failed")).toBeVisible();
    }
    state.summary = summary({ checksState: "passing" });
    await rerenderRow(screen);
    await expect.element(screen.getByRole("button", { name: "Merge" })).toBeVisible();
    await expect.element(screen.getByRole("button", { name: "Fix" })).not.toBeInTheDocument();
    await expect.element(screen.getByText("1 failed")).not.toBeInTheDocument();
  },
);

it("keeps the live failure over a saved passing snapshot that the host dated later", async () => {
  await using screen = await setup();
  state.status = "failure";
  state.summary = savedSummary({
    checksState: "passing",
    title: "Renamed",
    updatedAt: "2026-11-18T14:00:00.000Z",
  });
  await rerenderRow(screen);
  await expect
    .element(screen.getByRole("button", { name: "Pull request #1, open: Renamed" }))
    .toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Merge" })).not.toBeInTheDocument();
  await expect.element(screen.getByRole("button", { name: "Fix" })).toBeVisible();
  await expect.element(screen.getByText("1 failed")).toBeVisible();
});

/** The panel's read of the pull request, named as opening its URL names it. */
function PanelChecks() {
  const { checksState } = usePullRequestDetail(
    threadRef.environmentId,
    { projectId: repositoryProject.id, host: "github.com", repository: "owner/repo", number: 1 },
    null,
    { loadActivity: false },
  );
  return <output>Panel checks: {checksState}</output>;
}

it.each([
  { read: "no separate checks read", checksSupported: false, expected: "passing" },
  { read: "a separate checks read", checksSupported: true, expected: "pending" },
])(
  "gives the card and the panel the same CI state for a saved snapshot with $read",
  async ({ checksSupported, expected }) => {
    await using screen = await setup();
    state.checksSupported = checksSupported;
    state.status = "pending";
    state.summary = savedSummary({ checksState: "passing" });
    await act(async () => {
      await screen.rerender(
        <>
          <ThreadDetailsPrRow
            environmentId={EnvironmentId.make("environment")}
            pr={null}
            number={1}
            status={null}
            project={repositoryProject}
            label="Test PR"
            onOpen={vi.fn()}
          />
          <PanelChecks />
        </>,
      );
    });
    await expect.element(screen.getByText(`Panel checks: ${expected}`)).toBeVisible();
    const merge = screen.getByRole("button", { name: "Merge" });
    if (expected === "passing") await expect.element(merge).toBeVisible();
    else await expect.element(merge).not.toBeInTheDocument();
  },
);

// The card named it without a host, so it kept its own queries and its own answers.
it.each([
  { name: "no branch pull request", remote: "owner/repo", pr: null },
  {
    name: "a remote that spells the repository apart from its URL",
    remote: "Owner/Repo",
    pr: {
      number: 1,
      title: "Test PR",
      url: "https://github.com/Owner/Repo/pull/1",
      baseRef: "main",
      headRef: "feature",
      state: "open" as const,
    },
  },
])(
  "shows the card a checks answer the panel got, without a saved link and with $name",
  async ({ remote, pr }) => {
    await using screen = await setup();
    const render = () =>
      act(async () => {
        await screen.rerender(
          <>
            <ThreadDetailsPrRow
              environmentId={EnvironmentId.make("environment")}
              pr={pr}
              number={1}
              status={null}
              project={{
                ...repositoryProject,
                repositoryIdentity: {
                  ...repositoryProject.repositoryIdentity,
                  displayName: remote,
                },
              }}
              label="Test PR"
              onOpen={vi.fn()}
            />
            <PanelChecks />
          </>,
        );
      });
    await render();
    await expect.element(screen.getByRole("button", { name: "Merge" })).toBeVisible();
    for (const atom of state.queried) state.answered.set(atom, "failure");
    await render();
    await expect.element(screen.getByText("Panel checks: failing")).toBeVisible();
    await expect.element(screen.getByRole("button", { name: "Merge" })).not.toBeInTheDocument();
    await expect.element(screen.getByText("1 failed")).toBeVisible();
  },
);

it("keeps Merge when a newer summary says the checks passed and every row was skipped", async () => {
  await using screen = await setup();
  state.status = "skipped";
  state.summary = summary({ checksState: "passing" });
  await rerenderRow(screen);
  await expect.element(screen.getByRole("button", { name: "Merge" })).toBeVisible();
  // Skipped rows alone show no indicator, so this one comes from the summary.
  expect(
    screen.container.querySelector('[aria-label="Open checks: All checks have passed"]'),
  ).not.toBeNull();
});

it("lays a right-to-left title out right to left in the row's card, so a long one keeps its opening words", async () => {
  await using screen = await setup();
  const title =
    "إصلاح عرض الفواتير في لوحة التحكم عند تغيير العملة وإعادة حساب الضرائب لكل الفواتير المفتوحة في الحساب";
  state.title = title;
  await act(async () => {
    await screen.rerender(
      <ThreadDetailsPrRow
        environmentId={EnvironmentId.make("environment")}
        pr={null}
        number={1}
        status={null}
        project={repositoryProject}
        label="#1"
        onOpen={vi.fn()}
      />,
    );
  });
  await userEvent.hover(screen.getByText(title));
  const label = page.getByText(title, { exact: true }).nth(1);
  await expect.element(label).toBeVisible();
  const element = label.element() as HTMLElement;
  const range = document.createRange();
  range.setStart(element.firstChild!, 0);
  range.setEnd(element.firstChild!, "إصلاح".length);
  const word = range.getBoundingClientRect();
  const box = element.getBoundingClientRect();
  expect(word.left).toBeGreaterThanOrEqual(box.left - 0.5);
  expect(word.right).toBeLessThanOrEqual(box.right + 0.5);
});
