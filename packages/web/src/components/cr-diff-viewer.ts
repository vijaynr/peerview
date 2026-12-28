import { LitElement, html, nothing, type PropertyValues } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { guard } from "lit/directives/guard.js";
import { keyed } from "lit/directives/keyed.js";
import { repeat } from "lit/directives/repeat.js";
import { FileDiff, Search } from "lucide";
import {
  parseLargeUnifiedDiff,
  parseUnifiedDiff,
  type DiffDocument,
  type DiffRow,
} from "../diff.js";
import type { ReviewCommentLocation, ReviewDiffFile, SelectedInlineTarget } from "../types.js";
import { getVirtualWindow as getDiffWindow, type Viewport as DiffViewport } from "../virtual-window.js";
import "./cr-icon.js";

const FILE_HEIGHT = 36;
const ROW_HEIGHT = 26;
const LARGE_PATCH_SIZE = 192 * 1024;
const CACHED_ROWS = 120_000;
const MAX_CACHED_FILES = 8;
const MIN_VIEWPORT_HEIGHT = 480;

const ROW_MARKERS = { insert: "+", delete: "−", header: "@", context: "", note: "", gap: "" };

type ScrollPosition = { top: number; left: number };

@customElement("cr-diff-viewer")
export class CrDiffViewer extends LitElement {
  @property({ attribute: false }) files: ReviewDiffFile[] = [];
  @property() selectedFileId = "";
  @property() selectedLineKey = "";
  @property({ attribute: false }) commentLocation: ReviewCommentLocation | null = null;
  @property({ attribute: false }) loadingPatchIds: string[] = [];
  @property({ attribute: false }) patchErrors: ReadonlyMap<string, string> = new Map();
  @property({ type: Boolean }) supportsInlineComments = true;

  @state() private query = "";
  @state() private document: DiffDocument | null = null;
  @state() private parsing = false;
  @state() private navigationMessage = "";
  @state() private jumpedRow = -1;
  @state() private fileViewport: DiffViewport = { top: 0, height: MIN_VIEWPORT_HEIGHT };
  @state() private codeViewport: DiffViewport = { top: 0, height: MIN_VIEWPORT_HEIGHT };

  private filesById = new Map<string, ReviewDiffFile>();
  private searchableFiles: { file: ReviewDiffFile; name: string }[] = [];
  private visibleFiles: ReviewDiffFile[] = [];
  private activeFile: ReviewDiffFile | undefined;
  private parsedFiles = new Map<string, { patch: string; document: DiffDocument | null }>();
  private cachedRowCount = 0;
  private parser: AbortController | null = null;
  private resizeObserver: ResizeObserver | null = null;
  private fileScroller: HTMLElement | null = null;
  private codeScroller: HTMLElement | null = null;
  private scrollPositions = new Map<string, ScrollPosition>();
  private pendingCodeScroll: ScrollPosition | null = null;
  private consumedCommentLocation: ReviewCommentLocation | null = null;
  private lastTextSearch = "";

  override createRenderRoot() {
    return this;
  }

  override connectedCallback() {
    super.connectedCallback();
    this.resizeObserver = new ResizeObserver((entries) => {
      for (const entry of entries) {
        if (entry.target === this.fileScroller) this.syncViewport("files", this.fileScroller);
        if (entry.target === this.codeScroller) this.syncViewport("code", this.codeScroller);
      }
    });
    this.requestUpdate();
  }

  override disconnectedCallback() {
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    this.parser?.abort();
    this.parser = null;
    this.fileScroller = null;
    this.codeScroller = null;
    super.disconnectedCallback();
  }

  protected override willUpdate(changed: PropertyValues) {
    if (changed.has("files")) {
      this.filesById = new Map(this.files.map((file) => [file.id, file]));
      this.searchableFiles = this.files.map((file) => ({
        file,
        name: `${file.path}\n${file.oldPath ?? ""}`.toLowerCase(),
      }));
    }

    if (changed.has("files") || changed.has("query")) {
      const query = this.query.trim().toLowerCase();
      this.visibleFiles = query
        ? this.searchableFiles.filter(({ name }) => name.includes(query)).map(({ file }) => file)
        : this.files;
    }

    const nextFile = this.filesById.get(this.selectedFileId) ?? this.files[0];
    const switchedFile = nextFile?.id !== this.activeFile?.id;
    const patchChanged = nextFile?.patch !== this.activeFile?.patch;
    this.activeFile = nextFile;
    if (switchedFile) {
      this.navigationMessage = "";
      this.jumpedRow = -1;
      this.lastTextSearch = "";
      this.pendingCodeScroll = nextFile ? this.scrollPositions.get(nextFile.id) ?? { top: 0, left: 0 } : null;
      this.codeViewport = { ...this.codeViewport, top: this.pendingCodeScroll?.top ?? 0 };
    }
    if (switchedFile || patchChanged || (this.parsing && !this.parser)) this.loadDocument();
  }

