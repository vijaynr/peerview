import { LitElement, html, nothing, type PropertyValues } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { guard } from "lit/directives/guard.js";
import { live } from "lit/directives/live.js";
import { repeat } from "lit/directives/repeat.js";
import { ArrowUpRight, Pencil, Trash2 } from "lucide";
import type { ReviewDiscussionMessage, ReviewDiscussionThread } from "../types.js";
import { renderMarkdown } from "./render-markdown.js";
import "./cr-icon.js";

const REPLY_PAGE = 16;
const dates = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });

function dateLabel(value: string) {
  const date = Date.parse(value);
  return Number.isFinite(date) ? dates.format(date) : value;
}

@customElement("cr-discussion-thread")
export class CrDiscussionThread extends LitElement {
  @property({ attribute: false }) thread!: ReviewDiscussionThread;
  @property({ type: Boolean }) replying = false;
  @property() discussionReplyDraft = "";
  @property({ type: Boolean }) postingReply = false;
  @property() editingMessageId = "";
  @property() editingDraft = "";
  @property({ type: Boolean }) savingEdit = false;
  @property() deletingMessageId = "";
  @property({ type: Boolean }) deletingComment = false;
  @property() searchTerm = "";

  @state() private pageFromEnd = 0;
  private inline: ReviewDiscussionMessage["inline"];
  private matchId = "";
  private postingHere = false;
  private scrollToReply = false;

  override createRenderRoot() { return this; }

  protected override willUpdate(changed: PropertyValues<this>) {
    if (changed.has("thread")) this.inline = this.thread.messages.find((message) => message.inline)?.inline;
    const switched = changed.has("thread") && changed.get("thread")?.id !== this.thread.id;
    if (switched) this.postingHere = false;
    if (changed.has("searchTerm") || switched) {
      const index = this.searchTerm ? this.thread.messages.findIndex((message) =>
        message.body.toLowerCase().includes(this.searchTerm) || message.author?.toLowerCase().includes(this.searchTerm)) : -1;
      this.matchId = index < 0 ? "" : this.thread.messages[index].id;
      this.pageFromEnd = index > 0 ? Math.floor((this.thread.messages.length - 1 - index) / REPLY_PAGE) : 0;
    }
    if (this.postingReply && this.replying) this.postingHere = true;
    if (changed.get("postingReply") && !this.postingReply && this.postingHere) {
      if (!this.replying) {
        this.pageFromEnd = 0;
        this.scrollToReply = true;
      }
      this.postingHere = false;
    }
    this.pageFromEnd = Math.min(this.pageFromEnd, Math.max(0, Math.ceil((this.thread.messages.length - 1) / REPLY_PAGE) - 1));
  }

  protected override updated(changed: PropertyValues<this>) {
    if (this.scrollToReply) {
      const feed = this.querySelector<HTMLElement>(".cr-thread-messages");
      if (feed) feed.scrollTop = feed.scrollHeight;
      this.scrollToReply = false;
    }
    if (changed.has("searchTerm") || (changed.has("thread") && changed.get("thread")?.id !== this.thread.id)) {
      const feed = this.querySelector<HTMLElement>(".cr-thread-messages");
      const match = feed?.querySelector<HTMLElement>('[data-search-match="true"]');
      if (feed) feed.scrollTop = match ? match.getBoundingClientRect().top - feed.getBoundingClientRect().top + feed.scrollTop : 0;
    }
    if ((changed.has("editingMessageId") && this.editingMessageId) || (changed.has("replying") && this.replying)) {
      this.querySelector<HTMLTextAreaElement>("textarea")?.focus();
    } else if ((changed.has("editingMessageId") && changed.get("editingMessageId")) ||
               (changed.has("replying") && changed.get("replying"))) {
      if (document.activeElement === document.body) {
        this.querySelector<HTMLElement>(".cr-thread-reply-button, .cr-thread-messages")?.focus({ preventScroll: true });
      }
    }
  }

  private emit(name: string, detail?: unknown) {
    this.dispatchEvent(new CustomEvent(name, { detail, bubbles: true, composed: true }));
  }

  private async changePage(page: number) {
    this.pageFromEnd = page;
    await this.updateComplete;
    this.querySelector<HTMLElement>(".cr-thread-page")?.focus();
  }

