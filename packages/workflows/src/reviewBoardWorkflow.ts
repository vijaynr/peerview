import {
  createReviewBoardClient,
  createRuntimeLlmClient,
  createRuntimeReviewBoardClient,
  createRuntimeSvnClient,
  DEFAULT_REVIEW_AGENT_NAME,
  type LlmClient,
  loadSvnRepositoryGuidelines,
  loadWorkflowRuntime,
  normalizeReviewAgentNames,
  type ReviewBoardClient,
  type ReviewWorkflowEffect,
  type ReviewWorkflowInput,
  type ReviewWorkflowResponse,
  type ReviewWorkflowResult,
  runWorkflow,
  type WorkflowRuntime,
} from "@pv/core";
import { runParallelAgentReviews, runStandardReview } from "./reviewAgents.js";
import { createWorkflowPhaseReporter } from "./workflowEvents.js";

const WORKFLOW_NAME = "review";

type ReviewBoardContext = {
  requestId: number;
  request: Awaited<ReturnType<ReviewBoardClient["getReviewRequest"]>>;
  diffSet: { id: number; revision: number };
  files: Array<{ id: number; source_file: string; dest_file: string }>;
  rawDiff: string;
  guidelines?: string;
};

type ReviewWorkflowResponseInput = ReviewWorkflowResponse | undefined;

type ReviewBoardGraphState = {
  input: ReviewWorkflowInput;
  runtime: WorkflowRuntime | null;
  llm: LlmClient | null;
  rb: ReviewBoardClient | null;
  context: ReviewBoardContext | null;
  result: ReviewWorkflowResult | null;
  pendingFeedback: string;
  feedbackUsed: boolean;
};

function reportFeedbackRegeneration(input: Pick<ReviewWorkflowInput, "status">): void {
  input.status?.info("Regenerating review with your feedback...");
}

function reportInlineCommentLimitation(
  input: Pick<ReviewWorkflowInput, "inlineComments" | "status">
): void {
  if (input.inlineComments) {
    input.status?.warning(
      "Review Board inline diff comments are not supported yet. This review will post a summary comment only."
    );
  }
}

function assertResponseType(response: ReviewWorkflowResponseInput): ReviewWorkflowResponse {
  if (response?.type !== "review_feedback") {
    const actual = response?.type ?? "none";
    throw new Error(`Expected review workflow response "review_feedback", received "${actual}".`);
  }
  return response;
}

function shouldUseAgentProfiles(selectedAgents: string[]): boolean {
  return !(selectedAgents.length === 1 && selectedAgents[0] === DEFAULT_REVIEW_AGENT_NAME);
}

function buildReviewResult(args: {
  output: string;
  contextLabel: string;
  selectedAgents: string[];
  aggregated: boolean;
  agentResults?: ReviewWorkflowResult["agentResults"];
  rbUrl?: string;
  mrIid?: number;
  guidelines?: string;
}): ReviewWorkflowResult {
  return {
    output: args.output,
    contextLabel: args.contextLabel,
    selectedAgents: args.selectedAgents,
    aggregated: args.aggregated,
    inlineComments: [],
    agentResults: args.agentResults,
    rbUrl: args.rbUrl,
    mrIid: args.mrIid,
    guidelines: args.guidelines,
  };
}

function buildPromptContext(context: ReviewBoardContext) {
  return {
    mrContent: `${context.request.summary}\n\n${context.request.description}`,
    mrChanges: context.rawDiff || context.files.map((f) => f.dest_file).join("\n"),
    mrCommits: "N/A",
    guidelines: context.guidelines,
    contextLabel: `Review Request #${context.requestId}`,
  };
}

