/** biome-ignore-all lint/complexity/useLiteralKeys: TypeScript bracket access keeps the app handlers private. */
import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { CrDashboardApp } from "../packages/web/src/components/cr-dashboard-app";
import type { ReviewDiscussionThread } from "../packages/web/src/types";

const originalWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
const location = { hash: "" };
const review = { provider: "gitlab" as const, id: 1, title: "First review" };
const discussionsPath = "/api/gitlab/merge-requests/1/discussions";

function discussions(id: string) {
  return Response.json([{ id, notes: [{ id: 1, body: "A comment" }] }]);
}

describe("dashboard discussion requests", () => {
  let app: CrDashboardApp;

  beforeEach(() => {
    location.hash = "#/gitlab?tab=comments";
    Object.defineProperty(globalThis, "window", {
      configurable: true,
      value: { location, confirm: () => true },
    });
    app = new CrDashboardApp();
    app.selectedTarget = review;
    app.workspaceTab = "comments";
  });

  afterEach(() => {
    app["clearNotice"]();
    if (originalWindow) Object.defineProperty(globalThis, "window", originalWindow);
    else Reflect.deleteProperty(globalThis, "window");
  });

  it("reuses an empty discussion cache and refreshes it after posting", async () => {
    const olderRead = Promise.withResolvers<Response>();
    const fetch = spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(Response.json([]))
      .mockReturnValueOnce(olderRead.promise)
      .mockResolvedValueOnce(Response.json({}))
      .mockResolvedValueOnce(discussions("new"));

    try {
      await app["loadDiscussions"]();
      await app["handleWorkspaceTabChange"]("overview");
      await app["handleWorkspaceTabChange"]("comments");
      expect(fetch).toHaveBeenCalledTimes(1);

      const olderRequest = app["loadDiscussions"]({ force: true });
      app.summaryDraft = "First comment";
      await app["handlePostSummaryComment"]();
      olderRead.resolve(discussions("old"));
      await olderRequest;

      expect(fetch.mock.calls.map(([path]) => path)).toEqual([
        discussionsPath,
        discussionsPath,
        "/api/gitlab/merge-requests/1/comments",
        discussionsPath,
      ]);
      expect(app.discussions.map(({ id }) => id)).toEqual(["new"]);
      expect(app.summaryDraft).toBe("");
    } finally {
      fetch.mockRestore();
    }
  });

  it("ignores the old review's read and post failure after switching", async () => {
    const oldRead = Promise.withResolvers<Response>();
    const oldPost = Promise.withResolvers<Response>();
    const newRead = Promise.withResolvers<Response>();
    const fetch = spyOn(globalThis, "fetch").mockImplementation((input) => {
      switch (String(input)) {
        case discussionsPath:
          return oldRead.promise;
        case "/api/gitlab/merge-requests/1/comments":
          return oldPost.promise;
        case "/api/gitlab/merge-requests/2/discussions":
          return newRead.promise;
        case "/api/gitlab/merge-requests/2/diffs":
          return Promise.resolve(Response.json([]));
        default:
          return Promise.resolve(Response.json({ iid: 2, title: "Second review" }));
      }
    });

    try {
      const loading = app["loadDiscussions"]();
      app.summaryDraft = "First review draft";
      const posting = app["handlePostSummaryComment"]();
      await app["handlePostSummaryComment"]();
      expect(fetch).toHaveBeenCalledTimes(2);

      await app["handleWorkspaceTabChange"]("overview");
      app["loadTargetDetail"]({ ...review, id: 2, title: "Second review" });
      const loadingNew = app["handleWorkspaceTabChange"]("comments");
      app.summaryDraft = "Second review draft";
      oldRead.resolve(discussions("old"));
      oldPost.resolve(Response.json({ message: "Old post failed" }, { status: 500 }));
      await Promise.all([loading, posting]);

      expect(app.discussions).toEqual([]);
      expect(app.loadingDiscussions).toBe(true);
      expect(app.postingSummary).toBe(false);
      expect(app.summaryDraft).toBe("Second review draft");
      expect(app.noticeMessage).toBe("");

      newRead.resolve(discussions("new"));
      await loadingNew;
      expect(app.discussions.map(({ id }) => id)).toEqual(["new"]);
      expect(app.loadingDiscussions).toBe(false);
    } finally {
      fetch.mockRestore();
    }
  });

  it("keeps the draft when posting fails", async () => {
    const fetch = spyOn(globalThis, "fetch").mockResolvedValue(
      Response.json({ message: "Post failed" }, { status: 500 })
    );

    try {
      app.summaryDraft = "Please keep this draft";
      await app["handlePostSummaryComment"]();
      expect(app.summaryDraft).toBe("Please keep this draft");
      expect(app.noticeMessage).toBe("Post failed");
      expect(app.postingSummary).toBe(false);
      expect(fetch).toHaveBeenCalledTimes(1);
    } finally {
      fetch.mockRestore();
    }
  });

  it("keeps edits isolated when issue and inline comments share a message ID", async () => {
    const issueMessage = { id: "42", body: "Issue comment" };
    const inlineMessage = { id: "42", body: "Inline comment" };
    const issue: ReviewDiscussionThread = {
      id: "issue:42",
      kind: "general",
      title: "Issue thread",
      replyable: false,
      messages: [issueMessage],
    };
    const inline: ReviewDiscussionThread = {
      id: "review:42",
      kind: "inline",
      title: "Inline thread",
      replyable: true,
      messages: [inlineMessage],
    };
    const issueTarget = { threadId: issue.id, messageId: issueMessage.id };
    const inlineTarget = { threadId: inline.id, messageId: inlineMessage.id };
    app.provider = "github";
    app.selectedTarget = { ...review, provider: "github" };
    app.discussions = [issue, inline];

    const deleteResponse = Promise.withResolvers<Response>();
    const fetch = spyOn(globalThis, "fetch").mockImplementation((_input, init) => {
      if (init?.method === "DELETE") return deleteResponse.promise;
      return Promise.resolve(Response.json({
        reviewComments: [{ id: 42, body: inlineMessage.body, path: "example.ts", line: 10 }],
      }));
    });

    try {
      app["startEditingDiscussionMessage"]({ thread: issue, message: issueMessage });
      app["updateDiscussionEditDraft"]({ ...issueTarget, body: "Unsent issue edit" });
      app["startEditingDiscussionMessage"]({ thread: inline, message: inlineMessage });
      expect(app.editingDiscussionThreadId).toBe(inline.id);
      expect(app.editingDiscussionDraft).toBe(inlineMessage.body);

      app["updateDiscussionEditDraft"]({ ...inlineTarget, body: "Unsent inline edit" });
      app["updateDiscussionEditDraft"]({ ...issueTarget, body: "Stale issue edit" });
      app["cancelEditingDiscussionMessage"](issueTarget);
      await app["handleSaveDiscussionMessageEdit"]({ ...issueTarget, body: "Stale issue save" });
      expect(fetch).not.toHaveBeenCalled();
      expect(app.editingDiscussionDraft).toBe("Unsent inline edit");

      const deleting = app["handleDeleteDiscussionMessage"](issueTarget);
      expect(app.deletingDiscussionThreadId).toBe(issue.id);
      expect(app.deletingDiscussionMessageId).toBe(issueMessage.id);
      deleteResponse.resolve(new Response(null, { status: 204 }));
      await deleting;
      expect(fetch.mock.calls[0]?.[0]).toBe("/api/github/pull-requests/1/issue-comments/42");
      expect(app.deletingDiscussionThreadId).toBe("");
      expect(app.deletingDiscussionMessageId).toBe("");
      expect(app.editingDiscussionThreadId).toBe(inline.id);
      expect(app.editingDiscussionDraft).toBe("Unsent inline edit");

      app["cancelEditingDiscussionMessage"](inlineTarget);
      expect(app.editingDiscussionThreadId).toBe("");
      expect(app.editingDiscussionMessageId).toBe("");
    } finally {
      fetch.mockRestore();
    }
  });

  it("opens an old-path comment in Diff and clears its location on a review reset", async () => {
    const detail = { filePath: "before.ts", line: 12, positionType: "old" as const };
    app.loadingDiffs = true;
    await app["handleOpenCommentLocation"](detail);
    expect(app.workspaceTab).toBe("comments");
    expect(app.noticeMessage).toContain("still loading");

    app.loadingDiffs = false;
    app.diffFiles = [{ id: "renamed", path: "after.ts", oldPath: "before.ts", patch: "" }];
    await app["handleOpenCommentLocation"](detail);
    expect(location.hash).toBe("#/gitlab");
    expect(app.selectedFileId).toBe("renamed");
    expect(app.commentLocation).toEqual({ fileId: "renamed", line: 12, positionType: "old" });

    app["resetWorkspaceState"]();
    expect(app.commentLocation).toBeNull();
  });
});
