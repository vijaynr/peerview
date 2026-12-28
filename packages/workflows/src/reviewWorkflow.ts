import type {
  ReviewWorkflowEffect,
  ReviewWorkflowInput,
  ReviewWorkflowResponse,
  ReviewWorkflowResult,
} from "@pv/core";
import {
  assert,
  createRuntimeGitHubClient,
  createRuntimeGitLabClient,
  createRuntimeLlmClient,
  createRuntimeSvnClient,
  DEFAULT_REVIEW_AGENT_NAME,
  type GitHubClient,
  type GitLabClient,
  type GitLabInlineComment,
  getCurrentBranch,
  getOriginRemoteUrl,
  type LlmClient,
  loadGitHubRepositoryGuidelines,
  loadGitLabRepositoryGuidelines,
  loadLocalRepositoryGuidelines,
  loadSvnRepositoryGuidelines,
  loadWorkflowRuntime,
  normalizeReviewAgentNames,
  remoteToGitHubRepoPath,
  remoteToProjectPath,
  runWorkflow,
  type WorkflowRuntime,
} from "@pv/core";
import {
  fillAggregateTemplate,
  type ReviewPromptContext,
  runParallelAgentReviews,
  runStandardReview,
} from "./reviewAgents.js";
import { loadReviewCriticPrompt, runCritiquedReview } from "./reviewCritic.js";
import {
  buildChatPrompt,
  buildInlineReviewPrompt,
  extractJsonObject,
  injectMergeRequestContextIntoTemplate,
  parseDiffHunks,
  resolveGitLabBaseUrl,
  resolveInlinePosition,
} from "./reviewWorkflowHelper.js";
import { createWorkflowPhaseReporter } from "./workflowEvents.js";

export type {
  ReviewChatContext,
  ReviewChatHistoryEntry,
  ReviewWorkflowEffect,
  ReviewWorkflowInput,
  ReviewWorkflowResponse,
  ReviewWorkflowResult,
} from "@pv/core";

type RemoteMrContext = {
  projectPath: string;
  mrIid: number;
  mr: Awaited<ReturnType<GitLabClient["getMergeRequest"]>>;
  changes: Awaited<ReturnType<GitLabClient["getMergeRequestChanges"]>>;
  truncated: boolean;
  commits: Awaited<ReturnType<GitLabClient["getMergeRequestCommits"]>>;
  guidelines?: string;
};

type RemotePrContext = {
  repoPath: string;
  prNumber: number;
  pr: Awaited<ReturnType<GitHubClient["getPullRequest"]>>;
  files: Awaited<ReturnType<GitHubClient["getPullRequestFiles"]>>;
  commits: Awaited<ReturnType<GitHubClient["getPullRequestCommits"]>>;
  guidelines?: string;
};

type ReviewGraphState = {
  input: ReviewWorkflowInput;
  runtime: WorkflowRuntime | null;
  llm: LlmClient | null;
  gitlab: GitLabClient | null;
  remoteContext: RemoteMrContext | null;
  result: ReviewWorkflowResult | null;
  pendingFeedback: string;
  feedbackUsed: boolean;
};

const WORKFLOW_NAME = "review";
type ReviewWorkflowResponseInput = ReviewWorkflowResponse | undefined;

function reportFeedbackRegeneration(input: Pick<ReviewWorkflowInput, "status">): void {
  input.status?.info("Regenerating review with your feedback...");
}

function reportInlineCommentLimitation(input: Pick<ReviewWorkflowInput, "status">): void {
  input.status?.warning(
    "Multi-agent review does not support inline comments yet. This run will post a summary comment only."
  );
}

function assertResponseType(response: ReviewWorkflowResponseInput): ReviewWorkflowResponse {
  if (response?.type !== "review_feedback") {
    const actual = response?.type ?? "none";
    throw new Error(`Expected review workflow response "review_feedback", received "${actual}".`);
  }
  return response;
}

function assertRuntime(runtime: WorkflowRuntime | null): WorkflowRuntime {
  return assert(runtime, "Workflow runtime not initialized.");
}

function assertLlm(llm: LlmClient | null): LlmClient {
  return assert(llm, "LLM client not initialized.");
}

function assertGitLab(gitlab: GitLabClient | null): GitLabClient {
  return assert(gitlab, "GitLab client not initialized.");
}

function assertRemoteContext(context: RemoteMrContext | null): RemoteMrContext {
  return assert(context, "Merge request context not initialized.");
}

function shouldUseAgentProfiles(selectedAgents: string[]): boolean {
  return !(selectedAgents.length === 1 && selectedAgents[0] === DEFAULT_REVIEW_AGENT_NAME);
}