  protected override updated() {
    const nextFiles = this.querySelector<HTMLElement>(".cr-diff-viewer__file-list");
    const nextCode = this.querySelector<HTMLElement>(".cr-diff-viewer__code-scroll");
    if (nextFiles !== this.fileScroller) {
      if (this.fileScroller) this.resizeObserver?.unobserve(this.fileScroller);
      this.fileScroller = nextFiles;
      if (nextFiles) this.resizeObserver?.observe(nextFiles);
    }
    if (nextCode !== this.codeScroller) {
      if (this.codeScroller) this.resizeObserver?.unobserve(this.codeScroller);
      this.codeScroller = nextCode;
      if (nextCode) this.resizeObserver?.observe(nextCode);
    }
    if (nextCode && this.pendingCodeScroll) {
      const { top, left } = this.pendingCodeScroll;
      this.pendingCodeScroll = null;
      nextCode.scrollTo(left, top);
      this.syncViewport("code", nextCode);
    }
    const location = this.commentLocation;
    if (nextCode && this.document && location && location !== this.consumedCommentLocation &&
        location.fileId === this.activeFile?.id) {
      this.consumedCommentLocation = location;
      if (location.line !== undefined) {
        const side = location.positionType === "old" ? "oldLine" : "newLine";
        const index = this.document.rows.findIndex((row) => row[side] === location.line);
        if (index >= 0) this.jumpToRow(index);
        else this.navigationMessage = "This comment’s line isn’t in the current diff.";
      }
      nextCode.focus({ preventScroll: true });
    }
  }

  private loadDocument() {
    this.parser?.abort();
    this.parser = null;
    this.parsing = false;
    const id = this.activeFile?.id;
    const patch = this.activeFile?.patch;
    if (id === undefined || !patch) {
      this.document = null;
      return;
    }

    const cached = this.parsedFiles.get(id);
    if (cached?.patch === patch) {
      this.parsedFiles.delete(id);
      this.parsedFiles.set(id, cached);
      this.document = cached.document;
      return;
    }

    if (patch.length < LARGE_PATCH_SIZE) {
      this.document = parseUnifiedDiff(patch);
      this.rememberDocument(id, patch, this.document);
      return;
    }

    this.document = null;
    this.parsing = true;
    const parser = new AbortController();
    this.parser = parser;
    void parseLargeUnifiedDiff(patch, parser.signal).then((document) => {
      if (parser.signal.aborted) return;
      this.parser = null;
      this.document = document;
      this.parsing = false;
      this.rememberDocument(id, patch, document);
    });
  }

  private rememberDocument(id: string, patch: string, document: DiffDocument | null) {
    this.cachedRowCount -= this.parsedFiles.get(id)?.document?.rows.length ?? 0;
    this.parsedFiles.delete(id);
    const rows = document?.rows.length ?? 0;
    if (rows > CACHED_ROWS) return;

    this.parsedFiles.set(id, { patch, document });
    this.cachedRowCount += rows;
    while (this.cachedRowCount > CACHED_ROWS || this.parsedFiles.size > MAX_CACHED_FILES) {
      const oldest = this.parsedFiles.keys().next().value;
      if (oldest === undefined) break;
      this.cachedRowCount -= this.parsedFiles.get(oldest)?.document?.rows.length ?? 0;
      this.parsedFiles.delete(oldest);
    }
  }

  private syncViewport(kind: "files" | "code", scroller: HTMLElement) {
    const top = scroller.scrollTop;
    const height = scroller.clientHeight;
    if (!height) return;
    const files = kind === "files";
    const current = files ? this.fileViewport : this.codeViewport;
    const count = files ? this.visibleFiles.length : this.document?.rows.length ?? 0;
    const rowHeight = files ? FILE_HEIGHT : ROW_HEIGHT;
    const before = getDiffWindow(count, current, rowHeight);
    const after = getDiffWindow(count, { top, height }, rowHeight);
    if (current.height === height && before.start === after.start && before.offset === after.offset) return;
    if (files) this.fileViewport = { top, height };
    else this.codeViewport = { top, height };
  }

