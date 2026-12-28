import { LitElement, html } from "lit";
import { customElement, property } from "lit/decorators.js";
import { Alert } from "@mariozechner/mini-lit/dist/Alert.js";
import { Button } from "@mariozechner/mini-lit/dist/Button.js";
import type { ReviewWorkflowResult } from "../types.js";
import "./cr-icon.js";
import { renderMarkdown } from "./render-markdown.js";

@customElement("cr-summary-panel")
export class CrSummaryPanel extends LitElement {
  @property({ type: Boolean }) runningSummary = false;
  @property({ attribute: false }) summaryResult: ReviewWorkflowResult | null = null;
  @property({ type: Boolean }) canRunWorkflows = false;

  override createRenderRoot() {
    return this;
  }

  private emit(name: string) {
    this.dispatchEvent(
      new CustomEvent(name, { bubbles: true, composed: true })
    );
  }

  render() {
    const hasResult = !!this.summaryResult;
    return html`
      <div class="flex flex-col flex-auto min-h-0">
        <div class="flex-auto min-h-0 overflow-y-auto flex flex-col gap-3 pr-1">
          ${!this.canRunWorkflows
            ? Alert({ variant: "default", className: "text-xs", children: "Connect a repository to generate a summary." })
            : ""}

          ${hasResult
            ? html`
                    ${renderMarkdown(this.summaryResult?.output, {
                      className: "cr-markdown--muted",
                      emptyText: "No summary returned.",
                    })}
              `
            : ""}
        </div>

        <div class="flex gap-2 border-t border-border pt-3 mt-auto">
            ${Button({ variant: "default", size: "sm", className: "flex-1 gap-1.5",
              disabled: !this.canRunWorkflows || this.runningSummary,
              loading: this.runningSummary,
              onClick: () => this.emit("run-summary"),
              children: this.runningSummary
                ? "Generating…"
                : "Generate summary"
            })}
        </div>
      </div>
    `;
  }
}
