import { LitElement, html, nothing, type PropertyValues } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { guard } from "lit/directives/guard.js";
import { live } from "lit/directives/live.js";
import { repeat } from "lit/directives/repeat.js";
import { ArrowLeft, ChevronRight, Plus, RefreshCw, Search } from "lucide";
import type { ReviewDiscussionThread, ReviewWorkflowResult } from "../types.js";
import { getVirtualWindow, type Viewport } from "../virtual-window.js";
import "./cr-icon.js";
import "./cr-discussion-thread.js";

const THREAD_HEIGHT = 58;
type Filter = "all" | "general" | "inline" | "resolved";

@customElement("cr-comments-workspace")
export class CrCommentsWorkspace extends LitElement {
  @property({ attribute: false }) reviewResult: ReviewWorkflowResult | null = null;
  @property({ attribute: false }) summaryResult: ReviewWorkflowResult | null = null;
  @property() summaryDraft = "";
  @property({ type: Boolean }) postingSummary = false;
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

  @state() private query = "";
  @state() private filter: Filter = "all";
  @state() private selectedId = "";
  @state() private focusedId = "";
  @state() private showingThread = false;
  @state() private composing = false;
  @state() private viewport: Viewport = { top: 0, height: 480 };

  private visible: ReviewDiscussionThread[] = [];
  private hasResolved = false;
  private indexes = new Map<string, number>();
  private resize: ResizeObserver | null = null;
  private list: HTMLElement | null = null;

  override createRenderRoot() { return this; }

  override connectedCallback() {
    super.connectedCallback();
    this.resize = new ResizeObserver(() => this.readViewport());
    this.requestUpdate();
  }

  override disconnectedCallback() {
    this.resize?.disconnect();
    this.resize = null;
    this.list = null;
    super.disconnectedCallback();
  }

  protected override willUpdate(changed: PropertyValues) {
    const filtersChanged = changed.has("query") || changed.has("filter");
    const threadsChanged = changed.has("discussions");
    if (threadsChanged) this.hasResolved = this.discussions.some((thread) => thread.resolved);
    if (filtersChanged || threadsChanged) {
      this.visible = this.filter === "all" && !this.query ? this.discussions : this.discussions.filter((thread) =>
        (this.filter === "all" || (this.filter === "resolved" ? thread.resolved : thread.kind === this.filter)) &&
        (!this.query || thread.title.toLowerCase().includes(this.query) ||
          thread.messages.some((message) => message.body.toLowerCase().includes(this.query) ||
            message.author?.toLowerCase().includes(this.query)))
      );
      this.indexes = new Map(this.visible.map((thread, index) => [thread.id, index]));
      if (filtersChanged || !this.indexes.has(this.selectedId)) {
        this.selectedId = this.visible[0]?.id ?? "";
        if (this.list) this.list.scrollTop = 0;
        this.viewport = { ...this.viewport, top: 0 };
      }
      if (filtersChanged || !this.indexes.has(this.focusedId)) this.focusedId = this.selectedId;
    }
    if (changed.get("postingSummary") && !this.postingSummary && !this.summaryDraft.trim()) {
      this.composing = false;
      this.selectedId = this.visible[0]?.id ?? "";
      this.focusedId = this.selectedId;
      this.showingThread = Boolean(this.selectedId);
      if (this.list) this.list.scrollTop = 0;
      this.viewport = { ...this.viewport, top: 0 };
    }
  }

  protected override updated(changed: PropertyValues) {
    const list = this.querySelector<HTMLElement>(".cr-comment-inbox");
    if (list !== this.list) {
      if (this.list) this.resize?.unobserve(this.list);
      this.list = list;
      if (list) this.resize?.observe(list);
    }
    if (changed.has("composing") && this.composing) this.querySelector<HTMLTextAreaElement>("#cr-new-comment")?.focus();
    else if (changed.get("postingSummary") && !this.postingSummary && !this.composing) {
      this.querySelector<HTMLElement>(".cr-comments-heading")?.focus({ preventScroll: true });
    }
  }

  private emit(name: string, detail?: unknown) {
    this.dispatchEvent(new CustomEvent(name, { detail, bubbles: true, composed: true }));
  }

  private readViewport() {
    if (!this.list?.clientHeight) return;
    const next = { top: this.list.scrollTop, height: this.list.clientHeight };
    const before = getVirtualWindow(this.visible.length, this.viewport, THREAD_HEIGHT);
    const after = getVirtualWindow(this.visible.length, next, THREAD_HEIGHT);
    if (next.height !== this.viewport.height || before.start !== after.start || before.offset !== after.offset) {
      this.viewport = next;
    }
  }

  private async openThread(thread: ReviewDiscussionThread) {
    this.selectedId = thread.id;
    this.focusedId = thread.id;
    this.composing = false;
    this.showingThread = true;
    await this.updateComplete;
    const back = this.querySelector<HTMLButtonElement>(".cr-comments-back");
    if (back?.getClientRects().length) back.focus();
  }

