import { LitElement, html } from "lit";
import { customElement, property } from "lit/decorators.js";
import { RefreshCw, Search } from "lucide";
import {
  providerLabels,
  providerQueueLabels,
  reviewStates,
  type ProviderId,
  type ProviderRepositoryOption,
  type ReviewState,
  type ReviewTarget,
} from "../types.js";
import "./cr-icon.js";
import "./cr-provider-repository-picker.js";
import "./cr-review-list.js";

@customElement("cr-queue-rail")
export class CrQueueRail extends LitElement {
  @property() provider: ProviderId = "gitlab";
  @property({ attribute: false }) targets: ReviewTarget[] = [];
  @property({ attribute: false }) selectedTarget: ReviewTarget | null = null;
  @property() stateFilter: ReviewState = "opened";
  @property() searchTerm = "";
  @property({ type: Boolean }) loadingTargets = false;
  @property() targetsError = "";
  @property({ type: Boolean }) configured = true;
  @property({ attribute: false }) selectedRepository: ProviderRepositoryOption | null = null;

  // Repository picker
  @property({ attribute: false }) repositoryOptions: ProviderRepositoryOption[] = [];
  @property({ type: Boolean }) repositoryLoading = false;
  @property() repositoryError = "";

  override createRenderRoot() {
    return this;
  }

  private emit(name: string, detail?: unknown) {
    this.dispatchEvent(
      new CustomEvent(name, { detail, bubbles: true, composed: true })
    );
  }

  private get filteredTargets() {
    const search = this.searchTerm.trim().toLowerCase();
    if (!search) return this.targets;
    return this.targets.filter((t) =>
      [t.title, t.author, t.sourceBranch, t.targetBranch, t.repository, String(t.id)]
        .filter(Boolean)
        .join(" ")
        .toLowerCase()
        .includes(search)
    );
  }

  render() {
    const filtered = this.filteredTargets;
    const queueLabel = providerQueueLabels[this.provider];
    const searching = Boolean(this.searchTerm.trim());
    let emptyTitle = "";
    let emptyDescription = "";

    if (!this.selectedRepository) {
      emptyTitle = this.repositoryLoading
        ? "Loading repositories…"
        : `Choose a ${providerLabels[this.provider]} repository`;
    } else if (searching) {
      emptyTitle = "No matching requests";
      emptyDescription = "Try a different title, author, branch, or request number.";
    }

    return html`
      <section class="cr-queue-surface" aria-label=${queueLabel}>
          <div class="cr-queue-repository">
            <cr-provider-repository-picker
              .provider=${this.provider}
              .options=${this.repositoryOptions}
              .selectedId=${this.selectedRepository?.id || ""}
              .loading=${this.repositoryLoading}
              .error=${this.repositoryError}
            ></cr-provider-repository-picker>
          </div>

          <div class="cr-queue-controls">
            <div class="cr-queue-heading">
              <h2>${queueLabel}</h2>
              ${this.selectedRepository ? html`
                <button type="button" class="cr-queue-refresh" title="Refresh queue" aria-label="Refresh queue"
                  ?disabled=${this.loadingTargets} @click=${() => this.emit("queue-refresh")}>
                  <cr-icon .icon=${RefreshCw} .size=${15}></cr-icon>
                </button>
              ` : ""}
            </div>

            <div class="cr-queue-filters">
              <select aria-label="Request state" ?disabled=${!this.selectedRepository}
                @change=${(event: Event) => this.emit("state-filter-change", (event.target as HTMLSelectElement).value)}>
                ${reviewStates.map((state) => html`<option value=${state} ?selected=${state === this.stateFilter}>
                  ${state === "opened" ? "Open" : this.provider === "reviewboard" && state === "merged"
                    ? "Submitted" : state.charAt(0).toUpperCase() + state.slice(1)}
                </option>`)}
              </select>
              <label class="cr-queue-search">
                <cr-icon .icon=${Search} .size=${14}></cr-icon>
                <input
                  type="search"
                  aria-label="Search requests"
                  placeholder="Search requests"
                  ?disabled=${!this.selectedRepository}
                  .value=${this.searchTerm}
                  @input=${(e: Event) => {
                    this.emit("search-change", (e.target as HTMLInputElement).value);
                  }}
                />
              </label>
            </div>
          </div>

          <cr-review-list
            .provider=${this.provider}
            .targets=${filtered}
            .selectedId=${this.selectedTarget?.id ?? 0}
            .loading=${this.loadingTargets}
            .error=${this.targetsError}
            .configured=${this.configured}
            .emptyTitle=${emptyTitle}
            .emptyDescription=${emptyDescription}
            .showState=${this.stateFilter === "all"}
            @review-selected=${(e: CustomEvent<ReviewTarget>) => this.emit("target-selected", e.detail)}
          ></cr-review-list>
      </section>
    `;
  }
}