function buildReviewResult(args: {
  output: string;
  contextLabel: string;
  selectedAgents: string[];
  aggregated: boolean;
  inlineComments?: ReviewWorkflowResult["inlineComments"];
  overallSummary?: string;
  reviewedRevision?: string;
  agentResults?: ReviewWorkflowResult["agentResults"];
  mrIid?: number;
  prNumber?: number;
  projectPath?: string;
  repoPath?: string;
  gitlabUrl?: string;
  githubUrl?: string;
  rbUrl?: string;
  guidelines?: string;
}): ReviewWorkflowResult {
  return {
    output: args.output,
    contextLabel: args.contextLabel,
    selectedAgents: args.selectedAgents,
    aggregated: args.aggregated,
    inlineComments: args.inlineComments ?? [],
    overallSummary: args.overallSummary,
    reviewedRevision: args.reviewedRevision,
    agentResults: args.agentResults,
    mrIid: args.mrIid,
    prNumber: args.prNumber,
    projectPath: args.projectPath,
    repoPath: args.repoPath,
    gitlabUrl: args.gitlabUrl,
    githubUrl: args.githubUrl,
    rbUrl: args.rbUrl,
    guidelines: args.guidelines,
  };
}

function createPromptContextFromRemoteContext(remoteContext: RemoteMrContext): ReviewPromptContext {
  const files = gitLabInlineFiles(remoteContext.changes);
  const coverageWarning = describeIncompletePatches(
    files,
    gitLabFileCount(remoteContext.mr),
    remoteContext.truncated
  );
  return {
    mrContent: JSON.stringify(remoteContext.mr, null, 2),
    mrChanges: describeReviewChanges(remoteContext.changes, coverageWarning),
    mrCommits: JSON.stringify(remoteContext.commits, null, 2),
    guidelines: remoteContext.guidelines,
    contextLabel: `MR !${remoteContext.mrIid} (${remoteContext.projectPath})`,
    coverageWarning,
  };
}

function createPromptContextFromRemotePrContext(
  remoteContext: RemotePrContext
): ReviewPromptContext {
  const files = gitHubInlineFiles(remoteContext.files);
  const coverageWarning = describeIncompletePatches(files, remoteContext.pr.changed_files);
  return {
    mrContent: JSON.stringify(remoteContext.pr, null, 2),
    mrChanges: describeReviewChanges(remoteContext.files, coverageWarning),
    mrCommits: JSON.stringify(remoteContext.commits, null, 2),
    guidelines: remoteContext.guidelines,
    contextLabel: `PR #${remoteContext.prNumber} (${remoteContext.repoPath})`,
    coverageWarning,
  };
}

function describeReviewChanges(changes: unknown, coverageWarning?: string): string {
  const patches = JSON.stringify(changes, null, 2);
  if (!coverageWarning) return patches;
  return [
    coverageWarning,
    "Limit conclusions to the available patches. Do not report an unreviewed file as clean or give an overall merge-ready status.",
    patches,
  ].join("\n\n");
}

async function resolveRemoteMrContext(
  input: ReviewWorkflowInput,
  gitlab: GitLabClient,
  runtime: WorkflowRuntime
): Promise<RemoteMrContext> {
  const repoUrl = input.url ?? (await getOriginRemoteUrl(input.repoPath));
  const projectPath = remoteToProjectPath(repoUrl);

  let mrIid: number;
  if (typeof input.mrIid === "number" && Number.isFinite(input.mrIid)) {
    mrIid = input.mrIid;
  } else if (input.mode === "ci") {
    const currentBranch = await getCurrentBranch(input.repoPath);
    const found = await gitlab.findOpenMergeRequestBySourceBranch(projectPath, currentBranch);
    if (!found) {
      throw new Error(`No open merge request found for current branch '${currentBranch}'.`);
    }
    mrIid = found.iid;
  } else {
    throw new Error(
      "Interactive mode requires a selected merge request iid from the command layer."
    );
  }

  const phaseReporter = createWorkflowPhaseReporter(WORKFLOW_NAME, input.events);
  phaseReporter.started("load_mr_context", "Loading merge request context...");
  const mr = await gitlab.getMergeRequest(projectPath, mrIid);
  if (input.expectedRevision && mr.diff_refs?.head_sha !== input.expectedRevision) {
    throw new Error("Merge request revision changed before review.");
  }
  const [{ changes, truncated }, commits] = await Promise.all([
    gitlab.getMergeRequestDiffWithCoverage(projectPath, mrIid),
    gitlab.getMergeRequestCommits(projectPath, mrIid),
  ]);

  let guidelines: string | undefined;
  try {
    const ref = mr.diff_refs?.start_sha || mr.target_branch;
    guidelines =
      (ref
        ? await loadGitLabRepositoryGuidelines({
            gitlab,
            projectPath: mr.target_project_id ? String(mr.target_project_id) : projectPath,
            ref,
          })
        : undefined) ?? (await loadSvnRepositoryGuidelines(createRuntimeSvnClient(runtime)));
  } catch {
    // Ignore errors fetching guidelines
  }

  phaseReporter.completed("load_mr_context", "Loaded merge request context.");

  return { projectPath, mrIid, mr, changes, truncated, commits, guidelines };
}

