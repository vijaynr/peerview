import { describe, expect, it, mock } from "bun:test";
import { GitLabClient } from "../packages/vcs/src/gitlab/client.js";
import type { GitLabMrChange } from "../packages/vcs/src/gitlab/types.js";

describe("GitLabClient.getMergeRequestChanges", () => {
  const storedChange: GitLabMrChange = {
    old_path: "stored.txt",
    new_path: "stored.txt",
    diff: "@@ -1 +1 @@\n-before\n+after",
    new_file: false,
    renamed_file: false,
    deleted_file: false,
  };
  const rawChanges = [
    storedChange,
    { ...storedChange, old_path: "extra.txt", new_path: "extra.txt" },
  ];

  it("reports incomplete coverage when the raw diff still overflows", async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = mock(async (url: string) => Response.json({
      overflow: true,
      changes: new URL(url).searchParams.has("access_raw_diffs") ? rawChanges : [storedChange],
    })) as typeof fetch;
    try {
      const client = new GitLabClient("https://gitlab.example", "test-token");
      expect(await client.getMergeRequestDiffWithCoverage("owner/repo", 42)).toEqual({
        changes: rawChanges,
        truncated: true,
      });
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});

describe("GitLabClient.addInlineComment", () => {
  it("does not post an inline finding if the merge request head changed", async () => {
    const originalFetch = globalThis.fetch;
    const fetchMock = mock(async (_url: string, init?: RequestInit) => {
      expect(init?.method).toBe("GET");
      return Response.json({ diff_refs: { base_sha: "base", start_sha: "start", head_sha: "new" } });
    });
    globalThis.fetch = fetchMock as typeof fetch;
    try {
      const client = new GitLabClient("https://gitlab.example", "test-token");
      await expect(
        client.addInlineMergeRequestComment("owner/repo", 42, "Finding", "file.ts", 7, "new", "old")
      ).rejects.toThrow("revision changed");
      expect(fetchMock).toHaveBeenCalledTimes(1);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});
