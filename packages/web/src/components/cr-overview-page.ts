import { LitElement, html } from "lit";
import { customElement, property } from "lit/decorators.js";
import { ArrowRight } from "lucide";
import {
  providerLabels,
  providerOrder,
  type DashboardData,
  type DashboardSection,
  type ProviderId,
  type ProviderRepositoryOption,
} from "../types.js";
import "./cr-icon.js";
import "./cr-provider-icon.js";

@customElement("cr-overview-page")
export class CrOverviewPage extends LitElement {
  @property({ attribute: false }) dashboard: DashboardData | null = null;
  @property({ attribute: false }) selectedRepositories: Record<
    ProviderId,
    ProviderRepositoryOption | null
  > = { gitlab: null, github: null, reviewboard: null };
  @property({ type: Boolean }) loading = false;
  @property() error = "";

  override createRenderRoot() {
    return this;
  }

  private goTo(section: DashboardSection) {
    this.dispatchEvent(
      new CustomEvent("section-change", { detail: section, bubbles: true, composed: true })
    );
  }

  private renderProvider(provider: ProviderId) {
    const configured = this.dashboard?.providers?.[provider]?.configured;
    const repository = configured ? this.selectedRepositories[provider] : null;

    const section = configured ? provider : "settings";
    return html`
      <a href="#/${section}" class="cr-overview-provider" @click=${(event: MouseEvent) => {
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        this.goTo(section);
      }}>
        <span class="cr-overview-provider__icon">
          <cr-provider-icon .provider=${provider} .size=${20}></cr-provider-icon>
        </span>
        <span class="cr-overview-provider__body">
          <strong>${providerLabels[provider]}</strong>
          ${repository ? html`<span class="cr-overview-provider__detail" title=${repository.label}>${repository.label}</span>` : ""}
        </span>
        <span class="cr-overview-provider__status">
          ${repository ? "Open queue" : configured ? "Choose repository" : "Connect"}
        </span>
        <cr-icon .icon=${ArrowRight} .size=${16} class="cr-overview-provider__arrow"></cr-icon>
      </a>
    `;
  }

  render() {
    return html`
      <div class="cr-overview">
        <h1 class="cr-page-title" id="review-queues-title">Review queues</h1>
        <section aria-labelledby="review-queues-title" aria-busy=${String(this.loading)}>
            ${this.error
              ? html`<p class="cr-overview-message" role="alert">Couldn’t load the workspace. ${this.error}</p>`
              : this.loading && !this.dashboard
                ? html`<p class="cr-overview-message cr-overview-loading" role="status">Loading providers…</p>`
                : html`<div class="cr-overview-provider-list">
                    ${providerOrder.map((provider) => this.renderProvider(provider))}
                  </div>`}
        </section>
      </div>
    `;
  }
}