async function resolveRemotePrContext(
  input: ReviewWorkflowInput,
  github: GitHubClient,
  runtime: WorkflowRuntime
): Promise<RemotePrContext> {
  const repoUrl = input.url ?? (await getOriginRemoteUrl(input.repoPath));
  const repoPath = remoteToGitHubRepoPath(repoUrl);

  let prNumber: number;
  if (typeof input.prNumber === "number" && Number.isFinite(input.prNumber)) {
    prNumber = input.prNumber;
  } else if (input.mode === "ci") {
    const currentBranch = await getCurrentBranch(input.repoPath);
    const found = await github.findOpenPullRequestByHead(repoPath, currentBranch);
    if (!found) {
      throw new Error(`No open pull request found for current branch '${currentBranch}'.`);
    }
    prNumber = found.number;
  } else {
    throw new Error(
      "Interactive mode requires a selected pull request number from the command layer."
    );
  }

  const phaseReporter = createWorkflowPhaseReporter(WORKFLOW_NAME, input.events);
  phaseReporter.started("load_mr_context", "Loading pull request context...");
  const pr = await github.getPullRequest(repoPath, prNumber);
  if (input.expectedRevision && pr.head?.sha !== input.expectedRevision) {
    throw new Error("Pull request revision changed before review.");
  }
  const [files, commits] = await Promise.all([
    github.getPullRequestFiles(repoPath, prNumber),
    github.getPullRequestCommits(repoPath, prNumber),
  ]);

  let guidelines: string | undefined;
  try {
    const ref = pr.base?.sha || pr.base?.ref;
    guidelines =
      (ref
        ? await loadGitHubRepositoryGuidelines({
            github,
            repoPath: pr.base.repo?.full_name ?? repoPath,
            ref,
          })
        : undefined) ?? (await loadSvnRepositoryGuidelines(createRuntimeSvnClient(runtime)));
  } catch {
    // Ignore errors fetching guidelines
  }

  phaseReporter.completed("load_mr_context", "Loaded pull request context.");

  return { repoPath, prNumber, pr, files, commits, guidelines };
}

type InlineFile = { filePath: string; diffText?: string };

function gitLabInlineFiles(changes: RemoteMrContext["changes"]): InlineFile[] {
  return changes.map((change) => ({
    filePath: change.new_path || change.old_path || "(unknown file)",
    diffText: change.collapsed || change.too_large ? undefined : change.diff,
  }));
}

function gitLabFileCount(mr: RemoteMrContext["mr"]): number | undefined {
  const count = Number.parseInt(mr.changes_count ?? "", 10);
  if (!Number.isFinite(count)) return undefined;
  return String(mr.changes_count).endsWith("+") ? count + 1 : count;
}

function gitHubInlineFiles(files: RemotePrContext["files"]): InlineFile[] {
  return files.map((file) => {
    const hunks = parseDiffHunks(file.patch ?? "");
    const additions = hunks.reduce((sum, hunk) => sum + hunk.newChangedLines.length, 0);
    const deletions = hunks.reduce((sum, hunk) => sum + hunk.oldChangedLines.length, 0);
    const incomplete = additions < file.additions || deletions < file.deletions;
    return { filePath: file.filename, diffText: incomplete ? undefined : file.patch };
  });
}

const TRUNCATED_DIFF = "The provider reported a truncated diff. Additional changes may be missing.";

function describeIncompletePatches(
  files: InlineFile[],
  expectedFiles?: number,
  truncated = false
): string | undefined {
  const missing = files.filter((file) => !file.diffText?.trim());
  const omitted = Math.max(0, (expectedFiles ?? 0) - files.length);
  if (!missing.length && !omitted && !truncated) return undefined;
  const details = missing.map((file) => `- Patch unavailable: \`${file.filePath}\``);
  if (omitted) details.push(`- Changed files omitted by the provider: at least ${omitted}.`);
  if (truncated) details.push(`- ${TRUNCATED_DIFF}`);
  return [
    "## Review Coverage",
    "",
    "Review is incomplete. Only available patches can be assessed.",
    ...details,
  ].join("\n");
}

