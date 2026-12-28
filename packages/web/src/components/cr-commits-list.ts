import { LitElement, html, nothing, svg, type PropertyValues } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { guard } from "lit/directives/guard.js";
import { repeat } from "lit/directives/repeat.js";
import { ArrowUpRight, ChevronLeft, ChevronRight, GitFork, Search } from "lucide";
import { buildCommitGraph, buildLargeCommitGraph, firstSegmentAt, type CommitGraph } from "../commit-graph.js";
import type { ProviderId, ReviewCommit } from "../types.js";
import { getVirtualWindow, type Viewport } from "../virtual-window.js";
import "./cr-icon.js";

const ROW_HEIGHT = 48;
const LANE_WIDTH = 15;
const COLOR_COUNT = 5;
const dateFormat = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", year: "numeric" });

@customElement("cr-commits-list")
export class CrCommitsList extends LitElement {
  @property({ attribute: false }) commits: ReviewCommit[] = [];
  @property() provider: ProviderId = "gitlab";

  @state() private graph: CommitGraph | null = null;
  @state() private viewport: Viewport = { top: 0, height: 480 };
  @state() private laneLimit = 6;
  @state() private firstLane = 0;
  @state() private selected = -1;
  @state() private message = "";

  private build: AbortController | null = null;
  private scroller: HTMLElement | null = null;
  private resize: ResizeObserver | null = null;
  private lastQuery = "";

  override createRenderRoot() { return this; }

  override connectedCallback() {
    super.connectedCallback();
    this.resize = new ResizeObserver(() => this.readViewport());
    this.requestUpdate();
  }

  override disconnectedCallback() {
    this.build?.abort();
    this.build = null;
    this.resize?.disconnect();
    this.resize = null;
    this.scroller = null;
    super.disconnectedCallback();
  }

  protected override willUpdate(changed: PropertyValues) {
    if (!changed.has("commits") && (this.graph || this.build || !this.commits.length)) return;
    this.build?.abort();
    this.build = null;
    this.selected = -1;
    this.firstLane = 0;
    this.lastQuery = "";
    this.message = "";
    this.viewport = { ...this.viewport, top: 0 };
    if (this.scroller) this.scroller.scrollTop = 0;
    if (this.commits.length < 2_000) {
      this.graph = buildCommitGraph(this.commits);
      return;
    }
    this.graph = null;
    const build = new AbortController();
    this.build = build;
    void buildLargeCommitGraph(this.commits, build.signal).then((graph) => {
      if (build.signal.aborted) return;
      this.build = null;
      this.graph = graph;
    });
  }

  protected override updated() {
    const scroller = this.querySelector<HTMLElement>(".cr-commit-graph__scroll");
    if (scroller === this.scroller) return;
    if (this.scroller) this.resize?.unobserve(this.scroller);
    this.scroller = scroller;
    if (scroller) this.resize?.observe(scroller);
  }

  private readViewport() {
    if (!this.scroller?.clientHeight || !this.graph) return;
    const next = { top: this.scroller.scrollTop, height: this.scroller.clientHeight };
    const before = getVirtualWindow(this.graph.rows.length, this.viewport, ROW_HEIGHT);
    const after = getVirtualWindow(this.graph.rows.length, next, ROW_HEIGHT);
    if (next.height !== this.viewport.height || before.offset !== after.offset || before.start !== after.start) {
      this.viewport = next;
    }
    const limit = Math.max(3, Math.min(10, Math.floor(this.scroller.clientWidth / 54)));
    if (limit !== this.laneLimit) {
      this.laneLimit = limit;
      this.panLanes(this.firstLane);
    }
  }

  private panLanes(start: number) {
    this.firstLane = Math.max(0, Math.min(start, (this.graph?.lanes.length ?? 0) - this.laneLimit));
  }

