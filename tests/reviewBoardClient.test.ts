import { describe, expect, it, mock } from "bun:test";
import { createReviewBoardClient } from "../packages/vcs/src/reviewboard/client.js";

describe("reviewboard client", () => {
  it("finds a diff-set revision across pages and requests its raw file patch", async () => {
    const base = "https://reviews.example.com/api/review-requests/123/diffs/";
    const patch = "@@ -1 +1 @@\n-before\n+after  \n";
    const fetchMock = mock(async (url: string, init?: RequestInit) => {
      if (url === base) {
        return Response.json({
          diffs: [{ id: 76, revision: 2 }],
          links: { next: { href: `${base}?start=1` } },
        });
      }
      if (url === `${base}?start=1`) {
        return Response.json({ diffs: [{ id: 77, revision: 3 }] });
      }
      expect(url).toBe(`${base}3/files/1001/`);
      expect(new Headers(init?.headers).get("Accept")).toBe("text/x-patch");
      return new Response(patch, { headers: { "Content-Type": "text/x-patch" } });
    });
    const originalFetch = globalThis.fetch;
    globalThis.fetch = fetchMock as typeof fetch;

    try {
      const client = createReviewBoardClient("https://reviews.example.com", "token-123");
      const diffSet = await client.getDiffSet(123, 77);
      if (!diffSet) throw new Error("Expected diff set 77 on the second page.");
      expect(diffSet.revision).toBe(3);
      expect(await client.getFilePatch(123, diffSet.revision, 1001)).toBe(patch);
      expect(fetchMock).toHaveBeenCalledTimes(3);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("lists all file changes in a paginated revision", async () => {
    const endpoint = "https://reviews.example.com/api/review-requests/123/diffs/3/files/";
    const fetchMock = mock(async (url: string) => {
      if (url === `${endpoint}?max-results=200&start=0`) {
        return Response.json({ files: [{ id: 1 }], links: { next: { href: `${endpoint}?start=1` } } });
      }
      expect(url).toBe(`${endpoint}?max-results=200&start=1`);
      return Response.json({ files: [{ id: 2 }] });
    });
    const originalFetch = globalThis.fetch;
    globalThis.fetch = fetchMock as typeof fetch;
    try {
      const client = createReviewBoardClient("https://reviews.example.com", "token-123");
      expect((await client.getFileDiffs(123, 3)).map((file) => file.id)).toEqual([1, 2]);
      expect(fetchMock).toHaveBeenCalledTimes(2);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("hydrates repository.path from the linked repository resource", async () => {
    const fetchMock = mock(async (url: string) => {
      if (url.endsWith("/api/review-requests/123/?expand=submitter,repository")) {
        return new Response(
          JSON.stringify({
            review_request: {
              id: 123,
              summary: "SVN review",
              description: "desc",
              status: "pending",
              absolute_url: "https://reviews.example.com/r/123/",
              submitter: { username: "alice", title: "Alice" },
              repository: { title: "Project SVN", name: "project-svn" },
              links: {
                diffs: { href: "/api/review-requests/123/diffs/" },
                reviews: { href: "/api/review-requests/123/reviews/" },
                repository: { href: "/api/repositories/9/" },
              },
            },
          }),
          { status: 200 }
        );
      }

      if (url.endsWith("/api/repositories/9/")) {
        return new Response(
          JSON.stringify({
            repository: {
              id: 9,
              title: "Project SVN",
              name: "project-svn",
              path: "https://svn.example.com/repos/project",
            },
          }),
          { status: 200 }
        );
      }

      return new Response("not found", { status: 404 });
    });

    const originalFetch = globalThis.fetch;
    globalThis.fetch = fetchMock as typeof fetch;

    try {
      const client = createReviewBoardClient("https://reviews.example.com", "token-123");
      const request = await client.getReviewRequest(123);

      expect(request.repository?.path).toBe("https://svn.example.com/repos/project");
      expect(fetchMock.mock.calls).toHaveLength(2);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("creates, uploads, updates, and publishes review requests via REST", async () => {
    const fetchMock = mock(async (url: string, init?: RequestInit) => {
      if (url.endsWith("/api/repositories/?max-results=200")) {
        return new Response(
          JSON.stringify({
            repositories: [
              {
                id: 9,
                title: "Project SVN",
                name: "project-svn",
                path: "https://svn.example.com/repos/project",
              },
            ],
          }),
          { status: 200 }
        );
      }

      if (url.endsWith("/api/review-requests/") && init?.method === "POST") {
        const body = init.body as URLSearchParams;
        expect(body.get("repository")).toBe("9");
        return new Response(
          JSON.stringify({
            review_request: {
              id: 321,
              summary: "",
              description: "",
              status: "pending",
              absolute_url: "https://reviews.example.com/r/321/",
              submitter: { username: "alice", title: "Alice" },
              links: {
                diffs: { href: "/api/review-requests/321/diffs/" },
                reviews: { href: "/api/review-requests/321/reviews/" },
              },
            },
          }),
          { status: 200 }
        );
      }

      if (url.endsWith("/api/review-requests/321/draft/diffs/") && init?.method === "POST") {
        expect(init.body instanceof FormData).toBe(true);
        const form = init.body as FormData;
        expect(form.get("basedir")).toBe("/trunk");
        expect(form.get("path")).toBeInstanceOf(File);
        return new Response(
          JSON.stringify({
            diff: {
              id: 88,
              revision: 1,
              links: { files: { href: "/api/review-requests/321/diffs/1/files/" } },
            },
          }),
          { status: 200 }
        );
      }

      if (url.endsWith("/api/review-requests/321/draft/") && init?.method === "PUT") {
        const body = init.body as URLSearchParams;
        if (body.get("public") === "1") {
          return new Response(
            JSON.stringify({
              review_request: {
                id: 321,
                summary: "SVN change summary",
                description: "Body",
                status: "pending",
                absolute_url: "https://reviews.example.com/r/321/",
                submitter: { username: "alice", title: "Alice" },
                links: {
                  diffs: { href: "/api/review-requests/321/diffs/" },
                  reviews: { href: "/api/review-requests/321/reviews/" },
                },
              },
            }),
            { status: 200 }
          );
        }

        expect(body.get("summary")).toBe("SVN change summary");
        expect(body.get("description")).toBe("Body");
        expect(body.get("description_text_type")).toBe("markdown");
        return new Response(
          JSON.stringify({
            review_request: {
              id: 321,
              summary: "SVN change summary",
              description: "Body",
              status: "pending",
              absolute_url: "https://reviews.example.com/r/321/",
              submitter: { username: "alice", title: "Alice" },
              links: {
                diffs: { href: "/api/review-requests/321/diffs/" },
                reviews: { href: "/api/review-requests/321/reviews/" },
              },
            },
          }),
          { status: 200 }
        );
      }

      return new Response("not found", { status: 404 });
    });

    const originalFetch = globalThis.fetch;
    globalThis.fetch = fetchMock as typeof fetch;

    try {
      const client = createReviewBoardClient("https://reviews.example.com", "token-123");
      const repositories = await client.listRepositories();
      expect(repositories[0]?.id).toBe(9);

      const request = await client.createReviewRequest(9);
      expect(request.id).toBe(321);

      const diff = await client.uploadReviewRequestDiff(321, "Index: a.ts", "/trunk");
      expect(diff.id).toBe(88);

      const updated = await client.updateReviewRequestDraft(321, {
        summary: "SVN change summary",
        description: "Body",
      });
      expect(updated.summary).toBe("SVN change summary");

      const published = await client.publishReviewRequest(321);
      expect(published.absolute_url).toBe("https://reviews.example.com/r/321/");
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});
