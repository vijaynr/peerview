import { describe, expect, it, mock } from "bun:test";
import { GitLabClient } from "../packages/vcs/src/gitlab/client.js";
import type { GitLabMrChange } from "../packages/vcs/src/gitlab/types.js";

it("continues through paginated GitLab commits", async () => {
  const pages: number[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = mock(async (url: string) => {
    const parsed = new URL(url);
    expect(parsed.pathname).toBe("/api/v4/projects/owner%2Frepo/merge_requests/42/commits");
    const page = Number(parsed.searchParams.get("page"));
    pages.push(page);
    return Response.json(Array.from({ length: page === 1 ? 100 : 12 }, (_, index) => ({ id: `${page}-${index}` })));
  }) as typeof fetch;
  try {
    const commits = await new GitLabClient("https://gitlab.example", "test-token").getMergeRequestCommits("owner/repo", 42);
    expect(pages).toEqual([1, 2]);
    expect(commits).toHaveLength(112);
    expect(commits.at(-1)?.id).toBe("2-11");
  } finally {
    globalThis.fetch = original;
  }
});

it("reads every GitLab discussion page and keeps its notes", async () => {
  const pages: number[] = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = mock(async (url: string) => {
    const { pathname, searchParams } = new URL(url);
    expect(pathname).toBe("/api/v4/projects/owner%2Frepo/merge_requests/42/discussions");
    expect(searchParams.get("per_page")).toBe("100");
    const page = Number(searchParams.get("page"));
    pages.push(page);
    return Response.json(
      Array.from({ length: page === 1 ? 100 : 2 }, (_, index) => ({
        id: `thread-${(page - 1) * 100 + index + 1}`,
        notes: [{ id: 23, body: "Discussion comment" }],
      }))
    );
  }) as typeof fetch;

  try {
    const discussions = await new GitLabClient("https://gitlab.example", "test-token")
      .listDiscussions("owner/repo", 42);
    expect(pages).toEqual([1, 2]);
    expect(discussions.map(({ id }) => id)).toEqual(
      Array.from({ length: 102 }, (_, index) => `thread-${index + 1}`)
    );
    expect(discussions.at(-1)?.notes).toEqual([{ id: 23, body: "Discussion comment" }]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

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

  it.each([
    {
      name: "uses the stored changes when overflow is absent",
      expected: [storedChange],
    },
    {
      name: "uses the stored changes when overflow is false",
      overflow: false,
      expected: [storedChange],
    },
    {
      name: "uses the larger raw diff even when it still reports overflow",
      overflow: true,
      raw: () => Response.json({ iid: 42, overflow: true, changes: rawChanges }),
      expected: rawChanges,
    },
    {
      name: "keeps the stored changes when raw retrieval is unavailable",
      overflow: true,
      raw: () => new Response("Service unavailable", { status: 503 }),
      expected: [storedChange],
    },
    {
      name: "keeps the stored changes when raw retrieval has a network error",
      overflow: true,
      raw: () => {
        throw new TypeError("Network error");
      },
      expected: [storedChange],
    },
    {
      name: "keeps the stored changes when raw retrieval returns fewer files",
      overflow: true,
      raw: () => Response.json({ iid: 42, changes: [] }),
      expected: [storedChange],
    },
  ])("$name", async ({ overflow, raw, expected }) => {
    const endpoint =
      "https://gitlab.example/api/v4/projects/owner%2Frepo/merge_requests/42/changes";
    const fetchMock = mock(async (url: string) => {
      if (url === endpoint) {
        return Response.json({ iid: 42, overflow, changes: [storedChange] });
      }
      if (url === `${endpoint}?access_raw_diffs=true` && raw) return raw();
      throw new Error(`Unexpected request: ${url}`);
    });
    const originalFetch = globalThis.fetch;
    globalThis.fetch = fetchMock as typeof fetch;

    try {
      const client = new GitLabClient("https://gitlab.example", "test-token");
      expect(await client.getMergeRequestChanges("owner/repo", 42)).toEqual(expected);
      expect(fetchMock.mock.calls.map(([url]) => url)).toEqual(
        raw ? [endpoint, `${endpoint}?access_raw_diffs=true`] : [endpoint]
      );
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

  it.each([
    {
      name: "added line without source metadata",
      line: 11,
      position: { old_path: "current.txt", new_line: 11 },
    },
    {
      name: "deleted line in a renamed file",
      line: 7,
      positionType: "old" as const,
      source: { oldFilePath: "previous.txt" },
      position: { old_path: "previous.txt", old_line: 7 },
    },
    {
      name: "context line in a renamed file",
      line: 11,
      source: { oldFilePath: "previous.txt", oldLine: 7 },
      position: { old_path: "previous.txt", old_line: 7, new_line: 11 },
    },
  ])("sends both paths: $name", async ({ line, positionType, source, position }) => {
    const endpoint = "https://gitlab.example/api/v4/projects/owner%2Frepo/merge_requests/42";
    const diffRefs = { base_sha: "base", start_sha: "start", head_sha: "head" };
    const fetchMock = mock(async (url: string, init?: RequestInit) => {
      if (url === endpoint && init?.method === "GET") {
        return Response.json({ diff_refs: diffRefs });
      }
      expect(url).toBe(`${endpoint}/discussions`);
      expect(init?.method).toBe("POST");
      expect(JSON.parse(String(init?.body))).toEqual({
        body: "A comment",
        position: { position_type: "text", ...diffRefs, new_path: "current.txt", ...position },
      });
      return Response.json({ id: "discussion", notes: [{ id: 100 }] });
    });
    const originalFetch = globalThis.fetch;
    globalThis.fetch = fetchMock as typeof fetch;

    try {
      const client = new GitLabClient("https://gitlab.example", "test-token");
      expect(
        await client.addInlineComment(
          "owner/repo",
          42,
          "A comment",
          "current.txt",
          line,
          undefined,
          positionType,
          source
        )
      ).toBe("note_100");
      expect(fetchMock).toHaveBeenCalledTimes(2);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});