  private async select(index: number, jump: boolean, focus: boolean) {
    const row = this.graph?.rows[index];
    if (!row) return;
    this.selected = index;
    this.message = "";
    if (row.lane < this.firstLane || row.lane >= this.firstLane + this.laneLimit) this.panLanes(row.lane);
    // Opening the detail pane changes the viewport; measure after it is in place.
    if (jump || focus) await this.updateComplete;
    const scroller = this.scroller;
    if (!scroller || this.selected !== index || !this.graph) return;
    if (jump) {
      const height = scroller.clientHeight;
      const logicalRange = Math.max(1, this.graph.rows.length * ROW_HEIGHT - height);
      const physicalRange = scroller.scrollHeight - height;
      const top = index * ROW_HEIGHT * physicalRange / logicalRange;
      if (top < scroller.scrollTop || top + ROW_HEIGHT > scroller.scrollTop + height) {
        scroller.scrollTop = Math.max(0, top - height / 3);
        if (index === this.graph.rows.length - 1) scroller.scrollTop = physicalRange;
      }
      this.readViewport();
    }
    if (focus) scroller.focus({ preventScroll: true });
  }

  private navigate(event: KeyboardEvent) {
    if (!this.graph || event.altKey || event.ctrlKey || event.metaKey) return;
    const count = this.graph.rows.length;
    const page = Math.max(1, Math.floor((this.scroller?.clientHeight ?? ROW_HEIGHT) / ROW_HEIGHT));
    const window = getVirtualWindow(count, this.viewport, ROW_HEIGHT);
    const firstVisible = window.start + Math.floor(((this.scroller?.scrollTop ?? 0) - window.offset) / ROW_HEIGHT);
    const start = this.selected === -1 ? firstVisible : this.selected;
    let next: number;
    switch (event.key) {
      case "ArrowDown": next = this.selected === -1 ? start : start + 1; break;
      case "ArrowUp": next = start - 1; break;
      case "PageDown": next = start + page; break;
      case "PageUp": next = start - page; break;
      case "Home": next = 0; break;
      case "End": next = count - 1; break;
      case "Escape": this.selected = -1; return;
      default: return;
    }
    event.preventDefault();
    void this.select(Math.max(0, Math.min(next, count - 1)), true, false);
  }

  private find(event: SubmitEvent) {
    event.preventDefault();
    if (!this.graph) return;
    const value = new FormData(event.currentTarget as HTMLFormElement).get("query");
    const query = typeof value === "string" ? value.trim().toLowerCase() : "";
    if (!query) return;
    const rows = this.graph.rows;
    const direction = (event.submitter as HTMLButtonElement | null)?.value === "previous" ? -1 : 1;
    const start = this.selected >= 0 && this.lastQuery === query ? this.selected : direction === 1 ? -1 : 0;
    this.lastQuery = query;
    for (let step = 1; step <= rows.length; step++) {
      const index = (start + step * direction + rows.length) % rows.length;
      const { commit } = rows[index];
      if (commit.id.toLowerCase().includes(query) || commit.title.toLowerCase().includes(query) ||
          commit.author?.toLowerCase().includes(query) || commit.message?.toLowerCase().includes(query)) {
        void this.select(index, true, false);
        this.message = `Match at commit ${index + 1} of ${rows.length}.`;
        return;
      }
    }
    this.message = "No matching commits.";
  }

  private async copyId(id: string) {
    try {
      await navigator.clipboard.writeText(id);
      this.message = "Commit ID copied.";
    } catch {
      this.message = "Couldn’t copy the commit ID. You can select it in the details.";
    }
  }

