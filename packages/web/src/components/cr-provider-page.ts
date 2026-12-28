import { LitElement, html, type PropertyValues, type TemplateResult } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { ArrowLeft, Settings2 } from "lucide";
import { Button } from "@mariozechner/mini-lit/dist/Button.js";
import {
  providerLabels,
  type ProviderId,
  type ProviderRepositoryOption,
  type ReviewAgentOption,
  type ReviewChatContext,
  type ReviewChatHistoryEntry,
  type ReviewCommit,
  type ReviewCommentLocation,
  type ReviewDiffFile,
  type ReviewDiscussionThread,
  type ReviewState,
  type ReviewTarget,
  type ReviewWorkflowResult,
  type SelectedInlineTarget,
} from "../types.js";
import "./cr-icon.js";
import "./cr-provider-icon.js";
import "./cr-queue-rail.js";
import "./cr-workspace-panel.js";
import "./cr-analysis-rail.js";

type WorkspaceTab = "overview" | "diff" | "commits" | "comments";
type AnalysisTab = "review" | "summary" | "chat";

@customElement("cr-provider-page")
export class CrProviderPage extends LitElement {
  @property() provider: ProviderId = "gitlab";
  @property({ type: Boolean }) configured = true;
  @property({ type: Boolean }) loading = false;
  @property() setupError = "";
  @property({ attribute: false }) targets: ReviewTarget[] = [];
  @property({ attribute: false }) selectedTarget: ReviewTarget | null = null;
  @property({ attribute: false }) detailTarget: ReviewTarget | null = null;
  @property({ attribute: false }) diffFiles: ReviewDiffFile[] = [];
  @property({ attribute: false }) commits: ReviewCommit[] = [];
  @property() selectedFileId = "";
  @property({ attribute: false }) selectedLine: SelectedInlineTarget | null = null;
  @property({ attribute: false }) commentLocation: ReviewCommentLocation | null = null;
  @property() stateFilter: ReviewState = "opened";

  // Workspace UI state
  @property() workspaceTab: WorkspaceTab = "diff";
  @property() analysisTab: AnalysisTab = "review";
  @property({ type: Boolean }) analysisPanelOpen = false;
  @property({ attribute: false }) analysisNotice: TemplateResult | null = null;
  @state() showReview = false;
  @property() searchTerm = "";

  // Drafts
  @property() feedbackDraft = "";
  @property() summaryDraft = "";
  @property() inlineDraft = "";
  @property() chatQuestion = "";
  @property() replyingToThreadId = "";
  @property() discussionReplyDraft = "";

  // Agents
  @property({ attribute: false }) agentOptions: ReviewAgentOption[] = [];
  @property({ attribute: false }) selectedAgents: string[] = [];
  @property({ type: Boolean }) inlineCommentsEnabled = true;

  // AI results
  @property({ attribute: false }) reviewResult: ReviewWorkflowResult | null = null;
  @property({ attribute: false }) summaryResult: ReviewWorkflowResult | null = null;
  @property({ attribute: false }) chatContext: ReviewChatContext | null = null;
  @property({ attribute: false }) chatHistory: ReviewChatHistoryEntry[] = [];

  // Discussions
  @property({ attribute: false }) discussions: ReviewDiscussionThread[] = [];
  @property({ type: Boolean }) loadingDiscussions = false;
  @property() discussionsError = "";
  @property() editingDiscussionMessageId = "";
  @property() editingDiscussionThreadId = "";
  @property() editingDiscussionDraft = "";
  @property({ type: Boolean }) savingDiscussionMessage = false;
  @property() deletingDiscussionMessageId = "";
  @property() deletingDiscussionThreadId = "";

  // Loading states
  @property({ type: Boolean }) loadingTargets = false;
  @property({ type: Boolean }) loadingDetail = false;
  @property({ type: Boolean }) loadingDiffs = false;
  @property({ type: Boolean }) loadingCommits = false;
  @property({ attribute: false }) loadingPatchIds: string[] = [];
  @property({ attribute: false }) patchErrors: ReadonlyMap<string, string> = new Map();
  @property({ type: Boolean }) loadingChat = false;
  @property({ type: Boolean }) runningReview = false;
  @property({ type: Boolean }) runningSummary = false;
  @property({ type: Boolean }) postingGeneratedReview = false;
  @property({ type: Boolean }) postingSummary = false;
  @property({ type: Boolean }) postingInline = false;
  @property({ type: Boolean }) postingDiscussionReply = false;

  // Errors
  @property() targetsError = "";
  @property() detailError = "";
  @property() diffsError = "";
  @property() commitsError = "";
  @property({ attribute: false }) reviewWarnings: string[] = [];

  // Repository
  @property({ attribute: false }) providerRepositoryOptions: ProviderRepositoryOption[] = [];
  @property({ attribute: false }) selectedRepository: ProviderRepositoryOption | null = null;
  @property({ type: Boolean }) providerRepositoryLoading = false;
  @property() providerRepositoryError = "";
  @property({ type: Boolean }) canRunRepositoryWorkflows = false;

  override createRenderRoot() {
    return this;
  }