export async function reviewInlineFiles(args: {
  files: InlineFile[];
  existingByFile: Map<string, GitLabInlineComment[]>;
  llm: LlmClient;
  mrContent: string;
  mrCommits: string;
  userFeedback?: string;
  guidelines?: string;
  expectedFiles?: number;
  truncated?: boolean;
  repoRoot?: string;
}): Promise<
  Pick<ReviewWorkflowResult, "output" | "overallSummary" | "inlineComments"> & {
    findingSummaries: string[];
  }
> {
  const inlineComments: ReviewWorkflowResult["inlineComments"] = [];
  const findings: Array<{ summary: string; reportLine: string }> = [];
  const cleanFiles: string[] = [];
  const missingPatches: string[] = [];
  const failedFiles: string[] = [];
  let reviewed = 0;
  const criticPrompt = await loadReviewCriticPrompt(args.repoRoot ?? ".");

  for (const { filePath, diffText } of args.files) {
    const hunks = parseDiffHunks(diffText ?? "");
    if (
      !diffText ||
      !hunks.some((hunk) => hunk.newChangedLines.length || hunk.oldChangedLines.length)
    ) {
      missingPatches.push(filePath);
      continue;
    }

    const context = {
      filePath,
      diffText,
      mrContent: args.mrContent,
      mrCommits: args.mrCommits,
      existingInlineComments: args.existingByFile.get(filePath) ?? [],
      userFeedback: args.userFeedback,
      guidelines: args.guidelines,
    };
    const rawFindings = await runCritiquedReview({
      name: DEFAULT_REVIEW_AGENT_NAME,
      prompt: buildInlineReviewPrompt(context),
      context,
      criticPrompt,
      llm: args.llm,
      isValidRevision: (text) => parseInlineFindings(text) !== undefined,
    })
      .then(parseInlineFindings)
      .catch(() => undefined);
    if (!rawFindings) {
      failedFiles.push(filePath);
      continue;
    }

    reviewed += 1;
    const actionable = rawFindings.filter((finding) => finding.should_comment);
    if (!actionable.length) cleanFiles.push(filePath);
    for (const finding of actionable) {
      const resolved = resolveInlinePosition(
        finding.line,
        finding.position_type,
        finding.evidence_snippet,
        hunks
      );
      const location = resolved
        ? `${resolved[1]} line ${resolved[0]}`
        : "summary only: could not verify the changed line";
      const severity = typeof finding.severity === "string" ? `[${finding.severity}] ` : "";
      const summary = finding.summary?.trim() ?? "";
      const fix = typeof finding.suggested_fix === "string" ? finding.suggested_fix.trim() : "";
      findings.push({
        summary,
        reportLine: `- \`${filePath}\` (${location}): ${severity}${summary}${fix ? ` | Suggested fix: ${fix}` : ""}`,
      });
      if (resolved) {
        inlineComments.push({
          filePath,
          line: resolved[0],
          positionType: resolved[1],
          comment: fix ? `${summary}\n\nSuggested fix:\n${fix}` : summary,
        });
      }
    }
  }

  const expected = Math.max(args.files.length, args.expectedFiles ?? 0);
  const coverage = [
    ...missingPatches.map((path) => `- \`${path}\`: Patch unavailable.`),
    ...failedFiles.map((path) => `- \`${path}\`: Analysis failed.`),
  ];
  if (expected > args.files.length) {
    coverage.push(
      `- Changed files omitted by the provider: at least ${expected - args.files.length}.`
    );
  }
  if (args.truncated) coverage.push(`- ${TRUNCATED_DIFF}`);
  const overallSummary = [
    "## Overall Summary",
    "",
    `Reviewed ${reviewed} of ${expected} changed files.`,
  ];
  if (coverage.length) overallSummary.push("", ...coverage);
  if (findings.length) overallSummary.push("", ...findings.map((finding) => finding.reportLine));
  overallSummary.push(
    "",
    "## Overall Status",
    reviewed < expected || reviewed === 0 || args.truncated
      ? "Incomplete review — some changes could not be assessed."
      : findings.length
        ? "Discussion needed — findings require review."
        : "No actionable findings in the reviewed files."
  );

  return {
    output: cleanFiles.length
      ? [
          ...overallSummary,
          "",
          "## Files with no actionable findings",
          "",
          ...cleanFiles.map((path) => `- \`${path}\`: No issues found in this file.`),
        ].join("\n")
      : overallSummary.join("\n"),
    overallSummary: overallSummary.join("\n"),
    inlineComments,
    findingSummaries: findings.map((finding) => finding.summary),
  };
}

