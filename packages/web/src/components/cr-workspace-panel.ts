import { LitElement, html, nothing, type TemplateResult } from "lit";
import { customElement, property } from "lit/decorators.js";
import { keyed } from "lit/directives/keyed.js";
import {
  ArrowUpRight,
  Bot,
} from "lucide";
import type {
  ProviderId,
  ProviderRepositoryOption,
  ReviewCommit,
  ReviewCommentLocation,
  ReviewDiffFile,
  ReviewDiscussionThread,
  ReviewTarget,
  ReviewWorkflowResult,
  SelectedInlineTarget,
} from "../types.js";
import { providerLabels } from "../types.js";
import { Alert } from "@mariozechner/mini-lit/dist/Alert.js";
import "./cr-icon.js";
import "./cr-diff-viewer.js";
import "./cr-inline-comment-popover.js";
import "./cr-comments-workspace.js";
import "./cr-commits-list.js";
import { renderMarkdown } from "./render-markdown.js";

type WorkspaceTab = "overview" | "diff" | "commits" | "comments";

@customElement("cr-workspace-panel")
export class CrWorkspacePanel extends LitElement {
  @property() provider: ProviderId = "gitlab";
  @property({ attribute: false }) detailTarget: ReviewTarget | null = null;
  @property({ attribute: false }) diffFiles: ReviewDiffFile[] = [];
  @property({ attribute: false }) commits: ReviewCommit[] = [];
  @property() selectedFileId = "";
  @property({ attribute: false }) selectedLine: SelectedInlineTarget | null = null;
  @property({ attribute: false }) commentLocation: ReviewCommentLocation | null = null;
  @property() workspaceTab: WorkspaceTab = "diff";
  @property({ type: Boolean }) loadingDetail = false;
  @property({ type: Boolean }) loadingDiffs = false;
  @property({ type: Boolean }) loadingCommits = false;
  @property({ attribute: false }) loadingPatchIds: string[] = [];
  @property({ attribute: false }) patchErrors: ReadonlyMap<string, string> = new Map();
  @property() detailError = "";
  @property() diffsError = "";
  @property() commitsError = "";
  @property({ attribute: false }) selectedRepository: ProviderRepositoryOption | null = null;
  @property({ attribute: false }) discussions: ReviewDiscussionThread[] = [];
  @property({ type: Boolean }) loadingDiscussions = false;
  @property() discussionsError = "";
  @property() replyingToThreadId = "";
  @property() discussionReplyDraft = "";
  @property({ type: Boolean }) postingDiscussionReply = false;
  @property() editingDiscussionMessageId = "";
  @property() editingDiscussionThreadId = "";
  @property() editingDiscussionDraft = "";
  @property({ type: Boolean }) savingDiscussionMessage = false;
  @property() deletingDiscussionMessageId = "";
  @property() deletingDiscussionThreadId = "";
  @property() summaryDraft = "";
  @property({ type: Boolean }) postingSummary = false;
  @property({ attribute: false }) reviewResult: ReviewWorkflowResult | null = null;
  @property({ attribute: false }) summaryResult: ReviewWorkflowResult | null = null;
  @property() inlineDraft = "";
  @property({ type: Boolean }) postingInline = false;
  @property({ type: Boolean }) assistantOpen = false;
  private visitedCommitGraph = "";
  private visitedComments = "";

  override createRenderRoot() {
    return this;
  }

  private emit(name: string, detail?: unknown) {
    this.dispatchEvent(
      new CustomEvent(name, { detail, bubbles: true, composed: true })
    );
  }

  private formatLabel(value: string) {
    const n = value.replace(/[_-]+/g, " ").trim();
    return n ? n.charAt(0).toUpperCase() + n.slice(1) : "";
  }

  render() {
    const detail = this.detailTarget;

    return html`
      <section class="cr-review-surface" aria-label="Review">
        ${detail
          ? this.renderContent(detail)
          : this.selectedRepository
            ? html`
                <div class="flex flex-1 items-center justify-center">
                  <div class="cr-empty-state">
                    <div class="cr-empty-state__title">Open a request from the queue</div>
                  </div>
                </div>
              `
            : html`
                <div class="flex flex-1 items-center justify-center">
                  <div class="cr-empty-state">
                    <div class="cr-empty-state__title">Choose a repository to start reviewing</div>
                  </div>
                </div>
              `}
      </section>
    `;
  }