  private renderGraph(graph: CommitGraph, start: number, end: number, laneCount: number) {
    const first = this.firstLane;
    const last = first + laneCount;
    const height = (end - start) * ROW_HEIGHT;
    const width = laneCount * LANE_WIDTH + 12;
    const paths = Array.from({ length: COLOR_COUNT }, () => "");
    const x = (lane: number) => 12 + (lane - first) * LANE_WIDTH;
    const y = (row: number) => (row - start) * ROW_HEIGHT + ROW_HEIGHT / 2;
    let stubs = "";

    for (let lane = first; lane < last; lane++) {
      const segments = graph.lanes[lane];
      const color = lane % COLOR_COUNT;
      for (let index = firstSegmentAt(segments, start); index < segments.length; index++) {
        const { from, to, joins } = segments[index];
        if (from >= end) break;
        const top = Math.max(0, y(from) + (joins ? ROW_HEIGHT / 2 : 0));
        paths[color] += `M${x(lane)} ${top}V${Math.min(height, y(to))}`;
      }
    }

    const nodes = [];
    for (let index = start; index < end; index++) {
      const row = graph.rows[index];
      const center = y(index);
      for (const target of row.connections) {
        if (Math.max(row.lane, target) < first || Math.min(row.lane, target) >= last) continue;
        paths[target % COLOR_COUNT] += `M${x(row.lane)} ${center}L${x(target)} ${center + 24}`;
      }
      if (row.lane < first || row.lane >= last) continue;
      const merge = (row.commit.parents?.length ?? 0) > 1;
      if (row.outside) stubs += `M${x(row.lane)} ${center}l6 16`;
      const size = merge ? 9 : 6;
      nodes.push(svg`<rect class="cr-commit-graph__node" data-color=${row.lane % COLOR_COUNT}
        data-merge=${String(merge)} data-selected=${String(index === this.selected)}
        x=${x(row.lane) - size / 2} y=${center - size / 2} width=${size} height=${size}></rect>`);
    }

    return html`<svg aria-hidden="true" class="cr-commit-graph__tracks"
      width=${width} height=${height} viewBox=${`0 0 ${width} ${height}`}>
      ${paths.map((path, color) => svg`<path data-color=${color} d=${path}></path>`)}
      <path class="cr-commit-graph__boundary" d=${stubs}></path>
      ${nodes}
    </svg>`;
  }

  private renderDetails(graph: CommitGraph) {
    const row = graph.rows[this.selected];
    if (!row) return nothing;
    const { commit } = row;
    let body = commit.message?.trim() ?? "";
    if (body.split(/\r?\n/, 1)[0] === commit.title) body = body.slice(commit.title.length).trimStart();
    return html`
      <section class="cr-commit-graph__detail" aria-label="Selected commit">
        <div class="cr-commit-graph__detail-head">
          <strong>${commit.title}</strong>
          ${commit.url ? html`<a href=${commit.url} target="_blank" rel="noreferrer">Open commit <cr-icon .icon=${ArrowUpRight} .size=${13}></cr-icon></a>` : nothing}
          <button type="button" aria-label="Close commit details" @click=${() => {
            this.selected = -1;
            this.scroller?.focus({ preventScroll: true });
          }}>×</button>
        </div>
        ${commit.id ? html`<div class="cr-commit-graph__identity"><code>${commit.id}</code>
          <button type="button" @click=${() => void this.copyId(commit.id)}>Copy ID</button></div>` : nothing}
        <div class="cr-commit-graph__byline"><span>${commit.author || "Unknown author"}</span>
          ${commit.timestamp !== undefined ? html`<span>${dateFormat.format(commit.timestamp)}</span>` : ""}</div>
        ${body ? html`<pre>${body}</pre>` : nothing}
        <div class="cr-commit-graph__parents">
          ${commit.parents === undefined ? "Parent information unavailable" : !commit.parents.length ? "Root commit" : html`
            <span>Parents</span>
            ${commit.parents.map((id) => {
              const index = graph.byId.get(id);
              return index !== undefined && index > this.selected
                ? html`<button type="button" title=${id} @click=${() => void this.select(index, true, true)}>${id.slice(0, 8)}</button>`
                : html`<code title=${id}>${id.slice(0, 8)} <span>outside graph</span></code>`;
            })}
          `}
        </div>
      </section>
    `;
  }