  private async backToThreads() {
    this.showingThread = false;
    this.composing = false;
    await this.updateComplete;
    this.list?.focus();
  }

  private navigate(event: KeyboardEvent) {
    if (!this.list || !this.visible.length) return;
    const index = this.indexes.get(this.focusedId) ?? 0;
    let next: number;
    switch (event.key) {
      case "ArrowDown": next = index + 1; break;
      case "ArrowUp": next = index - 1; break;
      case "Home": next = 0; break;
      case "End": next = this.visible.length - 1; break;
      case "Enter":
      case " ":
        event.preventDefault();
        void this.openThread(this.visible[index]);
        return;
      default: return;
    }
    event.preventDefault();
    next = Math.max(0, Math.min(next, this.visible.length - 1));
    this.focusedId = this.visible[next].id;
    const height = this.list.clientHeight;
    const range = Math.max(1, this.visible.length * THREAD_HEIGHT - height);
    const physicalRange = this.list.scrollHeight - height;
    const top = next * THREAD_HEIGHT * physicalRange / range;
    if (top < this.list.scrollTop) this.list.scrollTop = top;
    if (top + THREAD_HEIGHT > this.list.scrollTop + height) this.list.scrollTop = top + THREAD_HEIGHT - height;
    this.readViewport();
  }

  private renderInbox() {
    const { start, end, offset, scrollHeight } = getVirtualWindow(this.visible.length, this.viewport, THREAD_HEIGHT);
    const index = this.indexes.get(this.focusedId);
    return html`
      <div class="cr-comment-inbox-tools">
        <form class="cr-comment-search" aria-label="Search comments" @submit=${(event: SubmitEvent) => {
          event.preventDefault();
          this.query = String(new FormData(event.currentTarget as HTMLFormElement).get("query") ?? "").trim().toLowerCase();
        }}>
          <input name="query" type="search" aria-label="Find comments" placeholder="Find comments"
            @input=${(event: Event) => { if (!(event.target as HTMLInputElement).value) this.query = ""; }}>
          <button type="submit" class="cr-comment-icon" aria-label="Search comments" title="Search comments">
            <cr-icon .icon=${Search} .size=${15}></cr-icon>
          </button>
        </form>
        <select aria-label="Filter threads" .value=${this.filter}
          @change=${(event: Event) => { this.filter = (event.target as HTMLSelectElement).value as Filter; }}>
          <option value="all">All</option><option value="general">General</option><option value="inline">Inline</option>
          ${this.hasResolved || this.filter === "resolved" ? html`<option value="resolved">Resolved</option>` : nothing}
        </select>
      </div>
      <div class="cr-comment-inbox" tabindex="0" role="listbox" aria-label="Comment threads"
        aria-activedescendant=${index !== undefined && index >= start && index < end ? `cr-thread-${index}` : nothing}
        @scroll=${this.readViewport} @keydown=${this.navigate}
        @click=${(event: MouseEvent) => {
          const row = (event.target as HTMLElement).closest<HTMLElement>("[data-thread-index]");
          if (row) void this.openThread(this.visible[Number(row.dataset.threadIndex)]);
        }}>
        <div class="cr-comment-inbox-space" style="height:${scrollHeight}px">
          <div class="cr-comment-inbox-window" style="top:${offset}px">
            ${repeat(this.visible.slice(start, end), (thread) => thread.id, (thread, relative) => {
              const root = thread.messages[0];
              const index = start + relative;
              const replies = thread.messages.length - 1;
              const path = thread.kind === "inline" ? thread.title : "";
              return html`
                <div class="cr-comment-thread-row" aria-selected=${String(thread.id === this.selectedId)}
                  data-focused=${String(thread.id === this.focusedId)}
                  aria-posinset=${index + 1} aria-setsize=${this.visible.length} role="option"
                  id=${`cr-thread-${index}`} data-thread-index=${index}>
                  <span class="cr-comment-thread-row__text">
                    <strong title=${path || root?.author || ""}>${path || root?.author || "Unknown author"}</strong>
                    <span>${root?.body.trimStart().slice(0, 180) || "Empty comment"}</span>
                  </span>
                  <span class="cr-comment-thread-row__status">
                    ${thread.resolved ? html`<span>Resolved</span>` : nothing}
                    ${replies > 0 ? html`<span>${replies} ${replies === 1 ? "reply" : "replies"}</span>` : nothing}
                  </span>
                  <cr-icon .icon=${ChevronRight} .size=${14}></cr-icon>
                </div>`;
            })}
          </div>
        </div>
      </div>
    `;
  }

