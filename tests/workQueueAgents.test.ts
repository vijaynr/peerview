import { beforeEach, describe, expect, it, mock } from "bun:test";
import type { ReviewWorkflowInput, WorkflowRuntime } from "@pv/core";
import { makeCoreMock, makeWorkflowsMock } from "./mocks.ts";

const gitLabResult = {
  output: "gitlab review",
  contextLabel: "MR !7",
  inlineComments: [],
  selectedAgents: ["general", "security"],
  aggregated: true,
};
const runReviewWorkflowMock = mock(async (_input: ReviewWorkflowInput) => gitLabResult);
const maybePostReviewCommentMock = mock(async () => null);
const runReviewBoardWorkflowMock = mock(async () => ({
  output: "rb review",
  contextLabel: "RR #42",
  inlineComments: [],
  selectedAgents: ["general", "security"],
  aggregated: true,
  rbUrl: "https://reviews.example.com",
  mrIid: 42,
}));
const maybePostReviewBoardCommentMock = mock(async () => null);
let gitLabHead = "first";

mock.module("@pv/workflows", () =>
  makeWorkflowsMock({
    runReviewWorkflow: runReviewWorkflowMock,
    maybePostReviewComment: maybePostReviewCommentMock,
    runReviewBoardWorkflow: runReviewBoardWorkflowMock,
    maybePostReviewBoardComment: maybePostReviewBoardCommentMock,
  })
);

mock.module("@pv/core", () =>
  makeCoreMock({
    logger: {
      success: () => {},
      error: () => {},
    },
    repoRootFromModule: () => "/mock/root",
    createRuntimeGitLabClient: () => ({
      getMergeRequest: async () => ({ diff_refs: { head_sha: gitLabHead } }),
    }),
    createRuntimeReviewBoardClient: () => ({
      getLatestDiffSet: async () => ({ revision: 3 }),
    }),
  })
);

const { WorkQueue } = await import("../packages/server/src/workQueue.js");

const runtime: WorkflowRuntime = {
  gitlabUrl: "https://gitlab.example.com",
  gitlabKey: "gitlab-key",
  githubToken: "github-token",
  svnRepositoryUrl: "",
  svnUsername: "",
  svnPassword: "",
  gitlabWebhookEnabled: true,
  githubWebhookEnabled: true,
  reviewboardWebhookEnabled: true,
  rbUrl: "https://reviews.example.com",
  rbToken: "rb-token",
  webhookConcurrency: 1,
  webhookQueueLimit: 10,
  webhookJobTimeoutMs: 1000,
  openaiApiUrl: "https://api.example.com/v1",
  openaiApiKey: "openai-key",
  openaiModel: "gpt-4o",
  defaultReviewAgents: ["general", "security"],
};

const nextTick = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("WorkQueue reviews", () => {
  beforeEach(() => {
    gitLabHead = "first";
    runReviewWorkflowMock.mockReset().mockResolvedValue(gitLabResult);
    maybePostReviewCommentMock.mockClear();
  });

  it("passes configured default agents and the resolved revision into GitLab review jobs", async () => {
    const queue = new WorkQueue(runtime);

    queue.enqueue("gitlab", "group/project", 7);
    await nextTick();

    expect(runReviewWorkflowMock).toHaveBeenCalledTimes(1);
    expect(runReviewWorkflowMock.mock.calls[0]?.[0]).toMatchObject({
      agentNames: ["general", "security"],
      agentMode: "multi",
      mrIid: 7,
      expectedRevision: "first",
    });
    expect(maybePostReviewCommentMock).toHaveBeenCalledTimes(1);
  });

  it("passes configured default agents into Review Board review jobs", async () => {
    const queue = new WorkQueue(runtime);

    queue.enqueue("reviewboard", "demo-repo", 42);
    await nextTick();

    expect(runReviewBoardWorkflowMock).toHaveBeenCalledTimes(1);
    expect(runReviewBoardWorkflowMock.mock.calls[0]?.[0]).toMatchObject({
      agentNames: ["general", "security"],
      agentMode: "multi",
      mrIid: 42,
      provider: "reviewboard",
      expectedRevision: "3",
    });
    expect(maybePostReviewBoardCommentMock).toHaveBeenCalledTimes(1);
  });

  it("coalesces repeated deliveries and repeated revisions, including completed jobs", async () => {
    const queue = new WorkQueue(runtime);
    const jobId = queue.enqueue("gitlab", "group/project", 7, {
      deliveryId: "delivery-1",
      revision: "first",
    });
    expect(queue.enqueue("gitlab", "group/project", 7, { deliveryId: "delivery-1" })).toBe(jobId);
    await nextTick();
    expect(
      queue.enqueue("gitlab", "group/project", 7, {
        deliveryId: "delivery-2",
        revision: "first",
      })
    ).toBe(jobId);
    expect(runReviewWorkflowMock).toHaveBeenCalledTimes(1);
    expect(maybePostReviewCommentMock).toHaveBeenCalledTimes(1);
  });

  it("does not publish a review after the request head changes", async () => {
    runReviewWorkflowMock.mockImplementationOnce(async () => {
      gitLabHead = "second";
      return gitLabResult;
    });
    const queue = new WorkQueue(runtime);
    queue.enqueue("gitlab", "group/project", 7, { revision: "first" });
    await nextTick();
    expect(queue.getStatus().completed).toBe(1);
    expect(maybePostReviewCommentMock).not.toHaveBeenCalled();
  });

  it("does not publish when a timed-out model call eventually finishes", async () => {
    const review = Promise.withResolvers<typeof gitLabResult>();
    let markTimedOut: () => void = () => {};
    const timedOut = new Promise<void>((resolve) => {
      markTimedOut = resolve;
    });
    runReviewWorkflowMock.mockImplementationOnce(() => review.promise);
    const queue = new WorkQueue({ ...runtime, webhookJobTimeoutMs: 5 });
    queue.enqueue("gitlab", "group/project", 7, { revision: "first" });
    setTimeout(markTimedOut, 20);
    await timedOut;
    expect(queue.getStatus().completed).toBe(1);
    review.resolve(gitLabResult);
    await nextTick();
    expect(maybePostReviewCommentMock).not.toHaveBeenCalled();
  });
});
