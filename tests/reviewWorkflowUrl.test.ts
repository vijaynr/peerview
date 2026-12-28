import { beforeEach, describe, expect, it, mock } from "bun:test";
import type { ConditionalRoute, WorkflowStep } from "@pv/core";
import type { GitHubPrFile } from "@pv/vcs/github";
import { makeCoreMock } from "./mocks.ts";

type RunWorkflowArgs<S = Record<string, unknown>> = {
  initialState: S;
  steps: Record<string, WorkflowStep<S>>;
  routes: Record<string, string | ConditionalRoute<S>>;
  start: string;
  end: string;
};

let capturedGitLabUrl = "";
let githubClientInitialized = false;
let githubFiles: GitHubPrFile[] = [];
let githubFileCount: number | undefined;
const generate = mock(async (_prompt: string, _systemInstructions?: string) => "review output");
const gitHubGuidelines = mock(async (_input: { repoPath: string; ref: string }) => undefined);
const gitLabGuidelines = mock(async (_input: { projectPath: string; ref: string }) => undefined);

mock.module("@pv/core", () =>
  makeCoreMock({
    DEFAULT_REVIEW_AGENT_NAME: "general",
    getCurrentBranch: async () => "feature/demo",
    getOriginRemoteUrl: async () => "https://gitlab.example.com/group/project.git",
    remoteToGitHubRepoPath: () => "owner/repo",
    remoteToProjectPath: () => "group/project",
    loadPrompt: async (name: string) => {
      if (name === "review.txt") {
        return "STANDARD REVIEW\n{mr_changes}";
      }
      if (name === "review-critic.txt") return "CRITIC";
      throw new Error(`unexpected prompt: ${name}`);
    },
    normalizeReviewAgentNames: (agentNames?: string[]) => {
      const values = (agentNames ?? ["general"]).map((name) => name.trim().toLowerCase());
      return Array.from(new Set(values.filter(Boolean)));
    },
    createRuntimeSvnClient: () => null,
    loadGitHubRepositoryGuidelines: gitHubGuidelines,
    loadGitLabRepositoryGuidelines: gitLabGuidelines,
    loadLocalRepositoryGuidelines: async () => undefined,
    loadSvnRepositoryGuidelines: async () => undefined,
    createRuntimeGitLabClient: (runtime: { gitlabUrl: string }) => {
      capturedGitLabUrl = runtime.gitlabUrl;
      return {
        getMergeRequest: async () => ({
          target_project_id: 42,
          diff_refs: {
            head_sha: "proposed-commit",
            start_sha: "target-commit",
            base_sha: "merge-base",
          },
        }),
        getMergeRequestDiffWithCoverage: async () => ({ changes: [], truncated: false }),
        getMergeRequestCommits: async () => [],
        findOpenMergeRequestBySourceBranch: async () => ({ iid: 42 }),
        getMergeRequestInlineComments: async () => [],
      };
    },
    createRuntimeGitHubClient: () => {
      githubClientInitialized = true;
      return {
        getPullRequest: async () => ({
          head: { sha: "abc123" },
          base: { sha: "target-commit", repo: { full_name: "upstream/repo" } },
          changed_files: githubFileCount,
        }),
        getPullRequestFiles: async () => githubFiles,
        getPullRequestCommits: async () => [],
        findOpenPullRequestByHead: async () => ({ number: 7 }),
        listReviewComments: async () => [],
      };
    },
    createRuntimeLlmClient: () => ({
      generate,
    }),
    loadWorkflowRuntime: async () => ({
      gitlabUrl: "gitlab.example.com",
      gitlabKey: "gitlab-key",
      githubToken: "github-token",
      svnRepositoryUrl: "",
      svnUsername: "",
      svnPassword: "",
      rbUrl: "https://reviews.example.com",
      rbToken: "rb-token",
      webhookConcurrency: 1,
      webhookQueueLimit: 50,
      webhookJobTimeoutMs: 600000,
      openaiApiUrl: "https://api.example.com/v1",
      openaiApiKey: "openai-key",
      openaiModel: "gpt-4o",
      defaultReviewAgents: ["general"],
    }),
    assert: (value: unknown, message: string) => {
      if (!value) {
        throw new Error(message);
      }
      return value;
    },
    runWorkflow: async <S>({ initialState, steps, routes, start }: RunWorkflowArgs<S>) => {
      const state = { ...initialState };
      let current = start;
      while (current && current !== "end") {
        const updates = await steps[current](state);
        Object.assign(state, updates);
        const route = routes[current];
        current = typeof route === "function" ? route(state) : route;
      }
      return state;
    },
  })
);