  render() {
    if (!this.commits.length) {
      return html`<div class="cr-empty-state">
        <cr-icon .icon=${GitFork} .size=${24}></cr-icon>
        <div class="cr-empty-state__title">No commit history</div>
        <div class="cr-empty-state__description">${this.provider === "reviewboard"
          ? "Review Board provides diff revisions for this review, rather than Git commit history."
          : "This review doesn’t have any commits to show."}</div>
      </div>`;
    }
    const graph = this.graph;
    if (!graph) return html`<div class="cr-loader-shell" role="status">Building commit graph…</div>`;

    const laneCount = Math.min(graph.lanes.length, this.laneLimit);
    const { start, end, offset, scrollHeight } = getVirtualWindow(graph.rows.length, this.viewport, ROW_HEIGHT);
    const rows = graph.rows.slice(start, end);
    const active = this.selected >= start && this.selected < end ? `cr-commit-${this.selected}` : nothing;
    return html`
      <section class="cr-commit-graph" aria-label="Commit graph"
        style="--cr-commit-lanes:${laneCount * LANE_WIDTH + 12}px;--cr-commit-row:${ROW_HEIGHT}px">
        <header class="cr-commit-graph__toolbar">
          <div class="cr-commit-graph__heading"><cr-icon .icon=${GitFork} .size=${19}></cr-icon>
            <div><h3>Commit graph</h3><p>${graph.rows.length.toLocaleString()} ${graph.rows.length === 1 ? "commit" : "commits"} in this review</p></div>
          </div>
          <form class="cr-commit-graph__search" @submit=${this.find}>
            <cr-icon .icon=${Search} .size=${14}></cr-icon>
            <input type="search" name="query" aria-label="Find commits" placeholder="Message, author, or ID" required
              @input=${() => { this.message = ""; this.lastQuery = ""; }}>
            <button type="submit" value="next" aria-label="Find next commit" title="Find next commit">↓</button>
            <button type="submit" value="previous" aria-label="Find previous commit" title="Find previous commit">↑</button>
          </form>
        </header>
        <div class="cr-commit-graph__columns">
          <div>
            ${graph.lanes.length > laneCount ? html`
              <button type="button" ?disabled=${this.firstLane === 0} aria-label="Previous lanes"
                @click=${() => this.panLanes(this.firstLane - laneCount + 1)}><cr-icon .icon=${ChevronLeft} .size=${13}></cr-icon></button>
              <span title=${`Lanes ${this.firstLane + 1}–${this.firstLane + laneCount} of ${graph.lanes.length}`}>
                ${this.firstLane + 1}–${this.firstLane + laneCount}</span>
              <button type="button" ?disabled=${this.firstLane + laneCount >= graph.lanes.length} aria-label="Next lanes"
                @click=${() => this.panLanes(this.firstLane + laneCount - 1)}><cr-icon .icon=${ChevronRight} .size=${13}></cr-icon></button>
            ` : "Graph"}
          </div>
          <span>Commit</span>
          <span class="cr-commit-graph__date">Authored</span>
        </div>
        <div role="listbox" aria-label="Commits" aria-activedescendant=${active} tabindex="0"
          class="cr-commit-graph__scroll" @scroll=${this.readViewport} @keydown=${this.navigate}
          @click=${(event: MouseEvent) => {
            const item = (event.target as HTMLElement).closest<HTMLElement>("[data-commit-row]");
            if (item) void this.select(Number(item.dataset.commitRow), true, true);
          }}>
          <div class="cr-commit-graph__space" style="height:${scrollHeight}px">
            <div class="cr-commit-graph__window" style="top:${offset}px">
              ${guard([graph, start, end, this.firstLane, laneCount, this.selected],
                () => this.renderGraph(graph, start, end, laneCount))}
              ${guard([graph, start, end, this.selected], () => repeat(rows, (_row, index) => start + index, (row, relative) => {
                const index = start + relative;
                const { commit } = row;
                return html`
                  <div class="cr-commit-graph__row" id=${`cr-commit-${index}`} data-commit-row=${index}
                    role="option" aria-posinset=${index + 1} aria-setsize=${graph.rows.length} aria-selected=${String(index === this.selected)}>
                    <div class="cr-commit-graph__summary">
                      <strong title=${commit.title}>${commit.title}</strong>
                      <span><code>${commit.id.slice(0, 8)}</code>${commit.author || "Unknown author"}
                        ${(commit.parents?.length ?? 0) > 1 ? html`<small>Merge</small>` : nothing}
                        ${row.outside ? html`<small title="Parent outside this review">Boundary</small>` : nothing}</span>
                    </div>
                    ${commit.createdAt ? html`<time class="cr-commit-graph__date" datetime=${commit.createdAt}>
                      ${commit.timestamp !== undefined ? dateFormat.format(commit.timestamp) : commit.createdAt}</time>` : nothing}
                  </div>
                `;
              }))}
            </div>
          </div>
        </div>
        <div class=${this.message ? "cr-commit-graph__message" : "sr-only"} role="status">${this.message}</div>
        ${guard([graph, this.selected], () => this.renderDetails(graph))}
      </section>
    `;
  }
}