type InlineFinding = Record<string, unknown> & {
  should_comment: boolean;
  summary?: string;
};

function parseInlineFindings(text: string): InlineFinding[] | undefined {
  const findings = extractJsonObject(text).findings;
  return Array.isArray(findings) && findings.every(isInlineFinding) ? findings : undefined;
}

function isInlineFinding(value: unknown): value is InlineFinding {
  if (!value || typeof value !== "object") return false;
  const finding = value as Record<string, unknown>;
  if (typeof finding.should_comment !== "boolean") return false;
  return (
    !finding.should_comment ||
    (typeof finding.summary === "string" && Boolean(finding.summary.trim()))
  );
}

async function buildInlineRemoteReview(
  input: ReviewWorkflowInput,
  gitlab: GitLabClient,
  llm: LlmClient,
  gitlabUrl: string,
  projectPath: string,
  mrIid: number,
  mr: RemoteMrContext["mr"],
  changes: RemoteMrContext["changes"],
  truncated: boolean,
  commits: unknown,
  userFeedback?: string,
  guidelines?: string
): Promise<ReviewWorkflowResult> {
  const existingInlineComments = await gitlab.getMergeRequestInlineComments(projectPath, mrIid);
  const existingByFile = new Map<string, GitLabInlineComment[]>();
  for (const comment of existingInlineComments) {
    const items = existingByFile.get(comment.filePath) ?? [];
    items.push(comment);
    existingByFile.set(comment.filePath, items);
  }

  return buildReviewResult({
    ...(await reviewInlineFiles({
      files: gitLabInlineFiles(changes),
      existingByFile,
      llm,
      mrContent: JSON.stringify(mr, null, 2),
      mrCommits: JSON.stringify(commits, null, 2),
      userFeedback: userFeedback ?? input.userFeedback,
      guidelines,
      expectedFiles: gitLabFileCount(mr),
      truncated,
      repoRoot: input.repoRoot,
    })),
    contextLabel: `MR !${mrIid} (${projectPath})`,
    reviewedRevision: mr.diff_refs?.head_sha,
    mrIid,
    projectPath,
    gitlabUrl,
    guidelines,
    selectedAgents: [DEFAULT_REVIEW_AGENT_NAME],
    aggregated: false,
  });
}

async function buildInlineGitHubReview(
  input: ReviewWorkflowInput,
  github: GitHubClient,
  llm: LlmClient,
  repoPath: string,
  prNumber: number,
  pr: RemotePrContext["pr"],
  files: RemotePrContext["files"],
  commits: unknown,
  userFeedback?: string,
  guidelines?: string
): Promise<ReviewWorkflowResult> {
  const existingInlineComments = await github.listReviewComments(repoPath, prNumber);
  const existingByFile = new Map<string, GitLabInlineComment[]>();
  for (const comment of existingInlineComments) {
    const items = existingByFile.get(comment.filePath) ?? [];
    items.push({
      discussionId: String(comment.id),
      noteId: comment.id,
      filePath: comment.filePath,
      line: comment.line,
      endLine: comment.endLine,
      positionType: comment.side === "LEFT" ? "old" : "new",
      body: comment.body,
      resolved: false,
    });
    existingByFile.set(comment.filePath, items);
  }

  return buildReviewResult({
    ...(await reviewInlineFiles({
      files: gitHubInlineFiles(files),
      existingByFile,
      llm,
      mrContent: JSON.stringify(pr, null, 2),
      mrCommits: JSON.stringify(commits, null, 2),
      userFeedback: userFeedback ?? input.userFeedback,
      guidelines,
      expectedFiles: pr.changed_files,
      repoRoot: input.repoRoot,
    })),
    contextLabel: `PR #${prNumber} (${repoPath})`,
    reviewedRevision: pr.head?.sha,
    prNumber,
    repoPath,
    githubUrl: "https://github.com",
    guidelines,
    selectedAgents: [DEFAULT_REVIEW_AGENT_NAME],
    aggregated: false,
  });
}

