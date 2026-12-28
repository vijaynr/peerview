import { describe, expect, it, mock } from "bun:test";
import { GitHubClient } from "../packages/vcs/src/github/client.js";
import type { GitHubPrFile } from "../packages/vcs/src/github/types.js";

describe("GitHubClient.getPullRequestFiles", () => {
  it.each([
    { total: 0, pages: 1, returned: 0 },
    { total: 125, pages: 2, returned: 125 },
    { total: 200, pages: 3, returned: 200 },
    { total: 3_001, pages: 30, returned: 3_000 },
  ])("fetches $returned of $total files in $pages requests", async ({ total, pages, returned }) => {
    const files = Array.from(
      { length: total },
      (_, index): GitHubPrFile => ({
        filename: `file-${index}.txt`,
        status: "added",
        additions: 1,
        deletions: 0,
        changes: 1,
      })
    );
    const requestedPages: number[] = [];
    const fetchMock = mock(async (url: string) => {
      const { pathname, searchParams } = new URL(url);
      expect(pathname).toBe("/repos/owner/repo/pulls/42/files");
      expect(searchParams.get("per_page")).toBe("100");
      const page = Number(searchParams.get("page") ?? 1);
      requestedPages.push(page);
      return Response.json(files.slice((page - 1) * 100, page * 100));
    });
    const originalFetch = globalThis.fetch;
    globalThis.fetch = fetchMock as typeof fetch;

    try {
      const client = new GitHubClient("test-token", "https://github.example");
      const result = await client.getPullRequestFiles("owner/repo", 42);
      expect(result).toHaveLength(returned);
      expect(result).toEqual(files.slice(0, returned));
      expect(requestedPages).toEqual(Array.from({ length: pages }, (_, index) => index + 1));
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});

it("fetches GitHub commit pages and respects the pull request's 250-commit limit", async () => {
  const pages: number[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = mock(async (url: string) => {
    const parsed = new URL(url);
    expect(parsed.pathname).toBe("/repos/owner/repo/pulls/42/commits");
    const page = Number(parsed.searchParams.get("page"));
    pages.push(page);
    return Response.json(Array.from({ length: 100 }, (_, index) => ({ sha: `${page}-${index}` })));
  }) as typeof fetch;
  try {
    const commits = await new GitHubClient("test-token", "https://github.example").getPullRequestCommits("owner/repo", 42);
    expect(pages).toEqual([1, 2, 3]);
    expect(commits).toHaveLength(250);
    expect(commits.at(-1)?.sha).toBe("3-49");
  } finally {
    globalThis.fetch = original;
  }
});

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

  it.each([
    { list: "listIssueComments" as const, resource: "issues", total: 200, pages: [1, 2, 3] },
    { list: "listReviewComments" as const, resource: "pulls", total: 103, pages: [1, 2] },
  ])("$list reads every page in order", async ({ list, resource, total, pages }) => {
    const requestedPages: number[] = [];
    const originalFetch = globalThis.fetch;
    globalThis.fetch = mock(async (url: string) => {
      const { pathname, searchParams } = new URL(url);
      expect(pathname).toBe(`/repos/owner/repo/${resource}/42/comments`);
      expect(searchParams.get("per_page")).toBe("100");
      const page = Number(searchParams.get("page"));
      requestedPages.push(page);
      const offset = (page - 1) * 100;
      return Response.json(
        Array.from({ length: Math.max(0, Math.min(100, total - offset)) }, (_, index) => ({
          id: offset + index + 1,
          body: `Comment ${offset + index + 1}`,
          path: "src/file.ts",
          line: 12,
          user: { login: "reviewer" },
          in_reply_to_id: offset > 0 ? 1 : undefined,
        }))
      );
    }) as typeof fetch;

    try {
      const comments = await new GitHubClient("test-token", "https://github.example")[list](
        "owner/repo",
        42
      );
      expect(requestedPages).toEqual(pages);
      expect(comments.map(({ id }) => id)).toEqual(Array.from({ length: total }, (_, i) => i + 1));
      if (resource === "pulls") {
        expect(comments.at(-1)).toMatchObject({
          filePath: "src/file.ts",
          author: "reviewer",
          inReplyToId: 1,
        });
      }
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});
