export type DiffRow = {
  kind: "header" | "context" | "insert" | "delete" | "gap" | "note";
  text: string;
  oldLine?: number;
  newLine?: number;
};

export type DiffDocument = {
  rows: DiffRow[];
  additions: number;
  deletions: number;
  maxColumns: number;
};

const HUNK_HEADER = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;
const LINES_PER_SLICE = 1024;
const TAB_SIZE = 4;

function columns(text: string) {
  if (!/[\t\u2e80-\u{10ffff}]/u.test(text)) return text.length;

  let width = 0;
  for (const character of text) {
    if (character === "\t") width += TAB_SIZE - (width % TAB_SIZE);
    // Reserve two columns for full-width glyphs and fallback fonts such as emoji.
    else width += character.charCodeAt(0) >= 0x2e80 ? 2 : 1;
  }
  return width;
}

function* readUnifiedDiff(patch: string): Generator<void, DiffDocument | null> {
  const rows: DiffRow[] = [];
  let additions = 0;
  let deletions = 0;
  let maxColumns = 0;
  let oldLine = 0;
  let newLine = 0;
  let oldRemaining = 0;
  let newRemaining = 0;
  let inHunk = false;
  let readLines = 0;

  for (let start = 0; start < patch.length;) {
    if (++readLines % LINES_PER_SLICE === 0) yield;
    const newline = patch.indexOf("\n", start);
    const end = newline === -1 ? patch.length : newline;
    const text = patch.slice(start, patch.charCodeAt(end - 1) === 13 ? end - 1 : end);
    start = end + 1;
    const prefix = text[0];

    if (prefix === "@") {
      const match = HUNK_HEADER.exec(text);
      if (!match) continue;

      oldRemaining = Number(match[2] ?? 1);
      newRemaining = Number(match[4] ?? 1);
      // A zero-length range names the line before the insertion/deletion.
      const nextOld = Number(match[1]) + Number(oldRemaining === 0);
      const nextNew = Number(match[3]) + Number(newRemaining === 0);
      if (inHunk) {
        const gap = Math.max(nextOld - oldLine, nextNew - newLine);
        if (gap > 0) rows.push({ kind: "gap", text: `${gap} unmodified line${gap === 1 ? "" : "s"}` });
      }
      oldLine = nextOld;
      newLine = nextNew;
      inHunk = true;
      rows.push({ kind: "header", text });
      maxColumns = Math.max(maxColumns, columns(text));
      continue;
    }

    if (!inHunk) continue;
    if (text.startsWith("diff --git ") || text.startsWith("Index: ")) break;
    if (prefix === "\\" && text === "\\ No newline at end of file") {
      rows.push({ kind: "note", text: text.slice(2) });
      maxColumns = Math.max(maxColumns, text.length - 2);
      continue;
    }

    const content = text.slice(1);
    if (prefix === "+" && newRemaining > 0) {
      rows.push({ kind: "insert", text: content, newLine: newLine++ });
      additions++;
      newRemaining--;
    } else if (prefix === "-" && oldRemaining > 0) {
      rows.push({ kind: "delete", text: content, oldLine: oldLine++ });
      deletions++;
      oldRemaining--;
    } else if ((prefix === " " || text === "") && oldRemaining > 0 && newRemaining > 0) {
      rows.push({ kind: "context", text: content, oldLine: oldLine++, newLine: newLine++ });
      oldRemaining--;
      newRemaining--;
    } else {
      // Outside the declared hunk ranges, ignore metadata and trailing lines.
      continue;
    }
    maxColumns = Math.max(maxColumns, columns(content));
  }

  return inHunk ? { rows, additions, deletions, maxColumns } : null;
}

export function parseUnifiedDiff(patch: string): DiffDocument | null {
  const reader = readUnifiedDiff(patch);
  for (;;) {
    const next = reader.next();
    if (next.done) return next.value;
  }
}

export async function parseLargeUnifiedDiff(patch: string, signal: AbortSignal): Promise<DiffDocument | null> {
  const reader = readUnifiedDiff(patch);
  let deadline = performance.now() + 6;
  while (!signal.aborted) {
    const next = reader.next();
    if (next.done) return next.value;
    if (performance.now() >= deadline) {
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      deadline = performance.now() + 6;
    }
  }
  return null;
}