async function generateRemoteReviewResult(
  input: ReviewWorkflowInput,
  gitlab: GitLabClient,
  llm: LlmClient,
  runtime: WorkflowRuntime,
  gitlabUrl: string,
  remoteContext?: RemoteMrContext,
  userFeedback?: string
): Promise<ReviewWorkflowResult> {
  const phaseReporter = createWorkflowPhaseReporter(WORKFLOW_NAME, input.events);

  const { projectPath, mrIid, mr, changes, truncated, commits, guidelines } =
    remoteContext ?? (await resolveRemoteMrContext(input, gitlab, runtime));
  const selectedAgents = normalizeReviewAgentNames(input.agentNames);
  const useAgentProfiles = shouldUseAgentProfiles(selectedAgents);

  if (input.inlineComments && useAgentProfiles) {
    reportInlineCommentLimitation(input);
  }

  if (input.inlineComments && !useAgentProfiles) {
    phaseReporter.started(
      "generate_review",
      useAgentProfiles && selectedAgents.length > 1
        ? `Generating review with ${selectedAgents.length} agents...`
        : "Generating review..."
    );
    const inlineResult = await buildInlineRemoteReview(
      input,
      gitlab,
      llm,
      gitlabUrl,
      projectPath,
      mrIid,
      mr,
      changes,
      truncated,
      commits,
      userFeedback,
      guidelines
    );
    phaseReporter.completed("generate_review", "Review generated.");
    return { ...inlineResult, guidelines };
  }

  const promptContext = createPromptContextFromRemoteContext({
    projectPath,
    mrIid,
    mr,
    changes,
    truncated,
    commits,
    guidelines,
  });

  phaseReporter.started(
    "generate_review",
    useAgentProfiles && selectedAgents.length > 1
      ? `Generating review with ${selectedAgents.length} agents...`
      : "Generating review..."
  );

  if (useAgentProfiles) {
    const parallelReview = await runParallelAgentReviews({
      selectedAgents,
      promptContext,
      repoRoot: input.repoRoot,
      llm,
      userFeedback: userFeedback ?? input.userFeedback,
    });
    phaseReporter.completed("generate_review", "Review generated.");

    return buildReviewResult({
      output: parallelReview.output,
      contextLabel: promptContext.contextLabel,
      selectedAgents,
      aggregated: parallelReview.aggregated,
      agentResults: parallelReview.agentResults,
      mrIid,
      projectPath,
      gitlabUrl,
      guidelines,
    });
  }

  const output = await runStandardReview({
    promptContext,
    repoRoot: input.repoRoot,
    llm,
    userFeedback: userFeedback ?? input.userFeedback,
  });
  phaseReporter.completed("generate_review", "Review generated.");

  return buildReviewResult({
    output,
    contextLabel: promptContext.contextLabel,
    selectedAgents,
    aggregated: false,
    mrIid,
    projectPath,
    gitlabUrl,
    guidelines,
  });
}

async function generateGitHubRemoteReviewResult(
  input: ReviewWorkflowInput,
  github: GitHubClient,
  llm: LlmClient,
  runtime: WorkflowRuntime,
  remoteContext?: RemotePrContext,
  userFeedback?: string
): Promise<ReviewWorkflowResult> {
  const phaseReporter = createWorkflowPhaseReporter(WORKFLOW_NAME, input.events);
  const { repoPath, prNumber, pr, files, commits, guidelines } =
    remoteContext ?? (await resolveRemotePrContext(input, github, runtime));
  const selectedAgents = normalizeReviewAgentNames(input.agentNames);
  const useAgentProfiles = shouldUseAgentProfiles(selectedAgents);

  if (input.inlineComments && useAgentProfiles) {
    reportInlineCommentLimitation(input);
  }

  if (input.inlineComments && !useAgentProfiles) {
    phaseReporter.started(
      "generate_review",
      useAgentProfiles && selectedAgents.length > 1
        ? `Generating review with ${selectedAgents.length} agents...`
        : "Generating review..."
    );
    const inlineResult = await buildInlineGitHubReview(
      input,
      github,
      llm,
      repoPath,
      prNumber,
      pr,
      files,
      commits,
      userFeedback,
      guidelines
    );
    phaseReporter.completed("generate_review", "Review generated.");
    return { ...inlineResult, guidelines };
  }

  const promptContext = createPromptContextFromRemotePrContext({
    repoPath,
    prNumber,
    pr,
    files,
    commits,
    guidelines,
  });

  phaseReporter.started(
    "generate_review",
    useAgentProfiles && selectedAgents.length > 1
      ? `Generating review with ${selectedAgents.length} agents...`
      : "Generating review..."
  );

  if (useAgentProfiles) {
    const parallelReview = await runParallelAgentReviews({
      selectedAgents,
      promptContext,
      repoRoot: input.repoRoot,
      llm,
      userFeedback: userFeedback ?? input.userFeedback,
    });
    phaseReporter.completed("generate_review", "Review generated.");

    return buildReviewResult({
      output: parallelReview.output,
      contextLabel: promptContext.contextLabel,
      selectedAgents,
      aggregated: parallelReview.aggregated,
      agentResults: parallelReview.agentResults,
      prNumber,
      repoPath,
      githubUrl: "https://github.com",
      guidelines,
    });
  }

  const output = await runStandardReview({
    promptContext,
    repoRoot: input.repoRoot,
    llm,
    userFeedback: userFeedback ?? input.userFeedback,
  });
  phaseReporter.completed("generate_review", "Review generated.");

  return buildReviewResult({
    output,
    contextLabel: promptContext.contextLabel,
    selectedAgents,
    aggregated: false,
    prNumber,
    repoPath,
    githubUrl: "https://github.com",
    guidelines,
  });
}

