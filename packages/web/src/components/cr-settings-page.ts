import { LitElement, html, nothing } from "lit";
import { customElement, property } from "lit/decorators.js";
import { live } from "lit/directives/live.js";
import { Button } from "@mariozechner/mini-lit/dist/Button.js";
import type { TestConnectionResult } from "../api.js";
import { isDesktop } from "../desktop-bridge.js";
import { providerLabels, providerOrder, type ReviewAgentOption } from "../types.js";
import "./cr-provider-icon.js";

const connectionFields = {
  gitlab: ["gitlabUrl", "gitlabKey", "gitlabEnabled", "gitlabWebhookEnabled", "gitlabWebhookSecret"],
  github: ["githubUrl", "githubToken", "githubEnabled", "githubWebhookEnabled", "githubWebhookSecret"],
  reviewboard: ["rbUrl", "rbToken", "reviewboardEnabled", "reviewboardWebhookEnabled", "rbWebhookSecret"],
} as const;

@customElement("cr-settings-page")
export class CrSettingsPage extends LitElement {
  @property({ attribute: false }) configDraft: Record<string, unknown> = {};
  @property({ attribute: false }) configBaseline: Record<string, unknown> = {};
  @property({ attribute: false }) agentOptions: ReviewAgentOption[] = [];
  @property({ attribute: false }) testResults: Partial<Record<keyof typeof connectionFields | "openai", TestConnectionResult & { testing?: boolean }>> = {};
  @property({ type: Boolean }) savingConfig = false;
  @property({ type: Boolean }) loadingConfig = false;

  override createRenderRoot() { return this; }

  private emit(name: string, detail?: unknown) {
    this.dispatchEvent(new CustomEvent(name, { detail, bubbles: true, composed: true }));
  }

  private field(label: string, key: string, type = "text", hint = "") {
    return html`<label class="cr-setting-field" title=${hint}>
      <span>${label}</span>
      <input type=${type} .value=${live(String(this.configDraft[key] ?? ""))} ?disabled=${this.savingConfig}
        @input=${(event: Event) => this.emit("config-field-change", { key, value: (event.target as HTMLInputElement).value })}>
    </label>`;
  }

  private toggle(label: string, key: string) {
    return html`<label class="cr-setting-checkbox"><input type="checkbox" .checked=${live(Boolean(this.configDraft[key]))}
      ?disabled=${this.savingConfig} @change=${(event: Event) => this.emit("config-field-change", {
        key, value: (event.target as HTMLInputElement).checked,
      })}> ${label}</label>`;
  }

  private testConnection(provider: keyof typeof connectionFields | "openai") {
    const result = this.testResults[provider];
    return html`<div class="cr-setting-actions">
      ${Button({
        variant: "outline", size: "sm", disabled: Boolean(result?.testing) || this.savingConfig,
        onClick: () => this.emit("test-connection", provider),
        children: result?.testing ? "Testing connection…" : "Test connection",
      })}
      ${result && !result.testing ? html`<span role="status" class=${result.ok ? "text-muted-foreground" : "text-destructive"}>
        ${result.ok ? "Connected" : result.message}
      </span>` : nothing}
    </div>`;
  }

  render() {
    if (this.loadingConfig && !this.savingConfig) return html`<div class="cr-settings"><h1 class="cr-page-title">Settings</h1>
      <p role="status" class="cr-overview-message">Loading settings…</p></div>`;
    const dirty = JSON.stringify(this.configDraft) !== JSON.stringify(this.configBaseline);
    const agents = this.configDraft.defaultReviewAgents as string[] | undefined;

    return html`<div class="cr-settings">
      <h1 class="cr-page-title">Settings</h1>
      <section aria-labelledby="cr-connections">
        <h2 id="cr-connections">Connections</h2>
        ${providerOrder.map((provider) => {
          const [url, token, enabled] = connectionFields[provider];
          const name = providerLabels[provider];
          return html`<fieldset class="cr-setting-provider">
            <legend><cr-provider-icon .provider=${provider} .size=${17}></cr-provider-icon> ${name}</legend>
            ${this.toggle(`Enable ${name}`, enabled)}
            ${this.configDraft[enabled] ? html`
              <div class="cr-setting-fields">
                ${this.field(`${name} URL`, url, "text", provider === "github" ? "Leave blank for github.com." : "")}
                ${this.field(`${name} token`, token, "password")}
              </div>
              ${this.testConnection(provider)}
            ` : nothing}
          </fieldset>`;
        })}
      </section>

      <details class="cr-setting-section">
        <summary>AI assistant</summary>
        <div class="cr-setting-fields">
          ${this.field("API URL", "openaiApiUrl")}
          ${this.field("API key", "openaiApiKey", "password")}
          ${this.field("Model", "openaiModel")}
        </div>
        ${this.testConnection("openai")}
        ${this.agentOptions.length ? html`<fieldset class="cr-setting-agents">
          <legend>Default review agents</legend>
          ${this.agentOptions.map((option) => html`<label class="cr-setting-checkbox">
            <input type="checkbox" .checked=${live(Boolean(agents?.includes(option.value)))} ?disabled=${this.savingConfig}
              @change=${(event: Event) => this.emit("agent-default-toggle", {
                value: option.value, checked: (event.target as HTMLInputElement).checked,
              })}>
            ${option.title}
          </label>`)}
        </fieldset>` : nothing}
      </details>

      <details class="cr-setting-section">
        <summary>Terminal</summary>
        <label class="cr-setting-field"><span>Terminal theme</span>
          <select .value=${live(String(this.configDraft.terminalTheme ?? ""))} ?disabled=${this.savingConfig}
            @change=${(event: Event) => this.emit("config-field-change", { key: "terminalTheme", value: (event.target as HTMLSelectElement).value })}>
            <option value="">Auto</option><option value="light">Light</option><option value="dark">Dark</option>
          </select>
        </label>
      </details>

      ${isDesktop() ? nothing : html`
        <details class="cr-setting-section">
          <summary>Webhooks</summary>
          ${providerOrder.map((provider) => {
            const [, , , enabled, secret] = connectionFields[provider];
            const name = providerLabels[provider];
            return html`<div class="cr-setting-webhook">
              ${this.toggle(`${name} webhook`, enabled)}
              ${this.configDraft[enabled] ? html`
                <code>/webhook/${provider}</code>
                ${this.field(`${name} webhook secret`, secret, "password")}
              ` : nothing}
            </div>`;
          })}
          <div class="cr-setting-fields">
            ${this.field("Concurrent jobs", "webhookConcurrency")}
            ${this.field("Queue limit", "webhookQueueLimit")}
            ${this.field("Timeout (ms)", "webhookJobTimeoutMs")}
          </div>
        </details>
        <details class="cr-setting-section">
          <summary>HTTPS</summary>
          <div class="cr-setting-fields">
            ${this.field("Certificate path", "sslCertPath")}
            ${this.field("Key path", "sslKeyPath")}
            ${this.field("CA path", "sslCaPath")}
          </div>
        </details>
      `}
    </div>
    <div class="cr-settings-footer">
      <div class="cr-settings-footer__inner">
        <span role="status">${dirty ? "Unsaved changes" : ""}</span>
        ${Button({ variant: "ghost", size: "sm", disabled: this.savingConfig || !dirty,
          onClick: () => this.emit("config-reset"), children: "Discard changes" })}
        ${Button({ variant: "default", size: "sm", disabled: this.savingConfig || !dirty,
          onClick: () => this.emit("config-save"), children: this.savingConfig ? "Saving…" : "Save settings" })}
      </div>
    </div>`;
  }
}
