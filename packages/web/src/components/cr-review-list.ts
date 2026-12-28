import { LitElement, html } from "lit";
import { repeat } from "lit/directives/repeat.js";
import { ChevronRight } from "lucide";
import { Badge } from "@mariozechner/mini-lit/dist/Badge.js";
import { providerLabels, type ProviderId, type ReviewTarget } from "../types.js";
import "./cr-icon.js";

export class CrReviewList extends LitElement {
  static properties = {
    provider: {},
    targets: { attribute: false },
    selectedId: { type: Number },
    loading: { type: Boolean },
    error: {},
    configured: { type: Boolean },
    emptyTitle: {},
    emptyDescription: {},
    showState: { type: Boolean },
  };

  override createRenderRoot() { return this; }

  declare provider: ProviderId;
  declare targets: ReviewTarget[];
  declare selectedId: number;
  declare loading: boolean;
  declare error: string;
  declare configured: boolean;
  declare emptyTitle: string;
  declare emptyDescription: string;
  declare showState: boolean;

  constructor() {
    super();
    this.provider = "gitlab";
    this.targets = [];
    this.selectedId = 0;
    this.loading = false;
    this.error = "";
    this.configured = true;
    this.emptyTitle = "";
    this.emptyDescription = "";
    this.showState = false;
  }

  private emitSelect(target: ReviewTarget) {
    this.dispatchEvent(
      new CustomEvent("review-selected", {
        detail: target,
        bubbles: true,
        composed: true,
      })
    );
  }
  private formatLabel(value: string | undefined) {
    if (!value) {
      return "";
    }

    const normalized = value.replace(/[_-]+/g, " ").trim();
    if (!normalized) {
      return "";
    }

    return normalized.charAt(0).toUpperCase() + normalized.slice(1);
  }

  private requestLabel(plural = true) {
    if (this.provider === "gitlab") {
      return plural ? "merge requests" : "merge request";
    }

    if (this.provider === "github") {
      return plural ? "pull requests" : "pull request";
    }

    return plural ? "review requests" : "review request";
  }

  private renderStateShell(
    title: string,
    description: string,
    warning = false,
  ) {
    return html`
      <div class="min-h-0 flex-1 overflow-y-auto pr-1">
        <div class="cr-empty-state ${warning ? "cr-empty-state--warning" : ""}">
          <div class="cr-empty-state__title">${title}</div>
          ${description ? html`<div class="cr-empty-state__description">${description}</div>` : ""}
        </div>
      </div>
    `;
  }

  render() {
    if (!this.configured) {
      return this.renderStateShell(
        `${providerLabels[this.provider]} is not configured`,
        `Update CR settings before loading the ${this.requestLabel()} queue.`,
        true,
      );
    }

    if (this.loading && this.targets.length === 0) {
      return html`
        <div class="min-h-0 flex-1 overflow-y-auto pr-1">
          <div class="cr-loader-shell" role="status">
            <span class="cr-spinner cr-spinner--sm"></span>
            <span class="text-sm text-foreground/50">Loading ${this.requestLabel()}…</span>
          </div>
        </div>
      `;
    }

    if (this.error) {
      return this.renderStateShell(
        `Unable to load ${this.requestLabel()}`,
        this.error,
        true,
      );
    }

    if (this.targets.length === 0) {
      if (this.emptyTitle || this.emptyDescription) {
        return this.renderStateShell(
          this.emptyTitle || `No ${this.requestLabel()} selected`,
          this.emptyDescription,
        );
      }

      return this.renderStateShell(
        `No ${this.requestLabel()} found`,
        "Try a different status.",
      );
    }

    return html`
      <ul class="cr-queue-list">
        ${repeat(this.targets, (target) => target.id,
          (target) => html`
            <li>
              <button type="button" class="cr-queue-row" aria-current=${target.id === this.selectedId ? "true" : "false"}
                @click=${() => this.emitSelect(target)}>
                <span class="cr-queue-row__marker">
                  <code>${this.requestPrefix(target)}</code>
                  <cr-icon .icon=${ChevronRight} .size=${14}></cr-icon>
                </span>
                <strong class="cr-queue-row__title">${target.title}</strong>
                <span class="cr-queue-row__meta">
                  ${target.author ? html`<span>${target.author}</span>` : ""}
                  ${this.showState && target.state ? html`<span>${this.formatLabel(target.state)}</span>` : ""}
                  ${target.draft ? Badge({ variant: "secondary", className: "text-[0.65rem]", children: "Draft" }) : ""}
                </span>
              </button>
            </li>
          `
        )}
      </ul>
    `;
  }

  private requestPrefix(target: ReviewTarget): string {
    return this.provider === "gitlab" ? `!${target.id}` : `#${target.id}`;
  }
}

customElements.define("cr-review-list", CrReviewList);
