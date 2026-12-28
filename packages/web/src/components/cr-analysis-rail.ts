import { LitElement, html, type TemplateResult } from "lit";
import { customElement, property } from "lit/decorators.js";
import { X } from "lucide";
import { Button } from "@mariozechner/mini-lit/dist/Button.js";
import type {
  ReviewAgentOption,
  ReviewChatContext,
  ReviewChatHistoryEntry,
  ReviewTarget,
  ReviewWorkflowResult,
} from "../types.js";
import "./cr-icon.js";
import "./cr-review-panel.js";
import "./cr-summary-panel.js";
import "./cr-chat-panel.js";

type AnalysisTab = "review" | "summary" | "chat";

@customElement("cr-analysis-rail")
export class CrAnalysisRail extends LitElement {
  @property({ attribute: false }) detailTarget: ReviewTarget | null = null;
  @property() analysisTab: AnalysisTab = "review";
  @property({ attribute: false }) notice: TemplateResult | null = null;
  @property({ type: Boolean }) canRunWorkflows = false;
  @property({ attribute: false }) agentOptions: ReviewAgentOption[] = [];
  @property({ attribute: false }) selectedAgents: string[] = [];
  @property({ type: Boolean }) inlineCommentsEnabled = true;
  @property() feedbackDraft = "";
  @property({ type: Boolean }) runningReview = false;
  @property({ type: Boolean }) postingGeneratedReview = false;
  @property({ attribute: false }) reviewResult: ReviewWorkflowResult | null = null;
  @property({ attribute: false }) reviewWarnings: string[] = [];
  @property({ type: Boolean }) runningSummary = false;
  @property({ attribute: false }) summaryResult: ReviewWorkflowResult | null = null;
  @property({ attribute: false }) chatContext: ReviewChatContext | null = null;
  @property({ attribute: false }) chatHistory: ReviewChatHistoryEntry[] = [];
  @property() chatQuestion = "";
  @property({ type: Boolean }) loadingChat = false;

  override createRenderRoot() { return this; }

  protected override firstUpdated() {
    this.querySelector("dialog")?.showModal();
  }

  private emit(name: string, detail?: unknown) {
    this.dispatchEvent(new CustomEvent(name, { detail, bubbles: true, composed: true }));
  }

  private formatLabel(value: string) {
    const n = value.replace(/[_-]+/g, " ").trim();
    return n ? n.charAt(0).toUpperCase() + n.slice(1) : "";
  }

  render() {
    const detail = this.detailTarget;

    return html`
      <dialog
        class="cr-analysis-dialog"
        aria-labelledby="cr-analysis-title"
        @close=${() => this.emit("close-analysis-panel")}
        @click=${(event: MouseEvent) => {
          if (event.target === event.currentTarget) (event.currentTarget as HTMLDialogElement).close();
        }}
      >
        <div class="flex flex-col h-full overflow-hidden">

          <header class="flex items-start justify-between gap-3 p-4 border-b border-border">
            <div class="flex flex-col gap-1 min-w-0">
              <h2 id="cr-analysis-title" class="text-lg font-bold text-foreground leading-tight">AI Assistant</h2>
              ${detail ? html`<p class="text-sm text-muted-foreground">${detail.title}</p>` : ""}
            </div>
            <div class="flex items-center gap-2 shrink-0">
              ${Button({ variant: "ghost", size: "icon",
                onClick: () => this.querySelector("dialog")?.close(),
                title: "Close AI Assistant",
                children: html`<cr-icon .icon=${X} .size=${16}></cr-icon>`
              })}
            </div>
          </header>

          <nav class="flex border-b border-border px-1" aria-label="Assistant views">
            ${(["review", "summary", "chat"] as AnalysisTab[]).map(
              (tab) => html`
                <button
                  type="button"
                  aria-pressed=${String(this.analysisTab === tab)}
                  class="px-3 py-2 text-xs font-medium transition-colors
                    ${this.analysisTab === tab
                      ? "text-foreground border-b-2 border-primary"
                      : "text-muted-foreground hover:text-foreground"}"
                  @click=${() => this.emit("analysis-tab-change", tab)}
                >${this.formatLabel(tab)}</button>
              `
            )}
          </nav>

          <div class="flex flex-col flex-auto min-h-0 p-4 overflow-hidden">
            ${!detail
              ? html`
                  <div class="cr-empty-state" style="min-height:12rem">
                    <div class="cr-empty-state__title">Open a request to use the assistant</div>
                  </div>
                `
              : this.analysisTab === "review"
                ? html`<cr-review-panel
                    .agentOptions=${this.agentOptions} .selectedAgents=${this.selectedAgents}
                    .inlineCommentsEnabled=${this.inlineCommentsEnabled} .feedbackDraft=${this.feedbackDraft}
                    .runningReview=${this.runningReview} .postingGeneratedReview=${this.postingGeneratedReview}
                    .reviewResult=${this.reviewResult} .reviewWarnings=${this.reviewWarnings}
                    .canRunWorkflows=${this.canRunWorkflows}
                  ></cr-review-panel>`
                : this.analysisTab === "summary"
                  ? html`<cr-summary-panel
                      .runningSummary=${this.runningSummary} .summaryResult=${this.summaryResult}
                      .canRunWorkflows=${this.canRunWorkflows}
                    ></cr-summary-panel>`
                  : html`<cr-chat-panel
                      .chatContext=${this.chatContext} .chatHistory=${this.chatHistory}
                      .chatQuestion=${this.chatQuestion} .loadingChat=${this.loadingChat}
                      .canRunWorkflows=${this.canRunWorkflows}
                    ></cr-chat-panel>`}
          </div>
          ${this.notice}
        </div>
      </dialog>
    `;
  }
}
