import { describe, expect, it } from "bun:test";
import { parseDiffHunks } from "../packages/workflows/src/diffUtils.js";
import { resolveInlinePosition } from "../packages/workflows/src/reviewWorkflowInlineHelper.js";

describe("inline review evidence", () => {
  const hunks = parseDiffHunks(
    [
      "@@ -8,2 +8,4 @@",
      "-previous()",
      "+LOG()",
      "+log()",
      "+log()",
      " unchanged()",
      "@@ -19 +21 @@",
      "-previous()",
      "\\ No newline at end of file",
      "+--counter;",
    ].join("\n")
  );

  it("does not infer a line from missing, ambiguous, or context-only evidence", () => {
    expect(resolveInlinePosition(8, "new", null, hunks)).toBeNull();
    expect(resolveInlinePosition(8, "new", "log()", hunks)).toBeNull();
    expect(resolveInlinePosition(1, "new", "unchanged()", hunks)).toBeNull();
    expect(resolveInlinePosition(8, "old", "log()", hunks)).toBeNull();
  });

  it("accepts the claimed changed line or corrects it with unique evidence", () => {
    expect(resolveInlinePosition(9, "new", "log()", hunks)).toEqual([9, "new"]);
    expect(resolveInlinePosition(9, "new", "LOG()", hunks)).toEqual([8, "new"]);
    expect(resolveInlinePosition(19, "old", "previous()", hunks)).toEqual([19, "old"]);
    expect(resolveInlinePosition(null, "new", "--counter;", hunks)).toEqual([21, "new"]);
  });
});