  private renderContent(detail: ReviewTarget) {
    const showingDiff = this.workspaceTab === "diff";
    const showingCommits = this.workspaceTab === "commits";
    const showingComments = this.workspaceTab === "comments";
    const reviewKey = `${this.selectedRepository?.id}:${detail.provider}:${detail.id}`;
    if (showingCommits) this.visitedCommitGraph = reviewKey;
    if (showingComments) this.visitedComments = reviewKey;
    const tabs: WorkspaceTab[] = detail.provider === "reviewboard"
      ? ["overview", "diff"]
      : ["overview", "diff", "commits", "comments"];

    return html`
      <div class="cr-review-header">
        <div class="flex min-w-0 flex-col gap-1">
          <h2>${detail.title}</h2>
          <div class="cr-review-meta">
            <code>${detail.provider === "gitlab" ? `!${detail.id}` : `#${detail.id}`}</code>
            ${detail.author ? html`<span>${detail.author}</span>` : ""}
            ${detail.sourceBranch ? html`<code>${detail.sourceBranch}${detail.targetBranch ? ` → ${detail.targetBranch}` : ""}</code>` : ""}
          </div>
        </div>
        <div class="flex items-center gap-2 shrink-0 flex-wrap justify-end">
          <button type="button" class="cr-review-source" aria-haspopup="dialog" aria-expanded=${this.assistantOpen ? "true" : "false"} @click=${() => this.emit("open-ai-assistant")}>
            <cr-icon .icon=${Bot} .size=${15}></cr-icon> AI Assistant
          </button>
          ${detail.url ? html`<a class="cr-review-source" href=${detail.url} target="_blank" rel="noreferrer"><cr-icon .icon=${ArrowUpRight} .size=${13}></cr-icon>${providerLabels[detail.provider]}</a>` : ""}
        </div>
      </div>

      <div class="cr-review-tabs" aria-label="Review views" role="group">
        ${tabs.map(
          (tab) => html`
            <button
              type="button"
              aria-pressed=${this.workspaceTab === tab ? "true" : "false"}
              @click=${() => this.emit("workspace-tab-change", tab)}
            >
              ${this.formatLabel(tab)}
            </button>
          `
        )}
      </div>

      <div class="relative flex-1 min-h-0 overflow-hidden">
        ${this.workspaceTab === "overview"
              ? this.renderTab(this.loadingDetail, this.detailError, "description", html`<div class="h-full overflow-auto pr-1">${this.renderOverview(detail)}</div>`)
               : nothing}
        ${this.visitedComments === reviewKey
          ? keyed(reviewKey, html`
                  <div class="absolute inset-0 ${showingComments ? "" : "invisible"}" ?inert=${!showingComments}>
                     <cr-comments-workspace
                      .reviewResult=${this.reviewResult}
                      .summaryResult=${this.summaryResult}
                      .summaryDraft=${this.summaryDraft}
                      .postingSummary=${this.postingSummary}
                      .discussions=${this.discussions}
                      .loadingDiscussions=${this.loadingDiscussions}
                      .discussionsError=${this.discussionsError}
                      .replyingToThreadId=${this.replyingToThreadId}
                      .discussionReplyDraft=${this.discussionReplyDraft}
                      .postingDiscussionReply=${this.postingDiscussionReply}
                       .editingDiscussionMessageId=${this.editingDiscussionMessageId}
                       .editingDiscussionThreadId=${this.editingDiscussionThreadId}
                      .editingDiscussionDraft=${this.editingDiscussionDraft}
                      .savingDiscussionMessage=${this.savingDiscussionMessage}
                       .deletingDiscussionMessageId=${this.deletingDiscussionMessageId}
                       .deletingDiscussionThreadId=${this.deletingDiscussionThreadId}
                     ></cr-comments-workspace>
                  </div>
               `)
          : nothing}
        ${this.visitedCommitGraph === reviewKey
          ? keyed(reviewKey, html`
            <div class="absolute inset-0 ${showingCommits ? "" : "invisible"}" ?inert=${!showingCommits}>
              ${this.renderTab(this.loadingCommits, this.commitsError, "commits", html`
                <cr-commits-list .commits=${this.commits} .provider=${this.provider}></cr-commits-list>
              `)}
            </div>
          `)
          : nothing}
        ${showingDiff || this.selectedFileId
          ? keyed(reviewKey, html`
            <div class="absolute inset-0 ${showingDiff ? "" : "invisible"}" ?inert=${!showingDiff}>
              ${this.renderTab(this.loadingDiffs, this.diffsError, "changes", html`
                <cr-diff-viewer
                  .files=${this.diffFiles}
                  .selectedFileId=${this.selectedFileId}
                  .selectedLineKey=${this.selectedLine?.key || ""}
                  .commentLocation=${this.commentLocation}
                  .loadingPatchIds=${this.loadingPatchIds}
                  .patchErrors=${this.patchErrors}
                  .supportsInlineComments=${this.provider !== "reviewboard"}
                ></cr-diff-viewer>
                <cr-inline-comment-popover
                  .selectedLine=${this.selectedLine}
                  .inlineDraft=${this.inlineDraft}
                  .postingInline=${this.postingInline}
                  .isReviewBoard=${this.provider === "reviewboard"}
                ></cr-inline-comment-popover>
              `)}
            </div>
          `)
          : nothing}
      </div>
    `;
  }

  private renderTab(loading: boolean, error: string, label: string, content: TemplateResult) {
    if (loading) return html`<div class="cr-loader-shell" role="status">
      <span class="cr-spinner cr-spinner--sm" aria-hidden="true"></span> Loading ${label}…
    </div>`;
    if (error) return html`<div role="alert">${Alert({
      variant: "destructive",
      children: `Couldn’t load ${label}. ${error}`,
    })}</div>`;
    return content;
  }

  private renderOverview(detail: ReviewTarget) {
    return html`
      <div class="flex flex-col gap-4 min-h-0">
        <div class="flex flex-col gap-3">
          <h3 class="text-sm font-semibold">Description</h3>
          ${renderMarkdown(detail.description || detail.summary, {
            className: "cr-markdown--muted",
            emptyText: "No rich description from the provider. Use the diff and commit tabs for full review context.",
          })}
        </div>
      </div>
    `;
  }
}