  private chooseFile(file: ReviewDiffFile) {
    if (this.activeFile && this.codeScroller) {
      this.scrollPositions.set(this.activeFile.id, {
        top: this.codeScroller.scrollTop,
        left: this.codeScroller.scrollLeft,
      });
    }
    this.dispatchEvent(new CustomEvent("file-selected", { detail: file, bubbles: true, composed: true }));
  }

  private changeQuery(event: Event) {
    this.query = (event.target as HTMLInputElement).value;
    if (this.fileScroller) this.fileScroller.scrollTop = 0;
    this.fileViewport = { ...this.fileViewport, top: 0 };
  }

  private async focusFile(index: number) {
    const scroller = this.fileScroller;
    if (!scroller || index < 0 || index >= this.visibleFiles.length) return;
    const top = index * FILE_HEIGHT;
    if (top < scroller.scrollTop) scroller.scrollTop = top;
    if (top + FILE_HEIGHT > scroller.scrollTop + scroller.clientHeight) {
      scroller.scrollTop = top + FILE_HEIGHT - scroller.clientHeight;
    }
    this.syncViewport("files", scroller);
    await this.updateComplete;
    scroller.querySelector<HTMLButtonElement>(`[data-file-index="${index}"]`)?.focus({ preventScroll: true });
  }

  private navigateFiles(event: KeyboardEvent) {
    const button = (event.target as HTMLElement).closest<HTMLButtonElement>("[data-file-index]");
    const index = Number(button?.dataset.fileIndex ?? -1);
    let next: number;
    switch (event.key) {
      case "ArrowDown": next = index + 1; break;
      case "ArrowUp": next = index - 1; break;
      case "Home": next = 0; break;
      case "End": next = this.visibleFiles.length - 1; break;
      default: return;
    }
    event.preventDefault();
    void this.focusFile(next);
  }

  private jumpToLine(event: SubmitEvent) {
    event.preventDefault();
    if (!this.document || !this.codeScroller) return;
    const form = event.currentTarget as HTMLFormElement;
    const data = new FormData(form);
    const line = Number(data.get("line"));
    const side = data.get("side") === "old" ? "oldLine" : "newLine";
    const index = this.document.rows.findIndex((row) => row[side] === line);
    this.navigationMessage = index < 0 ? "Line isn’t in this diff." : "";
    if (index < 0) return;
    this.jumpToRow(index);
    this.codeScroller.focus({ preventScroll: true });
  }

  private findText(event: SubmitEvent) {
    event.preventDefault();
    if (!this.document) return;
    const form = event.currentTarget as HTMLFormElement;
    const query = String(new FormData(form).get("text") ?? "");
    if (!query) return;

    const rows = this.document.rows;
    const sameSearch = query === this.lastTextSearch;
    const pattern = new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
    const backwards = event.submitter instanceof HTMLButtonElement && event.submitter.value === "previous";
    const start = sameSearch && this.jumpedRow !== -1
      ? this.jumpedRow
      : backwards ? 0 : -1;
    this.lastTextSearch = query;

    for (let step = 1; step <= rows.length; step++) {
      const index = (start + (backwards ? -step : step) + rows.length) % rows.length;
      const row = rows[index];
      if (row.kind !== "context" && row.kind !== "insert" && row.kind !== "delete") continue;
      if (!pattern.test(row.text)) continue;
      this.navigationMessage = `Match on ${row.newLine === undefined ? "old" : "new"} line ${row.newLine ?? row.oldLine}.`;
      this.jumpToRow(index);
      return;
    }
    this.navigationMessage = "No matching text in this patch.";
  }

  private jumpToRow(index: number) {
    if (!this.document || !this.codeScroller) return;
    this.jumpedRow = index;
    const viewport = this.codeScroller;
    const logicalHeight = this.document.rows.length * ROW_HEIGHT;
    const ratio = (viewport.scrollHeight - viewport.clientHeight) / Math.max(1, logicalHeight - viewport.clientHeight);
    viewport.scrollTop = Math.max(0, index * ROW_HEIGHT - viewport.clientHeight / 3) * ratio;
    this.syncViewport("code", viewport);
  }

  private selectLine(event: MouseEvent) {
    const button = (event.target as HTMLElement).closest<HTMLButtonElement>("[data-comment-index]");
    if (!button || !this.activeFile || !this.document) return;
    const row = this.document.rows[Number(button.dataset.commentIndex)];
    if (!row) return;
    const line = row.newLine ?? row.oldLine;
    if (line === undefined) return;
    const positionType = row.newLine === undefined ? "old" : "new";
    const filePath = this.activeFile.path;
    const rect = button.getBoundingClientRect();
    this.dispatchEvent(new CustomEvent<SelectedInlineTarget>("line-selected", {
      detail: {
        filePath, line, positionType, text: row.text, key: `${filePath}:${positionType}:${line}`,
        oldFilePath: this.activeFile.oldPath, oldLine: row.oldLine,
        anchorTop: rect.top + rect.height / 2, anchorLeft: rect.left,
      },
      bubbles: true,
      composed: true,
    }));
  }

