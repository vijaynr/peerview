import { expect, it, mock } from "bun:test";
import { loadReviewDiscussions } from "../packages/web/src/api.js";

it("groups deep GitHub reply chains and posts replies against the root comment", async () => {
  const root = {
    id: 1, path: "src/file.ts", line: 42, body: "Please check this",
    created_at: "2026-02-01T12:30:00Z",
  };
  const replies = Array.from({ length: 10_000 }, (_, index) => ({
    id: index + 2, in_reply_to_id: index + 1, body: `Reply ${index}`,
  })).reverse();
  const original = globalThis.fetch;
  globalThis.fetch = mock(async () => Response.json({
    reviewComments: [...replies, root, { id: 20_000, in_reply_to_id: 20_000, body: "Invalid parent" }],
  })) as typeof fetch;
  try {
    const threads = await loadReviewDiscussions("github", 1);
    const thread = threads.find(({ id }) => id === "review:1");
    expect(thread?.replyTargetId).toBe("1");
    expect(thread?.messages).toHaveLength(10_001);
    expect(thread?.messages[0]).toMatchObject({
      id: "1", createdAt: root.created_at, inline: { filePath: root.path, line: 42 },
    });
    expect(threads).toHaveLength(2);
  } finally {
    globalThis.fetch = original;
  }
});

it("preserves GitLab old-line locations, resolution, and explicit permissions", async () => {
  const original = globalThis.fetch;
  globalThis.fetch = mock(async () => Response.json([{
    id: "thread",
    notes: [{
      id: 7, body: "Why remove this?", resolved: true,
      current_user: { can_edit: false, can_delete: false },
      position: { old_path: "src/before.ts", new_path: "src/after.ts", old_line: 3, new_line: null },
    }],
  }])) as typeof fetch;
  try {
    const [thread] = await loadReviewDiscussions("gitlab", 1);
    expect(thread.resolved).toBe(true);
    expect(thread.messages[0]).toMatchObject({
      canEdit: false, canDelete: false,
      inline: { filePath: "src/before.ts", line: 3, positionType: "old" },
    });
  } finally {
    globalThis.fetch = original;
  }
});