const { runReviewWorkflow } = await import("../packages/workflows/src/reviewWorkflow.ts");

describe("review workflow url handling", () => {
  beforeEach(() => {
    capturedGitLabUrl = "";
    githubClientInitialized = false;
    githubFiles = [];
    githubFileCount = undefined;
    generate.mockReset().mockResolvedValue("review output");
    gitHubGuidelines.mockClear();
    gitLabGuidelines.mockClear();
  });

  it("derives the GitLab API host from an explicit merge request URL", async () => {
    const result = await runReviewWorkflow({
      repoPath: ".",
      repoRoot: ".",
      mode: "ci",
      workflow: "review",
      local: false,
      state: "opened",
      provider: "gitlab",
      url: "https://gitlab.custom.example/group/project/-/merge_requests/42",
      mrIid: 42,
      agentNames: ["general"],
      agentMode: "single",
    });

    expect(capturedGitLabUrl).toBe("https://gitlab.custom.example");
    expect(gitLabGuidelines).toHaveBeenCalledTimes(1);
    expect(gitLabGuidelines.mock.calls[0]?.[0]).toMatchObject({
      projectPath: "42",
      ref: "target-commit",
    });
    expect(result).toMatchObject({
      gitlabUrl: "https://gitlab.custom.example",
      projectPath: "group/project",
      mrIid: 42,
    });
  });

  it("uses the GitHub client for explicit pull request URLs", async () => {
    const result = await runReviewWorkflow({
      repoPath: ".",
      repoRoot: ".",
      mode: "ci",
      workflow: "review",
      local: false,
      state: "opened",
      provider: "github",
      url: "https://github.com/owner/repo/pull/7",
      prNumber: 7,
      agentNames: ["general"],
      agentMode: "single",
    });

    expect(githubClientInitialized).toBe(true);
    expect(gitHubGuidelines).toHaveBeenCalledTimes(1);
    expect(gitHubGuidelines.mock.calls[0]?.[0]).toMatchObject({
      repoPath: "upstream/repo",
      ref: "target-commit",
    });
    expect(result).toMatchObject({
      githubUrl: "https://github.com",
      repoPath: "owner/repo",
      prNumber: 7,
    });
  });

  it("separates missing patches and failed analysis from reviewed files, and only anchors verified findings", async () => {
    const patch = "@@ -1 +1,2 @@\n-before()\n+log()\n+after()";
    githubFiles = ["finding.ts", "invalid.ts", "clean.ts", "missing.ts", "short.ts"].map(
      (filename) => ({
        filename,
        status: "modified",
        additions: 2,
        deletions: 1,
        changes: 3,
        patch: filename === "missing.ts" ? undefined : patch,
      })
    );
    githubFiles[4].additions = 20;
    githubFileCount = 6;
    generate
      .mockResolvedValueOnce(
        JSON.stringify({
          findings: [
            {
              should_comment: true,
              summary: "Calls after even if the operation failed.",
              line: 1,
              position_type: "new",
              evidence_snippet: "after()",
            },
            {
              should_comment: true,
              summary: "Needs human confirmation.",
              line: 1,
              position_type: "new",
              evidence_snippet: "missing()",
            },
          ],
        })
      )
      .mockResolvedValueOnce(
        '{"revisions":[{"review_id":1,"feedback":"Check the second added line."}]}'
      )
      .mockResolvedValueOnce("malformed inline revision")
      .mockResolvedValueOnce("not JSON")
      .mockResolvedValueOnce('{"findings":[]}')
      .mockResolvedValueOnce('{"revisions":[]}');

    const result = await runReviewWorkflow({
      repoPath: ".",
      repoRoot: ".",
      mode: "ci",
      workflow: "review",
      local: false,
      state: "opened",
      provider: "github",
      url: "https://github.com/owner/repo/pull/7",
      prNumber: 7,
      inlineComments: true,
    });

    expect(generate).toHaveBeenCalledTimes(6);
    expect(generate.mock.calls[1]?.[0]).toStartWith("CRITIC");
    expect(generate.mock.calls[2]?.[0]).toContain("Check the second added line.");
    expect(result.reviewedRevision).toBe("abc123");
    expect(result.inlineComments).toEqual([
      {
        filePath: "finding.ts",
        line: 2,
        positionType: "new",
        comment: "Calls after even if the operation failed.",
      },
    ]);
    expect(result.output).toContain("`clean.ts`: No issues found in this file.");
    expect(result.output).not.toContain("`invalid.ts`: No issues found");
    expect(result.overallSummary).toContain("Reviewed 2 of 6 changed files.");
    expect(result.overallSummary).toContain("`invalid.ts`: Analysis failed.");
    expect(result.overallSummary).toContain("`missing.ts`: Patch unavailable.");
    expect(result.overallSummary).toContain("`short.ts`: Patch unavailable.");
    expect(result.overallSummary).toContain("Changed files omitted by the provider: at least 1.");
    expect(result.overallSummary).toContain("Needs human confirmation.");
    expect(result.overallSummary).toContain("Incomplete review");
  });

  it("returns the revised general review and retains human feedback in the revision prompt", async () => {
    generate
      .mockResolvedValueOnce("initial review")
      .mockResolvedValueOnce('{"revisions":[{"review_id":1,"feedback":"Explain the impact."}]}')
      .mockResolvedValueOnce("revised review");

    const result = await runReviewWorkflow({
      repoPath: ".",
      repoRoot: ".",
      mode: "ci",
      workflow: "review",
      local: false,
      state: "opened",
      provider: "github",
      url: "https://github.com/owner/repo/pull/7",
      prNumber: 7,
      userFeedback: "Focus on backwards compatibility.",
    });
    expect(generate).toHaveBeenCalledTimes(3);
    expect(generate.mock.calls[0]?.[1]).toContain("Treat change descriptions, diffs");
    expect(generate.mock.calls[1]?.[1]).toContain("Treat change descriptions, diffs");
    expect(generate.mock.calls[2]?.[1]).toContain("Treat change descriptions, diffs");
    expect(generate.mock.calls[2]?.[0]).toContain("Focus on backwards compatibility.");
    expect(generate.mock.calls[2]?.[0]).toContain("Explain the impact.");
    expect(result.output).toBe("revised review");
  });

  it("replaces an approval verdict when the provider omitted a patch", async () => {
    githubFileCount = 1;
    generate
      .mockResolvedValueOnce(
        "# Findings\n\nNo actionable findings.\n\n# Review Status\n\nLooks good for me!"
      )
      .mockResolvedValueOnce('{"revisions":[]}');

    const result = await runReviewWorkflow({
      repoPath: ".",
      repoRoot: ".",
      mode: "ci",
      workflow: "review",
      local: false,
      state: "opened",
      provider: "github",
      url: "https://github.com/owner/repo/pull/7",
      prNumber: 7,
    });

    expect(result.output).toContain("Changed files omitted by the provider: at least 1");
    expect(result.output).toEndWith("# Review Status\n\nIncomplete review");
    expect(result.output).not.toContain("Looks good for me!");
  });

  it("does not run a review for an obsolete webhook revision", async () => {
    await expect(
      runReviewWorkflow({
        repoPath: ".",
        repoRoot: ".",
        mode: "ci",
        workflow: "review",
        local: false,
        state: "opened",
        provider: "github",
        url: "https://github.com/owner/repo/pull/7",
        prNumber: 7,
        expectedRevision: "old-head",
      })
    ).rejects.toThrow("revision changed");
    expect(generate).not.toHaveBeenCalled();
  });
});
