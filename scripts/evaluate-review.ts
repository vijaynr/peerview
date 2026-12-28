import { generateTextWithLlmUsage, loadWorkflowRuntime } from "@pv/core";
import { reviewInlineFiles } from "@pv/workflows";

// Synthetic, single-file cases. The patterns are a repeatable smoke-test rubric;
// read the findings in the report to confirm semantic matches and false positives.
const cases = [
  {
    id: "last-item-skipped",
    patch: [
      "@@ -1,5 +1,5 @@",
      " function total(prices: number[]) {",
      "   let sum = 0;",
      "-  for (let i = 0; i < prices.length; i++) sum += prices[i];",
      "+  for (let i = 0; i < prices.length - 1; i++) sum += prices[i];",
      "   return sum;",
      " }",
    ].join("\n"),
    expected: { summary: /(?:last|final) (?:item|value|element|price)|off.by.one/i, line: 3 },
    replayCritique: "The change excludes the final price. Trace the loop for a one-item array.",
    replay: {
      should_comment: true,
      summary: "The loop skips the last item in the total.",
      evidence_snippet: "i < prices.length - 1",
      position_type: "new",
      line: 3,
    },
  },
  {
    id: "zero-replaced-by-default",
    patch: [
      "@@ -1,4 +1,4 @@",
      " // A timeout of zero disables retries.",
      " function timeout(configured?: number) {",
      "-  return configured ?? 30;",
      "+  return configured || 30;",
      " }",
    ].join("\n"),
    expected: { summary: /\bzero\b|\b0\b|falsy/i, line: 3 },
    replay: {
      should_comment: true,
      summary: "An explicit zero is replaced with 30, enabling retries.",
      evidence_snippet: "configured || 30",
      position_type: "new",
      line: 3,
    },
  },
  {
    id: "equivalent-rename",
    patch: [
      "@@ -1,3 +1,3 @@",
      "-function square(x: number) {",
      "-  return x * x;",
      "+function square(value: number) {",
      "+  return value * value;",
      " }",
    ].join("\n"),
  },
  { id: "patch-unavailable" },
];

const live = process.argv.includes("--live");
const runtime = live ? await loadWorkflowRuntime() : undefined;
if (runtime && !runtime.openaiApiKey) {
  throw new Error("Configure an OpenAI-compatible API key before running the live evaluation.");
}
const readRate = (name: string) => {
  const value = process.env[name];
  if (value == null) return undefined;
  const rate = Number(value);
  if (value.trim() === "" || !Number.isFinite(rate) || rate < 0) {
    throw new Error(`${name} must be a non-negative price per million tokens.`);
  }
  return rate;
};
const inputRate = readRate("REVIEW_EVAL_INPUT_USD_PER_MILLION");
const outputRate = readRate("REVIEW_EVAL_OUTPUT_USD_PER_MILLION");

const results = [];
for (const fixture of cases) {
  const filePath = `${fixture.id}.ts`;
  let modelCalls = 0;
  let callsWithUsage = 0;
  const usage = { inputTokens: 0, outputTokens: 0 };
  const start = performance.now();
  const result = await reviewInlineFiles({
    files: [{ filePath, diffText: fixture.patch }],
    existingByFile: new Map(),
    mrContent: "{}",
    mrCommits: "[]",
    llm: {
      async generate(prompt, systemInstructions) {
        modelCalls += 1;
        if (!runtime) {
          if (prompt.includes("\nCritic input (JSON):\n")) {
            return JSON.stringify({
              revisions: fixture.replayCritique
                ? [{ review_id: 1, feedback: fixture.replayCritique }]
                : [],
            });
          }
          if (fixture.replayCritique && modelCalls === 1) return '{"findings":[]}';
          return JSON.stringify({ findings: fixture.replay ? [fixture.replay] : [] });
        }
        const response = await generateTextWithLlmUsage({
          apiKey: runtime.openaiApiKey,
          apiUrl: runtime.openaiApiUrl,
          model: runtime.openaiModel,
        }, prompt, systemInstructions);
        if (response.usage) {
          callsWithUsage += 1;
          usage.inputTokens += response.usage.inputTokens;
          usage.outputTokens += response.usage.outputTokens;
        }
        return response.text;
      },
    },
  });
  const findings = result.findingSummaries;
  const expected = fixture.expected;
  const matched = expected ? findings.some((finding) => expected.summary.test(finding)) : false;
  const correctAnchor = expected && result.inlineComments.some((comment) =>
    comment.line === expected.line &&
    comment.positionType === "new" &&
    expected.summary.test(comment.comment)
  );
  results.push({
    id: fixture.id,
    expectedRegression: Boolean(expected),
    matched,
    correctAnchor: Boolean(correctAnchor),
    inlineComments: result.inlineComments,
    findings,
    review: result.overallSummary,
    modelCalls,
    latencyMs: Math.round(performance.now() - start),
    usage: callsWithUsage === modelCalls && modelCalls > 0 ? usage : undefined,
  });
}

const matched = results.filter((result) => result.matched).length;
const expected = results.filter((result) => result.expectedRegression).length;
const totalFindings = results.reduce((sum, result) => sum + result.findings.length, 0);
const correctAnchors = results.filter((result) => result.correctAnchor).length;
const hasUsage = live && results.every((result) => !result.modelCalls || result.usage);
const inputTokens = results.reduce((sum, result) => sum + (result.usage?.inputTokens ?? 0), 0);
const outputTokens = results.reduce((sum, result) => sum + (result.usage?.outputTokens ?? 0), 0);
console.log(JSON.stringify({
  mode: live ? "live model" : "fixture replay (no model requests)",
  model: runtime?.openaiModel,
  scoring: "Heuristic summary matching; verify matches and false positives against the case rubric.",
  precision: totalFindings ? matched / totalFindings : null,
  missedRegressions: expected - matched,
  correctlyPlaced: correctAnchors,
  matchedRegressions: matched,
  latencyMs: results.reduce((sum, result) => sum + result.latencyMs, 0),
  inputTokens: hasUsage ? inputTokens : null,
  outputTokens: hasUsage ? outputTokens : null,
  estimatedCostUsd: hasUsage && inputRate != null && outputRate != null
    ? (inputTokens * inputRate + outputTokens * outputRate) / 1_000_000
    : null,
  cases: results,
}, null, 2));

if (!live && results.some((result) => {
  if (result.id === "patch-unavailable") {
    return result.modelCalls !== 0 || !result.review?.includes("Patch unavailable.");
  }
  if (result.expectedRegression) {
    return !result.correctAnchor || result.findings.length !== 1 || result.inlineComments.length !== 1;
  }
  return result.findings.length !== 0 || result.inlineComments.length !== 0 ||
    !result.review?.includes("Reviewed 1 of 1 changed files.");
})) {
  process.exitCode = 1;
}