export async function runReviewBoardWorkflow(
  input: ReviewWorkflowInput & { userFeedback?: string }
): Promise<ReviewWorkflowResult> {
  reportInlineCommentLimitation(input);

  const initialState: ReviewBoardGraphState = {
    input,
    runtime: null,
    llm: null,
    rb: null,
    context: null,
    result: null,
    pendingFeedback: input.userFeedback ?? "",
    feedbackUsed: false,
  };

  const finalState = await runWorkflow<ReviewBoardGraphState>({
    initialState,
    steps: {
      init: async () => {
        const runtime = await loadWorkflowRuntime();
        const llm = createRuntimeLlmClient(runtime);
        const rb = createRuntimeReviewBoardClient(runtime);
        return { runtime, llm, rb };
      },
      loadContext: async (state) => {
        if (!state.rb) throw new Error("Review Board client not initialized");
        if (state.input.mrIid == null) throw new Error("mrIid not set");
        const rb = state.rb;
        const requestId = state.input.mrIid;
        const phaseReporter = createWorkflowPhaseReporter(WORKFLOW_NAME, state.input.events);
        phaseReporter.started("load_mr_context", "Loading Review Board context...");

        const request = await rb.getReviewRequest(requestId);
        const diffSet = await rb.getLatestDiffSet(requestId);
        if (!diffSet) {
          throw new Error(`No diffs found for review request #${requestId}`);
        }
        if (
          state.input.expectedRevision &&
          String(diffSet.revision) !== state.input.expectedRevision
        ) {
          throw new Error("Review Board diff revision changed before review.");
        }
        const files = await rb.getFileDiffs(requestId, diffSet.id);
        const rawDiff = await rb.getRawDiff(requestId, diffSet.revision);
        let guidelines: string | undefined;
        try {
          if (state.runtime) {
            guidelines = await loadSvnRepositoryGuidelines(createRuntimeSvnClient(state.runtime));
          }
        } catch {
          // Ignore errors fetching guidelines
        }

        phaseReporter.completed("load_mr_context", "Loaded Review Board context.");
        return { context: { requestId, request, diffSet, files, rawDiff, guidelines } };
      },
      generateReview: async (state) => {
        if (!state.llm) throw new Error("LLM client not initialized");
        if (!state.context) throw new Error("Context not loaded");
        const llm = state.llm;
        const context = state.context;
        const phaseReporter = createWorkflowPhaseReporter(WORKFLOW_NAME, state.input.events);
        const selectedAgents = normalizeReviewAgentNames(state.input.agentNames);
        const promptContext = buildPromptContext(context);
        phaseReporter.started(
          "generate_review",
          shouldUseAgentProfiles(selectedAgents) && selectedAgents.length > 1
            ? `Analyzing Review Board changes with ${selectedAgents.length} agents...`
            : "Analyzing Review Board changes..."
        );

        if (shouldUseAgentProfiles(selectedAgents)) {
          const parallelReview = await runParallelAgentReviews({
            selectedAgents,
            promptContext,
            repoRoot: state.input.repoRoot,
            llm,
            userFeedback: state.pendingFeedback,
          });

          phaseReporter.completed("generate_review", "Generated review analysis.");
          return {
            result: buildReviewResult({
              output: parallelReview.output,
              contextLabel: promptContext.contextLabel,
              selectedAgents,
              aggregated: parallelReview.aggregated,
              agentResults: parallelReview.agentResults,
              rbUrl: state.runtime?.rbUrl,
              mrIid: context.requestId,
              guidelines: context.guidelines,
            }),
          };
        }

        const reviewOutput = await runStandardReview({
          promptContext,
          repoRoot: state.input.repoRoot,
          llm,
          userFeedback: state.pendingFeedback,
        });

        phaseReporter.completed("generate_review", "Generated review analysis.");

        return {
          result: buildReviewResult({
            output: reviewOutput,
            contextLabel: promptContext.contextLabel,
            selectedAgents,
            aggregated: false,
            rbUrl: state.runtime?.rbUrl,
            mrIid: context.requestId,
            guidelines: context.guidelines,
          }),
        };
      },
    },
    routes: {
      init: "loadContext",
      loadContext: "generateReview",
      generateReview: "end",
    },
    start: "init",
    end: "end",
  });

  if (!finalState.result) throw new Error("Review workflow completed without a result");
  return finalState.result;
}

export async function* runInteractiveReviewBoardWorkflow(
  input: ReviewWorkflowInput & { userFeedback?: string }
): AsyncGenerator<ReviewWorkflowEffect, ReviewWorkflowResult, ReviewWorkflowResponseInput> {
  let feedback = input.userFeedback?.trim() ?? "";

  for (;;) {
    const result = await runReviewBoardWorkflow({
      ...input,
      userFeedback: feedback,
    });

    yield {
      type: "review_ready",
      result,
    };

    if (input.mode !== "interactive") {
      return result;
    }

    const response = assertResponseType(
      yield {
        type: "request_review_feedback",
        result,
      }
    );
    const nextFeedback = response.feedback?.trim() ?? "";
    if (!nextFeedback) {
      return result;
    }

    reportFeedbackRegeneration(input);
    feedback = nextFeedback;
  }
}

export async function maybePostReviewBoardComment(
  result: ReviewWorkflowResult,
  _mode: string,
  enabled: boolean,
  rbToken: string,
  beforePublish?: () => Promise<void>
): Promise<{ summaryNoteId?: string; inlineNoteIds: string[] } | null> {
  if (!enabled || !result.rbUrl || !result.mrIid) return null;

  const rb = createReviewBoardClient(result.rbUrl, rbToken);
  const requestId = result.mrIid;
  const summaryBody = result.overallSummary || result.output;
  const review = await rb.createReview(requestId, summaryBody);
  await beforePublish?.();
  await rb.publishReview(requestId, review.id);

  return { summaryNoteId: String(review.id), inlineNoteIds: [] };
}
