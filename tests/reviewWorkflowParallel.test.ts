import { beforeEach, describe, expect, it, mock } from "bun:test";
import type { ConditionalRoute, WorkflowStep } from "@pv/core";
import { makeCoreMock } from "./mocks.ts";

type RunWorkflowArgs<S = Record<string, unknown>> = {
  initialState: S;
  steps: Record<string, WorkflowStep<S>>;
  routes: Record<string, string | ConditionalRoute<S>>;
  start: string;
  end: string;
};

let startedAgents: string[] = [];
let aggregateCallCount = 0;
let criticPrompts: string[] = [];
let revisionPrompts: string[] = [];
let aggregatePrompt = "";
let aggregateOutput = "";
let criticResponse: string;
let agentDeferreds = new Map<
  string,
  { resolve: (value: string) => void; reject: (error: Error) => void; promise: Promise<string> }
>();

function createDeferred() {
  let resolve!: (value: string) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<string>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { resolve, reject, promise };
}

function getDeferred(agentName: string) {
  const existing = agentDeferreds.get(agentName);
  if (existing) {
    return existing;
  }
  const created = createDeferred();
  agentDeferreds.set(agentName, created);
  return created;
}

async function waitForAgentStarts(): Promise<void> {
  for (let attempt = 0; attempt < 10 && startedAgents.length < 2; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

mock.module("@pv/core", () =>
  makeCoreMock({
    DEFAULT_REVIEW_AGENT_NAME: "general",
    getCurrentBranch: async () => "feature/demo",
    getOriginRemoteUrl: async () => "https://gitlab.example.com/group/project.git",
    remoteToProjectPath: () => "group/project",
    loadPrompt: async (name: string) => {
      if (name === "review.txt") {
        return "STANDARD REVIEW\n{mr_changes}";
      }
      if (name === "review-aggregate.txt") {
        return Bun.file(
          new URL("../resources/prompts/review-aggregate.txt", import.meta.url)
        ).text();
      }
      if (name === "review-critic.txt") return "CRITIC";
      throw new Error(`unexpected prompt: ${name}`);
    },
    loadReviewAgentPrompt: async (name: string) => `AGENT:${name}\n{mr_changes}`,
    normalizeReviewAgentNames: (agentNames?: string[]) => {
      const values = (agentNames ?? ["general"]).map((name) => name.trim().toLowerCase());
      return Array.from(new Set(values.filter(Boolean)));
    },
    createRuntimeSvnClient: () => null,
    loadGitLabRepositoryGuidelines: async () => undefined,
    loadLocalRepositoryGuidelines: async () => undefined,
    loadSvnRepositoryGuidelines: async () => undefined,
    createRuntimeGitLabClient: () => ({
      getMergeRequest: async () => ({}),
      getMergeRequestDiffWithCoverage: async () => ({ changes: [], truncated: false }),
      getMergeRequestCommits: async () => [],
      findOpenMergeRequestBySourceBranch: async () => ({ iid: 1 }),
      getMergeRequestInlineComments: async () => [],
    }),
    createRuntimeLlmClient: () => ({
      generate: async (prompt: string) => {
        if (prompt.startsWith("CRITIC")) {
          criticPrompts.push(prompt);
          return criticResponse;
        }
        if (prompt.includes("Initial review and advisory critic feedback (JSON):")) {
          revisionPrompts.push(prompt);
          return "[Medium] a.ts:4 — revised security finding";
        }
        if (prompt.startsWith("AGENT:")) {
          const firstLine = prompt.split("\n", 1)[0];
          const agentName = firstLine.slice("AGENT:".length);
          startedAgents.push(agentName);
          return getDeferred(agentName).promise;
        }
        if (prompt.startsWith("You are the aggregation reviewer.")) {
          aggregateCallCount += 1;
          aggregatePrompt = prompt;
          return aggregateOutput;
        }
        return "single review";
      },
    }),
    loadWorkflowRuntime: async () => ({
      gitlabUrl: "https://gitlab.example.com",
      gitlabKey: "gitlab-key",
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

describe("parallel review workflow", () => {
  beforeEach(() => {
    startedAgents = [];
    aggregateCallCount = 0;
    criticPrompts = [];
    revisionPrompts = [];
    aggregatePrompt = "";
    aggregateOutput = "aggregated review";
    criticResponse = '{"revisions":[]}';
    agentDeferreds = new Map();
  });

  it("critiques both drafts, revises only the targeted agent, and aggregates the revisions", async () => {
    criticResponse = JSON.stringify({
      revisions: [
        { review_id: 1, feedback: "Cite the changed line that supports the finding." },
        { review_id: 7, feedback: "Unknown review ID; ignore this." },
      ],
    });
    const reviewPromise = runReviewWorkflow({
      repoPath: ".",
      repoRoot: ".",
      mode: "ci",
      workflow: "review",
      local: true,
      state: "opened",
      stdinDiff: "diff --git a/a.ts b/a.ts",
      agentNames: ["security", "clean-code"],
      agentMode: "multi",
    });

    await waitForAgentStarts();

    expect(startedAgents.sort()).toEqual(["clean-code", "security"]);
    expect(aggregateCallCount).toBe(0);
    expect(criticPrompts).toHaveLength(0);

    getDeferred("security").resolve("security finding");
    getDeferred("clean-code").resolve("[High] a.ts:4 — same issue, no broader impact shown");

    const result = await reviewPromise;
    expect(aggregateCallCount).toBe(1);
    expect(criticPrompts).toHaveLength(1);
    expect(criticPrompts[0]).toContain("diff --git a/a.ts b/a.ts");
    expect(criticPrompts[0]).toContain(
      '"review_id":1,"name":"security","output":"security finding"'
    );
    expect(criticPrompts[0]).toContain(
      '"review_id":2,"name":"clean-code","output":"[High] a.ts:4 — same issue'
    );
    expect(revisionPrompts).toHaveLength(1);
    expect(revisionPrompts[0]).toStartWith("AGENT:security");
    expect(revisionPrompts[0]).toContain("Cite the changed line");
    expect(aggregatePrompt).toContain("## security\n[Medium] a.ts:4 — revised security finding");
    expect(aggregatePrompt).toContain("## clean-code\n[High] a.ts:4 — same issue");
    expect(aggregatePrompt).toContain("Do not automatically choose the highest severity.");
    expect(aggregatePrompt).toContain(
      "Known review coverage:\nNo missing review coverage was reported."
    );
    expect(aggregatePrompt).not.toContain("Cite the changed line");
    expect(result).toMatchObject({
      output: "aggregated review",
      aggregated: true,
      selectedAgents: ["security", "clean-code"],
    });
    expect(result.agentResults).toEqual([
      { name: "security", output: "[Medium] a.ts:4 — revised security finding" },
      { name: "clean-code", output: "[High] a.ts:4 — same issue, no broader impact shown" },
    ]);
  });

  it("aggregates the successful draft when an agent fails and the critic response is malformed", async () => {
    criticResponse = "not JSON";
    aggregateOutput = "aggregated review\n\n# Review Status\n\nLooks good for me!";
    const reviewPromise = runReviewWorkflow({
      repoPath: ".",
      repoRoot: ".",
      mode: "ci",
      workflow: "review",
      local: true,
      state: "opened",
      stdinDiff: "diff --git a/a.ts b/a.ts",
      agentNames: ["security", "clean-code"],
      agentMode: "multi",
    });

    await waitForAgentStarts();

    getDeferred("security").resolve("security finding");
    getDeferred("clean-code").reject(new Error("agent boom"));

    const result = await reviewPromise;
    expect(criticPrompts).toHaveLength(1);
    expect(criticPrompts[0]).not.toContain('"name":"clean-code"');
    expect(revisionPrompts).toHaveLength(0);
    expect(aggregatePrompt).toContain(
      "Known review coverage:\nRequested agents that did not complete: clean-code."
    );
    expect(result.output).toContain("aggregated review");
    expect(result.output).toEndWith("# Review Status\n\nIncomplete review");
    expect(result.output).not.toContain("Looks good for me!");
    expect(result.agentResults).toEqual([
      { name: "security", output: "security finding" },
      { name: "clean-code", output: "", failed: true, error: "agent boom" },
    ]);
  });
});
