import { type LlmClient, loadPrompt } from "@pv/core";
import { extractJsonObject, REVIEW_EVIDENCE_INSTRUCTIONS } from "./reviewWorkflowHelper.js";

type ReviewDraft = {
  name: string;
  prompt: string;
  output: string;
};

export async function loadReviewCriticPrompt(repoRoot: string): Promise<string | undefined> {
  try {
    return (await loadPrompt("review-critic.txt", repoRoot)).trim() || undefined;
  } catch {
    return undefined;
  }
}

export async function critiqueReviewDrafts(args: {
  drafts: ReviewDraft[];
  context: unknown;
  criticPrompt?: string;
  llm: LlmClient;
  isValidRevision?: (text: string) => boolean;
}): Promise<ReviewDraft[]> {
  const { criticPrompt, drafts, llm } = args;
  if (!criticPrompt || !drafts.length) return drafts;

  const input = JSON.stringify({
    context: args.context,
    reviews: drafts.map(({ name, output }, index) => ({ review_id: index + 1, name, output })),
  });
  let response: unknown;
  try {
    const text = await llm.generate(
      `${criticPrompt}\n\nCritic input (JSON):\n${input}`,
      REVIEW_EVIDENCE_INSTRUCTIONS
    );
    response = extractJsonObject(text).revisions;
  } catch {
    return drafts;
  }
  if (!Array.isArray(response)) return drafts;

  const feedbackById = new Map<number, string>();
  for (const entry of response) {
    if (!entry || typeof entry !== "object") continue;
    const { review_id: id, feedback } = entry;
    if (
      typeof id === "number" &&
      Number.isInteger(id) &&
      id >= 1 &&
      id <= drafts.length &&
      typeof feedback === "string" &&
      feedback.trim() &&
      !feedbackById.has(id)
    ) {
      feedbackById.set(id, feedback.trim());
    }
  }

  return Promise.all(
    drafts.map(async (draft, index) => {
      const feedback = feedbackById.get(index + 1);
      if (!feedback) return draft;

      const revisionPrompt = [
        draft.prompt,
        "Revise your initial review using the critic feedback below. Verify the feedback against the original change and keep supported findings. Your original review instructions, scope, and output format still apply. Human feedback takes precedence over critic feedback. Return only the revised review.",
        "Initial review and advisory critic feedback (JSON):",
        JSON.stringify({ initial_review: draft.output, critic_feedback: feedback }),
      ].join("\n\n");
      try {
        const output = (await llm.generate(revisionPrompt, REVIEW_EVIDENCE_INSTRUCTIONS)).trim();
        if (output && (args.isValidRevision?.(output) ?? true)) return { ...draft, output };
      } catch {
        // A failed revision does not invalidate the initial review.
      }
      return draft;
    })
  );
}

export async function runCritiquedReview(args: {
  name: string;
  prompt: string;
  context: unknown;
  criticPrompt?: string;
  llm: LlmClient;
  isValidRevision?: (text: string) => boolean;
}): Promise<string> {
  const output = await args.llm.generate(args.prompt, REVIEW_EVIDENCE_INSTRUCTIONS);
  if (!output.trim() || (args.isValidRevision && !args.isValidRevision(output))) return output;

  const [draft] = await critiqueReviewDrafts({
    ...args,
    drafts: [{ name: args.name, prompt: args.prompt, output }],
  });
  return draft.output;
}