  private renderEditor(message?: ReviewDiscussionMessage) {
    const saving = message ? this.savingEdit : this.postingReply;
    const draft = message ? this.editingDraft : this.discussionReplyDraft;
    const cancel = message ? "cancel-edit-discussion-message" : "cancel-reply";
    const target = message ? { threadId: this.thread.id, messageId: message.id } : undefined;
    return html`
      <form class="cr-thread-editor" @submit=${(event: SubmitEvent) => {
        event.preventDefault();
        if (saving || !draft.trim()) return;
        if (message) {
          this.emit("save-discussion-message-edit", { threadId: this.thread.id, messageId: message.id, body: draft.trim() });
        } else {
          this.emit("post-discussion-reply", {
            threadId: this.thread.id, replyTargetId: this.thread.replyTargetId, body: draft.trim(),
          });
        }
      }}>
        <textarea class="cr-textarea" rows="3" aria-label=${message ? "Edit comment" : "Reply"}
          placeholder=${message ? "" : "Write a reply"} .value=${live(draft)} ?readonly=${saving}
          @input=${(event: Event) => {
            const body = (event.target as HTMLTextAreaElement).value;
            if (target) this.emit("discussion-edit-draft-change", { ...target, body });
            else this.emit("reply-draft-change", body);
          }}
          @keydown=${(event: KeyboardEvent) => {
            if (event.isComposing || saving) return;
            if (event.key === "Escape") this.emit(cancel, target);
            if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
              event.preventDefault();
              (event.currentTarget as HTMLTextAreaElement).form?.requestSubmit();
            }
          }}></textarea>
        <div class="cr-thread-actions">
          <button class="cr-comment-action" type="button" ?disabled=${saving} @click=${() => this.emit(cancel, target)}>Cancel</button>
          <button class="cr-comment-action cr-comment-action--primary" type="submit" ?disabled=${saving || !draft.trim()}>
            ${message ? (saving ? "Saving…" : "Save comment") : (saving ? "Posting…" : "Post reply")}
          </button>
        </div>
      </form>
    `;
  }

  private renderMessage(message: ReviewDiscussionMessage, root = false) {
    const editing = this.editingMessageId === message.id;
    const deleting = this.deletingMessageId === message.id;
    const busy = this.deletingComment || this.savingEdit || this.postingReply;
    const date = message.updatedAt || message.createdAt;
    const link = message.url && /^https?:\/\//i.test(message.url) ? message.url : "";
    return html`
      <article class="cr-thread-message" data-root=${String(root)} data-search-match=${String(message.id === this.matchId)}>
        <header class="cr-thread-message__header">
          <div class="cr-thread-message__identity">
            <strong>${message.author || "Unknown author"}</strong>
            ${date ? html`<time datetime=${date}>${dateLabel(date)}</time>` : nothing}
          </div>
          <div class="cr-thread-actions">
            ${link ? html`<a class="cr-comment-icon" href=${link} target="_blank" rel="noreferrer"
              aria-label="Open comment on provider" title="Open comment on provider"><cr-icon .icon=${ArrowUpRight} .size=${15}></cr-icon></a>` : nothing}
            ${editing ? nothing : html`
              ${message.canEdit === false ? nothing : html`
                <button type="button" class="cr-comment-icon" aria-label="Edit comment" title="Edit comment" ?disabled=${busy}
                  @click=${() => this.emit("start-edit-discussion-message", { thread: this.thread, message })}><cr-icon .icon=${Pencil} .size=${14}></cr-icon></button>`}
              ${message.canDelete === false ? nothing : html`
                <button type="button" class="cr-comment-icon" aria-label=${deleting ? "Deleting comment" : "Delete comment"} title="Delete comment" ?disabled=${busy}
                  @click=${() => this.emit("delete-discussion-message", { threadId: this.thread.id, messageId: message.id })}><cr-icon .icon=${Trash2} .size=${14}></cr-icon></button>`}
            `}
          </div>
        </header>
        ${editing ? this.renderEditor(message) : guard([message.body], () => renderMarkdown(message.body, {
          compact: true, emptyText: "Empty comment.",
        }))}
      </article>
    `;
  }

  render() {
    const { messages, replyable } = this.thread;
    const root = messages[0];
    const end = Math.max(1, messages.length - this.pageFromEnd * REPLY_PAGE);
    const start = Math.max(1, end - REPLY_PAGE);
    const inline = this.inline;
    return html`
      <section class="cr-discussion-thread" aria-label="Conversation">
        ${inline ? html`
          <button class="cr-thread-location" type="button" title="Open in diff"
            @click=${() => this.emit("open-comment-location", inline)}>
            <code>${inline.filePath}${inline.line ? `:${inline.line}` : ""}</code>
            <span>View in diff</span>
          </button>` : nothing}
        <div class="cr-thread-messages" tabindex="-1">
          ${root ? this.renderMessage(root, true) : nothing}
          ${start > 1 || this.pageFromEnd ? html`
            <nav class="cr-thread-page" tabindex="-1" aria-label="Reply pages">
              <button type="button" class="cr-comment-action" ?disabled=${start === 1 || Boolean(this.editingMessageId)}
                @click=${() => void this.changePage(this.pageFromEnd + 1)}>Older replies</button>
              <span role="status">${start}–${end - 1} of ${messages.length - 1}</span>
              <button type="button" class="cr-comment-action" ?disabled=${this.pageFromEnd === 0 || Boolean(this.editingMessageId)}
                @click=${() => void this.changePage(this.pageFromEnd - 1)}>Newer replies</button>
            </nav>` : nothing}
          ${repeat(messages.slice(start, end), (message) => message.id, (message) => this.renderMessage(message))}
        </div>
        ${this.replying ? this.renderEditor() : replyable ? html`
          <button type="button" class="cr-comment-action cr-thread-reply-button"
            ?disabled=${this.postingReply || this.savingEdit || this.deletingComment}
            @click=${() => this.emit("start-reply", this.thread)}>Reply</button>` : nothing}
      </section>
    `;
  }
}