async function buildLocalPrompt(
  input: ReviewWorkflowInput,
  llm: LlmClient,
  runtime: WorkflowRuntime,
  userFeedback?: string
): Promise<ReviewWorkflowResult> {
  const phaseReporter = createWorkflowPhaseReporter(WORKFLOW_NAME, input.events);
  const diff = input.stdinDiff?.trim() ?? "";
  if (!diff) {
    throw new Error("No diff provided for local review. Use: git diff | cr review --local");
  }

  let guidelines: string | undefined;
  try {
    guidelines =
      (await loadLocalRepositoryGuidelines(input.repoPath)) ??
      (await loadSvnRepositoryGuidelines(createRuntimeSvnClient(runtime)));
  } catch {
    // ignore
  }

  const selectedAgents = normalizeReviewAgentNames(input.agentNames);
  const useAgentProfiles = shouldUseAgentProfiles(selectedAgents);
  const promptContext: ReviewPromptContext = {
    mrContent: "(Local review)",
    mrChanges: diff,
    mrCommits: "(N/A)",
    guidelines,
    contextLabel: "local diff",
  };

  phaseReporter.started(
    "local_review",
    useAgentProfiles && selectedAgents.length > 1
      ? `Reviewing local changes with ${selectedAgents.length} agents...`
      : "Reviewing local changes..."
  );

  if (useAgentProfiles) {
    const parallelReview = await runParallelAgentReviews({
      selectedAgents,
      promptContext,
      repoRoot: input.repoRoot,
      llm,
      userFeedback: userFeedback ?? input.userFeedback,
    });
    phaseReporter.completed("local_review", "Local review generated.");
    return buildReviewResult({
      output: parallelReview.output,
      contextLabel: promptContext.contextLabel,
      selectedAgents,
      aggregated: parallelReview.aggregated,
      agentResults: parallelReview.agentResults,
      guidelines,
    });
  }

  const output = await runStandardReview({
    promptContext,
    repoRoot: input.repoRoot,
    llm,
    userFeedback: userFeedback ?? input.userFeedback,
  });
  phaseReporter.completed("local_review", "Local review generated.");

  return buildReviewResult({
    output,
    contextLabel: promptContext.contextLabel,
    selectedAgents,
    aggregated: false,
    guidelines,
  });
}

async function initializeRuntimeNode(state: {
  input: ReviewWorkflowInput;
}): Promise<{ runtime: WorkflowRuntime }> {
  const runtime = await loadWorkflowRuntime();
  return {
    runtime: {
      ...runtime,
      gitlabUrl: resolveGitLabBaseUrl(runtime.gitlabUrl, state.input),
    },
  };
}

async function validateLlmConfigNode(state: {
  runtime: WorkflowRuntime | null;
}): Promise<Record<string, never>> {
  const runtime = assertRuntime(state.runtime);
  if (!runtime.openaiApiKey || !runtime.openaiApiUrl) {
    throw new Error(
      "Missing LLM configuration. Run `pv init` or set OPENAI_API_KEY/OPENAI_API_URL."
    );
  }
  return {};
}

async function initializeLlmClientNode(state: {
  runtime: WorkflowRuntime | null;
}): Promise<{ llm: LlmClient }> {
  return { llm: createRuntimeLlmClient(assertRuntime(state.runtime)) };
}

async function initializeGitLabClientNode(state: { runtime: WorkflowRuntime | null }): Promise<{
  gitlab: GitLabClient;
}> {
  const runtime = assertRuntime(state.runtime);
  if (!runtime.gitlabUrl || !runtime.gitlabKey) {
    throw new Error("Missing GitLab configuration. Run `pv init` or set GITLAB_URL/GITLAB_KEY.");
  }
  return { gitlab: createRuntimeGitLabClient(runtime) };
}

async function getMergeRequestContextNode(state: {
  input: ReviewWorkflowInput;
  runtime: WorkflowRuntime | null;
  gitlab: GitLabClient | null;
}): Promise<{ remoteContext: RemoteMrContext }> {
  return {
    remoteContext: await resolveRemoteMrContext(
      state.input,
      assertGitLab(state.gitlab),
      assertRuntime(state.runtime)
    ),
  };
}