  private renderFiles() {
    const files = this.visibleFiles;
    const { start, end, offset, scrollHeight } = getDiffWindow(files.length, this.fileViewport, FILE_HEIGHT);
    return html`
      <nav class="cr-diff-viewer__files" aria-label="Changed files">
        <div class="cr-diff-viewer__file-tools">
          <label class="cr-diff-viewer__search">
            <cr-icon .icon=${Search} .size=${14}></cr-icon>
            <input type="search" placeholder="Find a file…" aria-label="Find changed files"
              .value=${this.query} @input=${this.changeQuery}
              @keydown=${(event: KeyboardEvent) => {
                if (event.key !== "ArrowDown" && event.key !== "Enter") return;
                event.preventDefault();
                if (event.key === "ArrowDown") void this.focusFile(0);
                else if (files[0]) this.chooseFile(files[0]);
              }}>
          </label>
          <span class="cr-diff-viewer__file-count" aria-live="polite">${files.length === this.files.length
            ? `${files.length} changed ${files.length === 1 ? "file" : "files"}`
            : `${files.length} of ${this.files.length} files`}</span>
        </div>
        <div class="cr-diff-viewer__file-list" tabindex="0" aria-label="File list"
          @scroll=${(event: Event) => this.syncViewport("files", event.currentTarget as HTMLElement)}
          @keydown=${this.navigateFiles} @click=${(event: MouseEvent) => {
            const button = (event.target as HTMLElement).closest<HTMLButtonElement>("[data-file-index]");
            const file = button ? this.visibleFiles[Number(button.dataset.fileIndex)] : undefined;
            if (file) this.chooseFile(file);
          }}>
          ${files.length
            ? html`<div role="list" class="cr-diff-viewer__virtual" style="height:${scrollHeight}px">
              <div role="presentation" class="cr-diff-viewer__window" style="top:${offset}px">
                ${guard([files, start, end, this.activeFile?.id], () => repeat(
                  files.slice(start, end), (file) => file.id, (file, relativeIndex) => html`
                  <div role="listitem" aria-setsize=${files.length} aria-posinset=${start + relativeIndex + 1}>
                    <button type="button" class="cr-diff-viewer__file" tabindex="-1" data-file-index=${start + relativeIndex}
                      aria-current=${file.id === this.activeFile?.id ? "true" : "false"} aria-label=${file.path}
                      title=${file.path}>
                      <span class="cr-diff-viewer__file-path">${file.path.slice(file.path.lastIndexOf("/") + 1)}
                        ${file.path.includes("/") ? html`<small>${file.path.slice(0, file.path.lastIndexOf("/"))}</small>` : nothing}
                      </span>
                      ${file.status ? html`<span class="cr-diff-viewer__file-status" title=${file.status}>${file.status[0]?.toUpperCase()}</span>` : nothing}
                    </button>
                  </div>
                  `
                ))}
              </div>
            </div>`
            : html`<div class="cr-diff-viewer__empty">No matching files.</div>`}
        </div>
      </nav>
    `;
  }

  private renderRow(file: ReviewDiffFile, row: DiffRow, index: number) {
    const line = row.newLine ?? row.oldLine;
    const side = row.newLine === undefined ? "old" : "new";
    const active = line !== undefined && this.selectedLineKey === `${file.path}:${side}:${line}`;
    if (row.kind === "gap" || row.kind === "note") {
      return html`<div class="cr-diff-viewer__annotation" data-kind=${row.kind}>${row.text}</div>`;
    }

    return html`
      <div class="cr-diff-viewer__row" data-kind=${row.kind} data-active=${active || this.jumpedRow === index ? "true" : "false"}>
        <span class="cr-diff-viewer__line-number">${row.oldLine ?? ""}</span>
        <span class="cr-diff-viewer__line-number">${row.newLine ?? ""}</span>
        <span class="cr-diff-viewer__marker" aria-hidden="true">${ROW_MARKERS[row.kind]}</span>
        <code class="cr-diff-viewer__content">${row.text}</code>
        ${this.supportsInlineComments && line !== undefined
          ? html`<button class="cr-diff-viewer__comment" type="button" data-comment-index=${index}
              aria-label=${`Comment on ${file.path}, ${side} line ${line}`} title=${`Comment on ${side} line ${line}`}>+</button>`
          : nothing}
      </div>
    `;
  }

