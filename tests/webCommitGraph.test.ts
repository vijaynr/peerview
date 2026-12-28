import { describe, expect, it, mock } from "bun:test";
import { loadReviewCommits } from "../packages/web/src/api.js";
import { buildCommitGraph, buildLargeCommitGraph, firstSegmentAt } from "../packages/web/src/commit-graph.js";
import type { ReviewCommit } from "../packages/web/src/types.js";

const commit = (id: string, parents?: string[], timestamp?: number): ReviewCommit =>
  ({ id, title: id, parents, timestamp });

describe("commit graph", () => {
  it("routes forks and merges using parent IDs regardless of input order or clock skew", () => {
    const graph = buildCommitGraph([
      commit("base", [], 100), commit("side", ["base"], 40),
      commit("main", ["base"], 50), commit("merge", ["main", "side"], 30),
    ]);
    expect(graph.rows.map(({ commit, lane, connections }) => [commit.id, lane, connections])).toEqual([
      ["merge", 0, [1]], ["main", 0, []], ["side", 1, [0]], ["base", 0, []],
    ]);
    expect(graph.lanes).toEqual([
      [{ from: 0, to: 1, joins: false }, { from: 1, to: 3, joins: false }],
      [{ from: 0, to: 2, joins: true }],
    ]);
    expect(graph.byId.get("base")).toBe(3);
  });

  it("does not invent edges for missing metadata or parents outside the review", () => {
    const graph = buildCommitGraph([
      commit("tip", ["outside", "outside"], 30), commit("legacy", undefined, 20),
      commit("root", [], 10), commit("tip", ["other"]),
    ]);
    expect(graph.rows.map(({ commit, outside }) => [commit.id, outside])).toEqual([
      ["tip", 1], ["legacy", 0], ["root", 0],
    ]);
    expect(graph.lanes).toEqual([[]]);
    expect(graph.rows[1].commit.parents).toBeUndefined();
    expect(graph.rows[2].commit.parents).toEqual([]);
  });

  it("preserves commits when parent metadata is malformed", () => {
    const graph = buildCommitGraph([commit("a", ["b"]), commit("b", ["a", "b"])]);
    expect(graph.rows.map(({ commit }) => commit.id)).toEqual(["a", "b"]);
    expect(graph.lanes).toEqual([[{ from: 0, to: 1, joins: false }]]);
  });

  it("preserves all lanes on a wide merge and reuses them after the branch ends", () => {
    const parentIds = Array.from({ length: 40 }, (_, id) => `branch-${id}`);
    const graph = buildCommitGraph([
      commit("merge", parentIds, 100), ...parentIds.map((id) => commit(id, ["base"])),
      commit("base", []), commit("separate", [], -1),
    ]);
    expect(graph.lanes).toHaveLength(40);
    expect(graph.rows[0].connections).toHaveLength(39);
    expect(graph.rows[graph.byId.get("separate") ?? -1].lane).toBe(0);
  });

  it("finds segments intersecting a deep viewport without scanning from the start", () => {
    const segments = Array.from({ length: 50_000 }, (_, index) => ({
      from: index, to: index + 1, joins: false,
    }));
    expect(firstSegmentAt(segments, 49_000)).toBe(48_999);
    expect(firstSegmentAt(segments, 51_000)).toBe(50_000);
  });

  it("layouts a large history cooperatively and honors cancellation", async () => {
    const commits = Array.from({ length: 32_000 }, (_, i) =>
      commit(`commit-${i}`, i ? [`commit-${i - 1}`] : []));
    const graph = await buildLargeCommitGraph(commits, new AbortController().signal);
    expect(graph?.rows).toHaveLength(commits.length);
    expect(graph?.lanes).toHaveLength(1);
    expect(graph?.rows.at(-1)?.commit.id).toBe("commit-0");

    const controller = new AbortController();
    controller.abort();
    expect(await buildLargeCommitGraph(commits, controller.signal)).toBeNull();
  });
});

it("normalizes GitHub and GitLab commit parents and nested metadata from their API responses", async () => {
  const date = "2026-01-02T12:00:00Z";
  const github = {
    sha: "gh", parents: [{ sha: "p1" }, { sha: "p2" }], html_url: "https://github.example/commit/gh",
    commit: { message: "Merge history\n\nFull message", author: { name: "Alice", date } },
  };
  const gitlab = {
    id: "gl", parent_ids: ["p1"], title: "Update tests", author_name: "Sam", authored_date: date,
    web_url: "https://gitlab.example/commit/gl",
  };
  const original = globalThis.fetch;
  globalThis.fetch = mock(async (path: string) => Response.json(
    path.includes("github") ? [github] : [gitlab, { id: "legacy" }]
  )) as typeof fetch;
  try {
    expect(await loadReviewCommits("github", 1)).toEqual([{
      id: "gh", parents: ["p1", "p2"], url: github.html_url, title: "Merge history",
      message: github.commit.message, author: "Alice", createdAt: date, timestamp: Date.parse(date),
    }]);
    const [first, legacy] = await loadReviewCommits("gitlab", 2);
    expect(first).toMatchObject({ id: "gl", title: "Update tests", author: "Sam", parents: ["p1"], url: gitlab.web_url });
    expect(legacy.parents).toBeUndefined();
  } finally {
    globalThis.fetch = original;
  }
});