async function performCodeReviewNode(
  state: ReviewGraphState
): Promise<{ result: ReviewWorkflowResult }> {
  const runtime = assertRuntime(state.runtime);
  const llm = assertLlm(state.llm);
  if (state.input.local) {
    return {
      result: await buildLocalPrompt(state.input, llm, runtime, state.pendingFeedback),
    };
  }
  const remoteContext = assertRemoteContext(state.remoteContext);
  return {
    result: await generateRemoteReviewResult(
      state.input,
      assertGitLab(state.gitlab),
      llm,
      runtime,
      runtime.gitlabUrl,
      remoteContext,
      state.pendingFeedback
    ),
  };
}

async function promptForFeedbackNode(_state: ReviewGraphState): Promise<{
  pendingFeedback: string;
  feedbackUsed: boolean;
}> {
  return {
    pendingFeedback: "",
    feedbackUsed: true,
  };
}

async function submitReviewToGitlabNode(): Promise<Record<string, never>> {
  // Posting is intentionally handled by maybePostReviewComment to preserve command UX.
  return {};
}

async function runReviewStateGraph(input: ReviewWorkflowInput): Promise<ReviewWorkflowResult> {
  if (!input.local && input.provider === "github") {
    const runtime = await loadWorkflowRuntime();
    if (!runtime.openaiApiKey || !runtime.openaiApiUrl) {
      throw new Error(
        "Missing LLM configuration. Run `pv init` or set OPENAI_API_KEY/OPENAI_API_URL."
      );
    }
    if (!runtime.githubToken) {
      throw new Error("Missing GitHub configuration. Run `pv init --github` or set GITHUB_TOKEN.");
    }
    const llm = createRuntimeLlmClient(runtime);
    const github = createRuntimeGitHubClient(runtime);
    return generateGitHubRemoteReviewResult(
      input,
      github,
      llm,
      runtime,
      undefined,
      input.userFeedback
    );
  }

  const finalState = await runWorkflow<ReviewGraphState>({
    initialState: {
      input,
      runtime: null,
      llm: null,
      gitlab: null,
      remoteContext: null,
      result: null,
      pendingFeedback: input.userFeedback?.trim() ?? "",
      feedbackUsed: false,
    },
    steps: {
      loadRuntime: initializeRuntimeNode,
      validateLlmConfiguration: validateLlmConfigNode,
      initializeLlmClient: initializeLlmClientNode,
      initializeGitLabClient: initializeGitLabClientNode,
      getMergeRequestContext: getMergeRequestContextNode,
      performCodeReview: performCodeReviewNode,
      promptForFeedback: promptForFeedbackNode,
      submitReviewToGitlab: submitReviewToGitlabNode,
    },
    routes: {
      loadRuntime: "validateLlmConfiguration",
      validateLlmConfiguration: "initializeLlmClient",
      initializeLlmClient: (state) =>
        state.input.local ? "performCodeReview" : "initializeGitLabClient",
      initializeGitLabClient: "getMergeRequestContext",
      getMergeRequestContext: "performCodeReview",
      performCodeReview: "promptForFeedback",
      promptForFeedback: (state) =>
        state.pendingFeedback ? "performCodeReview" : "submitReviewToGitlab",
      submitReviewToGitlab: "end",
    },
    start: "loadRuntime",
    end: "end",
  });

  if (!finalState.result) {
    throw new Error("Review workflow did not produce a result.");
  }
  return finalState.result;
}

export async function runReviewWorkflow(input: ReviewWorkflowInput): Promise<ReviewWorkflowResult> {
  if (input.workflow !== WORKFLOW_NAME) {
    throw new Error(
      "Use reviewChatWorkflow.ts or reviewSummarizeWorkflow.ts for non-review workflows."
    );
  }
  return runReviewStateGraph(input);
}

export async function* runInteractiveReviewWorkflow(
  input: ReviewWorkflowInput
): AsyncGenerator<ReviewWorkflowEffect, ReviewWorkflowResult, ReviewWorkflowResponseInput> {
  if (input.workflow !== WORKFLOW_NAME) {
    throw new Error(
      "Use reviewChatWorkflow.ts or reviewSummarizeWorkflow.ts for non-review workflows."
    );
  }

  let feedback = input.userFeedback?.trim() ?? "";

  for (;;) {
    const result = await runReviewStateGraph({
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

export const __test__ = {
  extractJsonObject,
  parseDiffHunks,
  resolveInlinePosition,
  injectMergeRequestContextIntoTemplate,
  buildChatPrompt,
  shouldUseAgentProfiles,
  fillAggregateTemplate,
};