  private renderCode(file: ReviewDiffFile) {
    const document = this.document;
    const patchError = this.patchErrors.get(file.id);
    if (this.parsing || this.loadingPatchIds.includes(file.id)) {
      return html`<div class="cr-diff-viewer__empty" role="status">Loading patch…</div>`;
    }
    if (patchError) {
      return html`<div class="cr-diff-viewer__empty" role="alert">
        <span>Couldn’t load this patch. ${patchError}</span>
        <button type="button" class="cr-review-source" @click=${() => this.chooseFile(file)}>Retry</button>
      </div>`;
    }
    if (!document) {
      return html`<div class="cr-diff-viewer__empty">${file.patch
        ? "No supported text hunks in this patch."
        : "No textual patch is available for this file."}</div>`;
    }

    const rows = document.rows;
    const { start, end, offset, scrollHeight } = getDiffWindow(rows.length, this.codeViewport, ROW_HEIGHT);
    return html`
      <div class="cr-diff-viewer__code-scroll" tabindex="0" role="region" aria-label=${`Diff for ${file.path}`}
        @scroll=${(event: Event) => this.syncViewport("code", event.currentTarget as HTMLElement)}
        @click=${this.selectLine}>
        <div class="cr-diff-viewer__code cr-diff-viewer__virtual"
          style="height:${scrollHeight}px;--cr-diff-columns:${document.maxColumns}">
          <div class="cr-diff-viewer__window" style="top:${offset}px">
            ${guard([rows, file, start, end, this.selectedLineKey, this.jumpedRow, this.supportsInlineComments],
              () => repeat(rows.slice(start, end), (_row, index) => start + index,
                (row, index) => this.renderRow(file, row, start + index)))}
          </div>
        </div>
      </div>
    `;
  }

  render() {
    const file = this.activeFile;
    if (!file) {
      return html`<div class="cr-diff-viewer__empty">No diff files are available for this review target.</div>`;
    }

    return html`
      <div class="cr-diff-viewer" style="--cr-diff-file-height:${FILE_HEIGHT}px;--cr-diff-row-height:${ROW_HEIGHT}px">
        ${guard([this.visibleFiles, this.files.length, this.query, file.id, this.fileViewport], () => this.renderFiles())}
        <section class="cr-diff-viewer__detail" aria-label="File changes">
          <div class="cr-diff-viewer__file-heading">
            <cr-icon .icon=${FileDiff} .size=${15}></cr-icon>
            <div class="cr-diff-viewer__file-title">
              <h3 title=${file.path}>${file.path}</h3>
              ${file.oldPath && file.oldPath !== file.path ? html`<span title=${file.oldPath}>from ${file.oldPath}</span>` : nothing}
            </div>
            ${file.additions !== undefined || file.deletions !== undefined || this.document
              ? html`<span class="cr-diff-viewer__stats" aria-label="Changed line counts">
                <span>+${file.additions ?? this.document?.additions ?? 0}</span>
                <span>−${file.deletions ?? this.document?.deletions ?? 0}</span>
              </span>` : nothing}
          </div>
          ${keyed(file.id, html`
            <div class="cr-diff-viewer__jump">
              <form @submit=${this.jumpToLine}>
                <label for="cr-diff-line">Go to line</label>
                <select name="side" aria-label="Line side" ?disabled=${!this.document}>
                  <option value="new">New</option>
                  <option value="old">Old</option>
                </select>
                <input id="cr-diff-line" name="line" type="number" inputmode="numeric" min="1" step="1" required
                  ?disabled=${!this.document} @input=${() => { this.navigationMessage = ""; }}>
                <button type="submit" ?disabled=${!this.document}>Go</button>
              </form>
              <form @submit=${this.findText}>
                <input name="text" type="search" aria-label="Find in patch" placeholder="Find in patch…" required
                  ?disabled=${!this.document} @input=${() => { this.navigationMessage = ""; }}>
                <button type="submit" value="next" aria-label="Find next match" title="Find next match" ?disabled=${!this.document}>↓</button>
                <button type="submit" value="previous" aria-label="Find previous match" title="Find previous match" ?disabled=${!this.document}>↑</button>
              </form>
              ${this.navigationMessage ? html`<span role="status">${this.navigationMessage}</span>` : nothing}
            </div>
            ${guard([file, this.document, this.codeViewport, this.parsing, this.loadingPatchIds, this.patchErrors,
              this.selectedLineKey, this.jumpedRow, this.supportsInlineComments], () => this.renderCode(file))}
          `)}
        </section>
      </div>
    `;
  }
}
