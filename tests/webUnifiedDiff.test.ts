import { describe, expect, it } from "bun:test";
import { parseUnifiedDiff } from "../packages/web/src/diff.js";

describe("parseUnifiedDiff", () => {
  it("parses a raw hunk with separate old and new numbering and literal text", () => {
    const header = "@@ -10,3 +20,4 @@ function example()";
    const markup = '<img src="x" alt="&lt;tag&gt;"> /* keep this literal */';
    const document = parseUnifiedDiff(
      [header, " same", "-before", `+${markup}`, "+extra", "  ", ""].join("\n")
    );

    expect(document?.rows).toEqual([
      { kind: "header", text: header },
      { kind: "context", text: "same", oldLine: 10, newLine: 20 },
      { kind: "delete", text: "before", oldLine: 11 },
      { kind: "insert", text: markup, newLine: 21 },
      { kind: "insert", text: "extra", newLine: 22 },
      { kind: "context", text: " ", oldLine: 12, newLine: 23 },
    ]);
    expect(document?.additions).toBe(2);
    expect(document?.deletions).toBe(1);
    expect(document?.maxColumns).toBe(markup.length);
  });

  it("ignores full CRLF patch metadata but keeps header-like hunk content", () => {
    const document = parseUnifiedDiff(
      [
        "diff --git a/example.txt b/example.txt",
        "index 1234567..89abcde 100644",
        "--- a/example.txt",
        "+++ b/example.txt",
        "@@ -7 +7 @@",
        "--- removed text",
        "+++ added text",
        "",
      ].join("\r\n")
    );

    expect(document?.rows).toEqual([
      { kind: "header", text: "@@ -7 +7 @@" },
      { kind: "delete", text: "-- removed text", oldLine: 7 },
      { kind: "insert", text: "++ added text", newLine: 7 },
    ]);
    expect(document?.additions).toBe(1);
    expect(document?.deletions).toBe(1);
  });

  it("supports zero starts and keeps no-newline notes unnumbered", () => {
    const added = parseUnifiedDiff("@@ -0,0 +1 @@\n+\n");
    const removed = parseUnifiedDiff("@@ -1 +0,0 @@\n-old");

    expect(added?.rows[1]).toEqual({ kind: "insert", text: "", newLine: 1 });
    expect(removed?.rows[1]).toEqual({
      kind: "delete",
      text: "old",
      oldLine: 1,
    });

    const marker = "\\ No newline at end of file";
    const document = parseUnifiedDiff(["@@ -3 +6 @@", "-old", marker, "+new", marker].join("\n"));

    expect(document?.rows.map((row) => row.kind)).toEqual([
      "header",
      "delete",
      "note",
      "insert",
      "note",
    ]);
    expect(document?.rows[3]).toEqual({
      kind: "insert",
      text: "new",
      newLine: 6,
    });
    for (const note of document?.rows.filter((row) => row.kind === "note") ?? []) {
      expect(note.text).toBe("No newline at end of file");
      expect(note.oldLine).toBeUndefined();
      expect(note.newLine).toBeUndefined();
    }
    expect(document?.additions).toBe(1);
    expect(document?.deletions).toBe(1);
  });

  it("inserts an omitted-lines gap only when hunks skip lines", () => {
    const document = parseUnifiedDiff(
      [
        "@@ -1,0 +2 @@",
        "+inserted after line 1",
        "@@ -2 +3 @@",
        " adjacent",
        "@@ -8 +9 @@",
        " after the gap",
      ].join("\n")
    );

    expect(document?.rows.map((row) => row.kind)).toEqual([
      "header",
      "insert",
      "header",
      "context",
      "gap",
      "header",
      "context",
    ]);
    expect(document?.rows[4]?.text).toBe("5 unmodified lines");
    expect(document?.rows[4]?.oldLine).toBeUndefined();
    expect(document?.rows[4]?.newLine).toBeUndefined();
    expect(document?.rows[6]).toEqual({
      kind: "context",
      text: "after the gap",
      oldLine: 8,
      newLine: 9,
    });
  });

  it("keeps present rows from truncated hunks without inventing trailing rows", () => {
    const header = "@@ -5,3 +7,3 @@";
    const document = parseUnifiedDiff(`${header}\n retained\n-removed\n`);

    expect(document?.rows).toEqual([
      { kind: "header", text: header },
      { kind: "context", text: "retained", oldLine: 5, newLine: 7 },
      { kind: "delete", text: "removed", oldLine: 6 },
    ]);
    expect(document?.additions).toBe(0);
    expect(document?.deletions).toBe(1);
  });

  it("keeps physical blank context lines and measures tab stops", () => {
    const text = "1234567890\t\tend";
    const document = parseUnifiedDiff(`@@ -1,2 +1,2 @@\n\n ${text}\n`);

    expect(document?.rows.slice(1)).toEqual([
      { kind: "context", text: "", oldLine: 1, newLine: 1 },
      { kind: "context", text, oldLine: 2, newLine: 2 },
    ]);
    expect(document?.maxColumns).toBe(19);
  });

  it("reserves horizontal space for wide text before its row enters the viewport", () => {
    const text = "塗".repeat(20);
    const document = parseUnifiedDiff(`@@ -0,0 +1 @@\n+${text}`);

    expect(document?.rows[1]?.text).toBe(text);
    expect(document?.maxColumns).toBe(40);
  });

  it("returns null without a valid hunk", () => {
    for (const patch of [
      "",
      " \r\n",
      "--- a/example.txt\n+++ b/example.txt\n",
      "@@ -5,3 +7\n+not in a hunk\n",
    ]) {
      expect(parseUnifiedDiff(patch)).toBeNull();
    }
  });
});