  protected override willUpdate(changed: PropertyValues<this>) {
    const repositoryChanged = changed.has("selectedRepository") &&
      changed.get("selectedRepository")?.id !== this.selectedRepository?.id;
    if (changed.has("provider") || repositoryChanged) {
      this.showReview = false;
    }
  }

  private async switchReviewPane(show: boolean) {
    this.showReview = show;
    await this.updateComplete;
    if (show) {
      this.querySelector<HTMLButtonElement>(".cr-provider-back")?.focus();
    } else {
      this.querySelector<HTMLButtonElement>("cr-review-list [aria-current='true']")?.focus();
    }
  }

  private emit(name: string, detail?: unknown) {
    this.dispatchEvent(
      new CustomEvent(name, { detail, bubbles: true, composed: true })
    );
  }

  render() {
    const label = providerLabels[this.provider];

    if (this.loading || !this.configured) {
      return html`
        <div class="cr-fade-in flex flex-1 items-center justify-center py-16">
          <div class="cr-empty-state max-w-md">
            ${this.loading ? html`<div class="cr-empty-state__title" role="status">Loading ${label}…</div>` : html`
              <h1 class="cr-empty-state__title">
                ${this.setupError ? "Couldn’t load the workspace" : `${label} is not configured`}
              </h1>
              <div class="cr-empty-state__description">
                ${this.setupError || `Connect ${label} to see its review queue.`}
              </div>
              ${Button({ variant: "default", size: "sm", className: "gap-1.5 mt-3",
                onClick: () => this.emit("section-change", "settings"),
                children: html`<cr-icon .icon=${Settings2} .size=${16}></cr-icon> Open Settings`
              })}
            `}
          </div>
        </div>
      `;
    }

    return html`
      <div class="cr-provider-page" data-pane=${this.showReview ? "review" : "queue"}>
        <header class="cr-provider-heading">
          <h1><cr-provider-icon .provider=${this.provider} .size=${21}></cr-provider-icon>${label}</h1>
          <button type="button" class="cr-provider-back" @click=${() => void this.switchReviewPane(false)}>
            <cr-icon .icon=${ArrowLeft} .size=${15}></cr-icon> Back to queue
          </button>
        </header>
        <div class="cr-review-grid">
          <div class="cr-queue-pane">
            <cr-queue-rail
              .provider=${this.provider}
              .targets=${this.targets}
              .selectedTarget=${this.selectedTarget}
              .stateFilter=${this.stateFilter}
              .searchTerm=${this.searchTerm}
              .loadingTargets=${this.loadingTargets}
              .targetsError=${this.targetsError}
              .configured=${this.configured}
              .selectedRepository=${this.selectedRepository}
              .repositoryOptions=${this.providerRepositoryOptions}
              .repositoryLoading=${this.providerRepositoryLoading}
              .repositoryError=${this.providerRepositoryError}
              @target-selected=${() => void this.switchReviewPane(true)}
            ></cr-queue-rail>
          </div>

          <div class="cr-review-pane">
            <cr-workspace-panel
              .provider=${this.provider}
              .detailTarget=${this.detailTarget}
              .diffFiles=${this.diffFiles}
              .commits=${this.commits}
              .selectedFileId=${this.selectedFileId}
              .selectedLine=${this.selectedLine}
              .commentLocation=${this.commentLocation}
              .workspaceTab=${this.workspaceTab}
              .loadingDetail=${this.loadingDetail}
              .loadingDiffs=${this.loadingDiffs}
              .loadingCommits=${this.loadingCommits}
              .loadingPatchIds=${this.loadingPatchIds}
              .patchErrors=${this.patchErrors}
              .detailError=${this.detailError}
              .diffsError=${this.diffsError}
              .commitsError=${this.commitsError}
              .selectedRepository=${this.selectedRepository}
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
              .summaryDraft=${this.summaryDraft}
              .postingSummary=${this.postingSummary}
              .reviewResult=${this.reviewResult}
              .summaryResult=${this.summaryResult}
              .inlineDraft=${this.inlineDraft}
              .postingInline=${this.postingInline}
              .assistantOpen=${this.analysisPanelOpen}
            ></cr-workspace-panel>

            ${this.analysisPanelOpen ? html`<cr-analysis-rail
              .detailTarget=${this.detailTarget}
              .analysisTab=${this.analysisTab}
               .notice=${this.analysisNotice}
              .canRunWorkflows=${this.canRunRepositoryWorkflows}
              .agentOptions=${this.agentOptions}
              .selectedAgents=${this.selectedAgents}
              .inlineCommentsEnabled=${this.inlineCommentsEnabled}
              .feedbackDraft=${this.feedbackDraft}
              .runningReview=${this.runningReview}
              .postingGeneratedReview=${this.postingGeneratedReview}
              .reviewResult=${this.reviewResult}
              .reviewWarnings=${this.reviewWarnings}
              .runningSummary=${this.runningSummary}
              .summaryResult=${this.summaryResult}
              .chatContext=${this.chatContext}
              .chatHistory=${this.chatHistory}
              .chatQuestion=${this.chatQuestion}
              .loadingChat=${this.loadingChat}
            ></cr-analysis-rail>` : ""}
          </div>
        </div>
      </div>
    `;
  }
}
