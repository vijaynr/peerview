import {
  DEFAULT_REVIEW_AGENT_NAME,
  type LlmClient,
  loadPrompt,
  loadReviewAgentPrompt,
  type ReviewWorkflowResult,
} from "@pv/core";
import {
  critiqueReviewDrafts,
  loadReviewCriticPrompt,
  runCritiquedReview,
} from "./reviewCritic.js";
import {
  injectMergeRequestContextIntoTemplate,
  REVIEW_EVIDENCE_INSTRUCTIONS,
} from "./reviewWorkflowHelper.js";

export type ReviewPromptContext = {
  mrContent: string;
  mrChanges: string;
  mrCommits: string;
  guidelines?: string;
  contextLabel: string;
  coverageWarning?: string;
};

type AgentExecutionResult = NonNullable<ReviewWorkflowResult["agentResults"]>[number];

function prependFeedback(prompt: string, feedback?: string): string {
  return feedback?.trim()
    ? `Human feedback for this re-run:\n${feedback.trim()}\n\n${prompt}`
    : prompt;
}

function formatReviewCoverage(output: string, warning?: string): string {
  if (!warning) return output;

  const status = "# Review Status\n\nIncomplete review";
  const statusSection =
    /(^|\n)#{1,6}[ \t]+Review Status[ \t]*(?=\r?\n|$)[\s\S]*?(?=\r?\n#{1,6}[ \t]+|$)/i;
  const body = statusSection.test(output)
    ? output.replace(statusSection, (_, leading) => `${leading}${status}\n`).trimEnd()
    : `${output.trimEnd()}\n\n${status}`;
  return `${warning}\n\n${body}`;
}

export async function runStandardReview(args: {
  promptContext: ReviewPromptContext;
  repoRoot: string;
  llm: LlmClient;
  userFeedback?: string;
}): Promise<string> {
  const template = await loadPrompt("review.txt", args.repoRoot);
  const prompt = prependFeedback(
    injectMergeRequestContextIntoTemplate(template, args.promptContext),
    args.userFeedback
  );
  const output = await runCritiquedReview({
    name: DEFAULT_REVIEW_AGENT_NAME,
    prompt,
    context: { ...args.promptContext, userFeedback: args.userFeedback },
    criticPrompt: await loadReviewCriticPrompt(args.repoRoot),
    llm: args.llm,
  });
  return formatReviewCoverage(output, args.promptContext.coverageWarning);
}

export function fillAggregateTemplate(
  template: string,
  args: {
    contextLabel: string;
    successfulAgentOutputs: string;
    failedAgents: string;
    coverage?: string;
  }
): string {
  const placeholders: Record<string, string> = {
    context_label: args.contextLabel,
    agent_outputs: args.successfulAgentOutputs,
    failed_agents: args.failedAgents,
    coverage: args.coverage ?? "No missing review coverage was reported.",
  };
  return template.replace(
    /\{(context_label|agent_outputs|failed_agents|coverage)\}/g,
    (_, key: string) => placeholders[key]
  );
}

export async function runParallelAgentReviews(args: {
  selectedAgents: string[];
  promptContext: ReviewPromptContext;
  repoRoot: string;
  llm: LlmClient;
  userFeedback?: string;
}): Promise<{ output: string; agentResults: AgentExecutionResult[]; aggregated: boolean }> {
  const { llm, repoRoot, selectedAgents, promptContext, userFeedback } = args;
  const settled = await Promise.allSettled(
    selectedAgents.map(async (name) => {
      const template = await loadReviewAgentPrompt(name, repoRoot);
      const prompt = prependFeedback(
        injectMergeRequestContextIntoTemplate(template, promptContext),
        userFeedback
      );
      const output = (await llm.generate(prompt, REVIEW_EVIDENCE_INSTRUCTIONS)).trim();
      if (!output) throw new Error("Agent returned an empty review.");
      return { name, prompt, output };
    })
  );

  const drafts = settled.flatMap((result) => (result.status === "fulfilled" ? [result.value] : []));
  if (!drafts.length) {
    throw new Error("All review agents failed. No aggregated review could be generated.");
  }
  const revised = await critiqueReviewDrafts({
    drafts,
    context: { ...promptContext, userFeedback },
    criticPrompt: await loadReviewCriticPrompt(repoRoot),
    llm,
  });
  const outputByName = new Map(revised.map(({ name, output }) => [name, output]));
  const agentResults: AgentExecutionResult[] = settled.map((result, index) =>
    result.status === "fulfilled"
      ? {
          name: result.value.name,
          output: formatReviewCoverage(
            outputByName.get(result.value.name) ?? result.value.output,
            promptContext.coverageWarning
          ),
        }
      : {
          name: selectedAgents[index],
          output: "",
          failed: true,
          error: result.reason instanceof Error ? result.reason.message : String(result.reason),
        }
  );

  if (selectedAgents.length === 1) {
    return { output: agentResults[0].output, agentResults, aggregated: false };
  }

  const failedAgents = agentResults.filter((result) => result.failed);
  const warnings = [
    promptContext.coverageWarning,
    failedAgents.length
      ? `Requested agents that did not complete: ${failedAgents.map(({ name }) => name).join(", ")}.`
      : undefined,
  ].filter(Boolean);
  const coverage = warnings.length ? warnings.join("\n\n") : undefined;
  const configuredTemplate = await loadPrompt("review-aggregate.txt", repoRoot);
  const template = configuredTemplate.includes("{coverage}")
    ? configuredTemplate
    : `${configuredTemplate}\n\nKnown review coverage:\n{coverage}`;
  const prompt = fillAggregateTemplate(template, {
    contextLabel: promptContext.contextLabel,
    successfulAgentOutputs: revised.map(({ name, output }) => `## ${name}\n${output}`).join("\n\n"),
    failedAgents: failedAgents.map(({ name }) => `- ${name}`).join("\n") || "- None",
    coverage,
  });
  const systemInstructions = [
    REVIEW_EVIDENCE_INSTRUCTIONS,
    "When aggregating duplicate findings, choose the severity supported by the strongest evidence, not the highest rating.",
    coverage
      ? "The workflow reports incomplete coverage. Use Incomplete review as the final status."
      : "",
  ]
    .filter(Boolean)
    .join("\n");
  const output = formatReviewCoverage(
    (await llm.generate(prompt, systemInstructions)).trim(),
    coverage
  );
  return { output, agentResults, aggregated: true };
}
