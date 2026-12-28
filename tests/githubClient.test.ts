import { describe, expect, it, mock } from "bun:test";
import { GitHubClient } from "../packages/vcs/src/github/client.js";

describe("GitHub pull request comments", () => {
  it("does not post an inline finding if the pull request head changed", async () => {
    const originalFetch = globalThis.fetch;
    const fetchMock = mock(async (_url: string, init?: RequestInit) => {
      expect(init?.method).toBe("GET");
      return Response.json({ head: { sha: "new-head" } });
    });
    globalThis.fetch = fetchMock as typeof fetch;
    try {
      const client = new GitHubClient("test-token", "https://github.example");
      await expect(
        client.addInlineComment("owner/repo", 42, "Finding", "file.ts", 7, undefined, "RIGHT", "old-head")
      ).rejects.toThrow("revision changed");
      expect(fetchMock).toHaveBeenCalledTimes(1);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});
