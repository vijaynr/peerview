import { describe, expect, it } from "bun:test";
import { dashboardAppPath, discussionThreadPath } from "./webContractPaths";

describe("web event contracts", () => {
  it("listens for the custom events emitted by interactive review components", async () => {
    const source = await Bun.file(dashboardAppPath).text();

    expect(source).toContain("@target-selected=");
    expect(source).toContain("@post-generated-review=");
    expect(source).toContain("@post-summary-comment=");
    expect(source).toContain("@post-inline-comment=");
    expect(source).toContain("@post-discussion-reply=");
    expect(source).toContain("@save-discussion-message-edit=");
    expect(source).toContain("@delete-discussion-message=");
    expect(source).toContain("@refresh-discussions=");
    expect(source).toContain("@open-comment-location=");
  });

  it("uses semantic timestamps and keeps message actions and bounded reply pages", async () => {
    const source = await Bun.file(discussionThreadPath).text();

    expect(source).toContain("<time datetime=${date}>${dateLabel(date)}</time>");
    expect(source).toContain("messages.slice(start, end)");
    expect(source).toContain('"start-edit-discussion-message"');
    expect(source).toContain('"save-discussion-message-edit"');
    expect(source).toContain('"delete-discussion-message"');
  });
});
