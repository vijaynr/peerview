import { LitElement, html } from "lit";
import { customElement, property } from "lit/decorators.js";
import {
  LayoutDashboard,
  Menu,
  PanelLeftClose,
  PanelLeftOpen,
  Settings2,
  X,
} from "lucide";
import { providerLabels, providerOrder, type DashboardSection, type UITheme } from "../types.js";
import "./cr-icon.js";
import "./cr-provider-icon.js";
import "./cr-theme-toggle.js";

@customElement("cr-sidebar-nav")
export class CrSidebarNav extends LitElement {
  @property() activeSection: DashboardSection = "overview";
  @property() uiTheme: UITheme = "dark";
  @property({ type: Boolean }) collapsed = false;
  @property({ type: Boolean }) mobileOpen = false;

  override createRenderRoot() {
    return this;
  }

  private emitSectionChange(section: DashboardSection) {
    this.dispatchEvent(
      new CustomEvent("section-change", {
        detail: section,
        bubbles: true,
        composed: true,
      })
    );
  }

  private emitSidebarToggle() {
    this.dispatchEvent(new CustomEvent("sidebar-toggle", { bubbles: true, composed: true }));
  }

  private async toggleMobileMenu(open: boolean) {
    this.mobileOpen = open;
    await this.updateComplete;
    this.querySelector<HTMLButtonElement>(open ? ".cr-mobile-menu-close" : ".cr-mobile-menu-button")?.focus();
  }

  private renderNavLink(section: DashboardSection, label: string) {
    const isActive = this.activeSection === section;
    const isProvider = section === "gitlab" || section === "github" || section === "reviewboard";

    return html`
      <a
        href="#/${section}"
        class="cr-sidebar-link flex items-center gap-2.5 rounded-md px-2.5 py-2 text-sm transition-colors
          ${
            isActive
              ? "bg-muted text-foreground"
              : "text-muted-foreground hover:bg-muted hover:text-foreground"
          }"
        @click=${(e: MouseEvent) => {
          if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
          e.preventDefault();
          if (this.mobileOpen) void this.toggleMobileMenu(false);
          this.emitSectionChange(section);
        }}
        aria-current=${isActive ? "page" : "false"}
        aria-label=${label}
        title=${this.collapsed ? label : ""}
      >
        <span class="flex-none w-4 flex items-center justify-center">
          ${
            isProvider
              ? html`<cr-provider-icon .provider=${section} .size=${15}></cr-provider-icon>`
              : html`<cr-icon
                .icon=${section === "overview" ? LayoutDashboard : Settings2}
                .size=${15}
              ></cr-icon>`
          }
        </span>
        <span class="cr-sidebar-label truncate">${label}</span>
      </a>
    `;
  }

  render() {
    const logo = html`
      <div class="flex items-center justify-between w-full gap-2">
        <div class="flex items-center gap-2.5 min-w-0">
          <span class="px-2 cr-sidebar-label cr-wordmark text-sidebar-foreground">PeerView</span>
        </div>
        <button
          type="button"
          class="cr-sidebar-toggle hidden lg:inline-flex"
          @click=${this.emitSidebarToggle}
          aria-label=${this.collapsed ? "Expand navigation" : "Collapse navigation"}
          title=${this.collapsed ? "Expand navigation" : "Collapse navigation"}
        >
          <cr-icon .icon=${this.collapsed ? PanelLeftOpen : PanelLeftClose} .size=${16}></cr-icon>
        </button>
      </div>
    `;

    const content = html`
      <nav class="flex flex-col gap-1 -mx-1" aria-label="Main navigation">
        ${this.renderNavLink("overview", "Overview")}
        ${providerOrder.map((p) => this.renderNavLink(p, providerLabels[p]))}
        <div class="mt-3 border-t border-sidebar-border pt-2">${this.renderNavLink("settings", "Settings")}</div>
      </nav>
    `;

    return html`
      <button
        type="button"
        class="cr-mobile-menu-button inline-flex lg:hidden ${this.mobileOpen ? "invisible" : ""}"
        @click=${() => void this.toggleMobileMenu(true)}
        aria-label="Open navigation"
        aria-controls="cr-app-navigation"
        aria-expanded=${this.mobileOpen ? "true" : "false"}
      >
        <cr-icon .icon=${Menu} .size=${18}></cr-icon>
      </button>
      <div
        class="cr-mobile-menu-backdrop lg:hidden ${this.mobileOpen ? "" : "hidden"}"
        @click=${() => void this.toggleMobileMenu(false)}
      ></div>
      <aside
        class="cr-app-sidebar ${this.collapsed ? "cr-app-sidebar--collapsed" : ""} ${this.mobileOpen ? "cr-app-sidebar--mobile-open" : ""}"
        id="cr-app-navigation"
        aria-label="PeerView navigation"
        @keydown=${(event: KeyboardEvent) => {
          if (event.key === "Escape" && this.mobileOpen) void this.toggleMobileMenu(false);
        }}
      >
        <div class="flex flex-col h-full">
          <div class="p-4">${logo}</div>
          <button
            type="button"
            class="cr-mobile-menu-close inline-flex lg:hidden"
            @click=${() => void this.toggleMobileMenu(false)}
            aria-label="Close navigation"
          >
            <cr-icon .icon=${X} .size=${18}></cr-icon>
          </button>
          <div class="flex-1 overflow-y-auto p-4 space-y-4">${content}</div>
          <div class="cr-sidebar-theme-dock p-4">
            <cr-theme-toggle .theme=${this.uiTheme} .compact=${this.collapsed}></cr-theme-toggle>
          </div>
        </div>
      </aside>
    `;
  }
}