  private renderComposer() {
    const review = this.reviewResult?.overallSummary || this.reviewResult?.output;
    const summary = this.summaryResult?.output;
    const insert = (body: string) => {
      this.emit("summary-draft-change", [this.summaryDraft.trimEnd(), body].filter(Boolean).join("\n\n"));
      this.querySelector<HTMLTextAreaElement>("#cr-new-comment")?.focus();
    };
    return html`
      <form class="cr-comment-compose" @submit=${(event: SubmitEvent) => {
        event.preventDefault();
        if (!this.postingSummary && this.summaryDraft.trim()) this.emit("post-summary-comment");
      }}>
        <label for="cr-new-comment">New comment</label>
        <textarea id="cr-new-comment" class="cr-textarea" rows="5" placeholder="Write a comment"
          .value=${live(this.summaryDraft)} ?readonly=${this.postingSummary}
          @input=${(event: Event) => this.emit("summary-draft-change", (event.target as HTMLTextAreaElement).value)}
          @keydown=${(event: KeyboardEvent) => {
            if (event.isComposing || this.postingSummary || event.key !== "Enter" || !(event.metaKey || event.ctrlKey)) return;
            event.preventDefault();
            (event.currentTarget as HTMLTextAreaElement).form?.requestSubmit();
          }}></textarea>
        <div class="cr-thread-actions">
          ${review ? html`<button type="button" class="cr-comment-action" ?disabled=${this.postingSummary}
            @click=${() => insert(review)}>Insert AI review</button>` : nothing}
          ${summary ? html`<button type="button" class="cr-comment-action" ?disabled=${this.postingSummary}
            @click=${() => insert(summary)}>Insert summary</button>` : nothing}
          <button type="button" class="cr-comment-action" ?disabled=${this.postingSummary}
            @click=${() => void this.backToThreads()}>Close composer</button>
          <button type="submit" class="cr-comment-action cr-comment-action--primary" title="Post comment (Ctrl+Enter or ⌘+Enter)"
            ?disabled=${this.postingSummary || !this.summaryDraft.trim()}>${this.postingSummary ? "Posting…" : "Post comment"}</button>
        </div>
      </form>`;
  }

  render() {
    const thread = this.visible[this.indexes.get(this.selectedId) ?? -1];
    const editingId = thread?.id === this.editingDiscussionThreadId
      ? this.editingDiscussionMessageId : "";
    const replying = Boolean(thread && this.replyingToThreadId === thread.id);
    return html`
      <section class="cr-comments-desk" data-view=${this.showingThread ? "thread" : "index"} aria-label="Comments">
        <header class="cr-comments-toolbar">
          <h3 class="cr-comments-heading" tabindex="-1">Discussion</h3>
          <div class="cr-thread-actions">
            <button type="button" class="cr-comment-icon" aria-label="Refresh comments" title="Refresh comments"
              ?disabled=${this.loadingDiscussions} @click=${() => this.emit("refresh-discussions")}><cr-icon .icon=${RefreshCw} .size=${15}></cr-icon></button>
            <button type="button" class="cr-comment-action ${this.composing || replying || editingId ? "" : "cr-comment-action--primary"}"
              ?disabled=${this.postingSummary}
              @click=${() => { this.composing = true; this.showingThread = true; }}>
              <cr-icon .icon=${Plus} .size=${15}></cr-icon> ${this.summaryDraft && !this.composing ? "Continue draft" : "New comment"}
            </button>
          </div>
        </header>
        ${this.discussionsError ? html`<div class="cr-comments-notice" role="alert"><span>${this.discussionsError}</span>
          <button type="button" class="cr-comment-action" @click=${() => this.emit("refresh-discussions")}>Retry</button></div>`
          : this.loadingDiscussions ? html`<span class="sr-only" role="status">Loading comments…</span>` : nothing}
        <div class="cr-comments-grid">
          <section class="cr-comments-index" aria-label="Threads" aria-busy=${String(this.loadingDiscussions)}>
            ${guard([this.visible, this.viewport, this.filter, this.selectedId, this.focusedId, this.hasResolved], () => this.renderInbox())}
            ${this.query || this.filter !== "all" ? html`<span class="sr-only" role="status">${this.visible.length} matching threads</span>` : nothing}
            ${!this.visible.length ? html`<p class="cr-comments-empty">${this.loadingDiscussions ? "Loading comments…"
              : this.discussions.length ? "No matching threads."
                : this.discussionsError ? "Comments couldn’t be loaded." : "No comments yet."}</p>` : nothing}
          </section>
          <div class="cr-comments-content">
            <button type="button" class="cr-comment-action cr-comments-back" @click=${() => void this.backToThreads()}>
              <cr-icon .icon=${ArrowLeft} .size=${14}></cr-icon> Back to threads
            </button>
            ${this.composing ? this.renderComposer() : thread ? html`<cr-discussion-thread
              .thread=${thread}
              .replying=${replying}
              .discussionReplyDraft=${replying ? this.discussionReplyDraft : ""}
              .postingReply=${this.postingDiscussionReply}
              .editingMessageId=${editingId}
              .editingDraft=${editingId ? this.editingDiscussionDraft : ""}
              .savingEdit=${this.savingDiscussionMessage}
              .deletingMessageId=${thread.id === this.deletingDiscussionThreadId ? this.deletingDiscussionMessageId : ""}
              .deletingComment=${Boolean(this.deletingDiscussionMessageId)}
              .searchTerm=${this.query}
            ></cr-discussion-thread>` : nothing}
          </div>
        </div>
      </section>`;
  }
}
