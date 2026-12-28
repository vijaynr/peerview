import type { ReactiveController, ReactiveControllerHost } from "lit";
import type { DashboardSection } from "../types.js";

const ROUTE_MAP: Record<string, DashboardSection> = {
  overview: "overview",
  gitlab: "gitlab",
  github: "github",
  reviewboard: "reviewboard",
  settings: "settings",
};

const DEFAULT_SECTION: DashboardSection = "overview";

function parseHash(): DashboardSection {
  const section = window.location.hash.replace(/^#\/?/, "").split("?", 1)[0];
  return Object.hasOwn(ROUTE_MAP, section) ? ROUTE_MAP[section] : DEFAULT_SECTION;
}

export class RouterController implements ReactiveController {
  private host: ReactiveControllerHost;
  private onChange?: (section: DashboardSection) => void;
  section: DashboardSection = DEFAULT_SECTION;

  constructor(
    host: ReactiveControllerHost,
    onChange?: (section: DashboardSection) => void
  ) {
    this.host = host;
    this.onChange = onChange;
    host.addController(this);
    this.section = parseHash();
  }

  hostConnected() {
    window.addEventListener("hashchange", this.handleHashChange);
    this.section = parseHash();
    this.lastHash = window.location.hash;
  }

  hostDisconnected() {
    window.removeEventListener("hashchange", this.handleHashChange);
  }

  navigate(section: DashboardSection) {
    if (this.section === section) return;
    this.section = section;
    this.host.requestUpdate();
    this.lastHash = `#/${section}`;
    window.location.hash = this.lastHash;
  }

  get query() {
    return new URLSearchParams(window.location.hash.split("?")[1]);
  }

  setQuery(query: URLSearchParams, replace: boolean) {
    const hash = `#/${this.section}${query.size ? `?${query}` : ""}`;
    if (hash === window.location.hash) return;
    this.lastHash = hash;
    if (replace) window.history.replaceState(window.history.state, "", hash);
    else window.location.hash = hash;
  }

  private lastHash = window.location.hash;

  private handleHashChange = () => {
    if (this.lastHash === window.location.hash) return;
    this.lastHash = window.location.hash;
    const next = parseHash();
    this.section = next;
    this.host.requestUpdate();
    this.onChange?.(next);
  };
}
