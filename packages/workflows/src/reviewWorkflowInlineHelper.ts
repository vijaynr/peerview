import type { GitLabInlineComment } from "@pv/core";
import type { DiffHunk } from "./diffUtils.js";

export function resolveInlinePosition(
  preferredLine: unknown,
  preferredType: unknown,
  evidenceSnippet: unknown,
  diffHunks: DiffHunk[]
): [number, "new" | "old"] | null {
  if (typeof evidenceSnippet !== "string" || !evidenceSnippet.trim()) return null;
  const needle = evidenceSnippet.trim();
  const side = preferredType === "new" || preferredType === "old" ? preferredType : null;
  const matches = new Map<string, [number, "new" | "old"]>();

  for (const hunk of diffHunks) {
    for (const row of hunk.lines) {
      if ((row.kind === "new" || row.kind === "old") && (!side || row.kind === side)) {
        if (row.content.includes(needle)) {
          matches.set(`${row.kind}:${row.line}`, [row.line, row.kind]);
        }
      }
    }
  }

  const exact = [...matches.values()].filter(([line]) => line === preferredLine);
  if (exact.length === 1) return exact[0];
  return matches.size === 1 ? (matches.values().next().value ?? null) : null;
}

export function buildInlineReviewPrompt(args: {
  filePath: string;
  diffText: string;
  mrContent: string;
  mrCommits: string;
  existingInlineComments: GitLabInlineComment[];
  userFeedback?: string;
  guidelines?: string;
}): string {
  const existing = args.existingInlineComments.map((c) => ({
    line: c.line,
    position_type: c.positionType,
    body: c.body,
  }));
  const sections = [
    "Review one file from the supplied change.",
    "Return only valid JSON, shaped like this example:",
    '{"findings":[{"should_comment":true,"severity":"Medium","summary":"Describe the concrete failure scenario and impact.","suggested_fix":"Suggest a practical fix.","line":12,"position_type":"new","evidence_snippet":"exact code from the changed line"}]}',
    "",
    "Rules:",
    "- Return one finding object per distinct issue in this file.",
    "- If no issues, return an empty list for findings.",
    "- should_comment=true only for actionable issues.",
    "- severity must be Critical, High, Medium, or Low. position_type must be new, old, or null. suggested_fix and evidence_snippet must be strings or null; line must be a positive integer or null.",
    "- Only report a bug or regression caused by this change; do not report pre-existing issues, hypothetical risks, or preferences.",
    "- Every finding must be supported by the diff and its direct context. If key behavior is uncertain, omit the finding rather than speculate.",
    "- Do not flag missing tests by itself unless the changed code demonstrates a concrete, untested failure risk.",
    "- Calibrate severity by impact: Critical means broad/systemic failure or severe security exposure; High means major feature breakage or exploitable vulnerability; Medium means a meaningful but limited user-facing failure; Low means a minor, concrete defect. Do not use severity to express confidence.",
    "- summary must be concise and specific.",
    "- suggested_fix must provide a concrete code-level fix when should_comment=true.",
    "- suggested_fix should be null when should_comment=false.",
    "- line should be the most relevant changed line number from this diff if possible.",
    "- position_type should be 'old' for deleted-code issues; otherwise use 'new' when possible.",
    "- evidence_snippet should be a short exact code phrase from the relevant changed line.",
    "- Prefer the smallest relevant changed line; never invent a line number or evidence snippet.",
    "- Do not repeat feedback that already exists in inline discussions.",
    "",
  ];

  if (args.guidelines) {
    sections.push("Repository conventions (source material):");
    sections.push(args.guidelines);
    sections.push("");
  }

  sections.push("MR details:");
  sections.push(args.mrContent);
  sections.push("");
  sections.push("Commits:");
  sections.push(args.mrCommits);
  sections.push("");
  sections.push(`File path: ${args.filePath}`);
  sections.push(`Existing inline comments for this file:\n${JSON.stringify(existing)}`);
  sections.push("");
  sections.push(`Diff:\n${args.diffText}`);

  const body = sections.join("\n");

  if (args.userFeedback?.trim()) {
    return `Human feedback for this re-run:\n${args.userFeedback.trim()}\n\n${body}`;
  }
  return body;
}
