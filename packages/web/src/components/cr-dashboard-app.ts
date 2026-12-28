import { LitElement, html } from "lit";
import { customElement, state } from "lit/decorators.js";
import {
  answerChatQuestion,
  deleteReviewDiscussionMessage,
  loadChatContext,
  loadConfig,
  loadDashboard,
  loadProviderRepositories,
  loadReviewDiscussions,
  loadReviewAgents,
  loadReviewBoardFilePatch,
  loadReviewCommits,
  loadReviewDetail,
  loadReviewDiffs,
  loadReviewTargets,
  postGeneratedReview,
  postInlineComment,
  postSummaryComment,
  replyToReviewDiscussion,
  runReview,
  runSummary,
  saveConfig,
  testConnection,
  updateReviewDiscussionMessage,
  type TestConnectionResult,
} from "../api.js";
import {
  providerLabels,
  providerOrder,
  reviewStates,
  type CRConfigRecord,
  type DashboardData,
  type DashboardSection,
  type ProviderId,
  type ProviderRepositoryOption,
  type RepositoryContext,
  type ReviewAgentOption,
  type ReviewChatContext,
  type ReviewChatHistoryEntry,
  type ReviewCommit,
  type ReviewDiscussionThread,
  type ReviewDiffFile,
  type ReviewState,
  type ReviewTarget,
  type ReviewWorkflowResult,
  type SelectedInlineTarget,
  type TerminalTheme,
  type UITheme,
} from "../types.js";
import { RouterController } from "../controllers/router-controller.js";
import "./cr-icon.js";
import "./cr-sidebar-nav.js";
import "./cr-overview-page.js";
import "./cr-provider-page.js";
import "./cr-settings-page.js";
import "./cr-toast-notification.js";
import "./cr-theme-toggle.js";

type NoticeTone = "success" | "warning" | "error";
type WorkspaceTab = "overview" | "diff" | "commits" | "comments";
type DiscussionMessageTarget = { threadId: string; messageId: string };
type AnalysisTab = "review" | "summary" | "chat";

type ConfigDraft = {
  openaiApiUrl: string;
  openaiApiKey: string;
  openaiModel: string;
  defaultReviewAgents: string[];
  gitlabUrl: string;
  gitlabKey: string;
  githubUrl: string;
  githubToken: string;
  rbUrl: string;
  rbToken: string;
  gitlabWebhookSecret: string;
  githubWebhookSecret: string;
  rbWebhookSecret: string;
  sslCertPath: string;
  sslKeyPath: string;
  sslCaPath: string;
  webhookConcurrency: string;
  webhookQueueLimit: string;
  webhookJobTimeoutMs: string;
  terminalTheme: TerminalTheme | "";
  gitlabEnabled: boolean;
  githubEnabled: boolean;
  reviewboardEnabled: boolean;
  gitlabWebhookEnabled: boolean;
  githubWebhookEnabled: boolean;
  reviewboardWebhookEnabled: boolean;
};

function isProviderSection(value: DashboardSection): value is ProviderId {
  return providerOrder.includes(value as ProviderId);
}

function createProviderRecord<T>(createValue: () => T): Record<ProviderId, T> {
  return {
    gitlab: createValue(),
    github: createValue(),
    reviewboard: createValue(),
  };
}

function emptyConfigDraft(): ConfigDraft {
  return {
    openaiApiUrl: "",
    openaiApiKey: "",
    openaiModel: "",
    defaultReviewAgents: ["general"],
    gitlabUrl: "",
    gitlabKey: "",
    githubUrl: "",
    githubToken: "",
    rbUrl: "",
    rbToken: "",
    gitlabWebhookSecret: "",
    githubWebhookSecret: "",
    rbWebhookSecret: "",
    sslCertPath: "",
    sslKeyPath: "",
    sslCaPath: "",
    webhookConcurrency: "3",
    webhookQueueLimit: "50",
    webhookJobTimeoutMs: "600000",
    terminalTheme: "",
    gitlabEnabled: true,
    githubEnabled: true,
    reviewboardEnabled: true,
    gitlabWebhookEnabled: true,
    githubWebhookEnabled: true,
    reviewboardWebhookEnabled: true,
  };
}

@customElement("cr-dashboard-app")
export class CrDashboardApp extends LitElement {
  override createRenderRoot() {
    return this;
  }

  private router = new RouterController(this, (section) => {
    void this.handleSectionChange(section);
  });

  private noticeTimer: ReturnType<typeof setTimeout> | null = null;
  private queueRequest = 0;
  private reviewRequest = 0;
  private discussionRequest = 0;
  private discussionsLoaded = false;
  private commitsLoaded = false;
  private pendingPatches = new Set<string>();
  private loadedRepositories = new Set<ProviderId>();
  private repositoryRequests = new Map<ProviderId, Promise<void>>();

  // ── Data State ──────────────────────────────────────

  @state() dashboard: DashboardData | null = null;
  @state() agentOptions: ReviewAgentOption[] = [];
  @state() provider: ProviderId = "gitlab";
  @state() stateFilter: ReviewState = "opened";
  @state() searchTerm = "";
  @state() targets: ReviewTarget[] = [];
  @state() selectedTarget: ReviewTarget | null = null;
  @state() detailTarget: ReviewTarget | null = null;
  @state() diffFiles: ReviewDiffFile[] = [];
  @state() commits: ReviewCommit[] = [];
  @state() selectedFileId = "";
  @state() selectedLine: SelectedInlineTarget | null = null;

  // ── UI State ────────────────────────────────────────

  @state() workspaceTab: WorkspaceTab = "diff";
  @state() analysisTab: AnalysisTab = "review";
  @state() analysisPanelOpen = false;
  @state() selectedAgents: string[] = [];
  @state() inlineCommentsEnabled = true;
  @state() feedbackDraft = "";
  @state() summaryDraft = "";
  @state() inlineDraft = "";
  @state() chatQuestion = "";
  @state() replyingToThreadId = "";
  @state() discussionReplyDraft = "";

  // ── AI Results ──────────────────────────────────────

  @state() reviewResult: ReviewWorkflowResult | null = null;
  @state() summaryResult: ReviewWorkflowResult | null = null;
  @state() chatContext: ReviewChatContext | null = null;
  @state() chatHistory: ReviewChatHistoryEntry[] = [];

  // ── Discussions ─────────────────────────────────────

  @state() discussions: ReviewDiscussionThread[] = [];
  @state() loadingDiscussions = false;
  @state() discussionsError = "";
  @state() commentLocation: { fileId: string; line?: number; positionType?: "old" | "new" } | null =
    null;
  @state() editingDiscussionThreadId = "";
  @state() editingDiscussionMessageId = "";
  @state() editingDiscussionDraft = "";
  @state() savingDiscussionMessage = false;
  @state() deletingDiscussionThreadId = "";
  @state() deletingDiscussionMessageId = "";

  // ── Config ──────────────────────────────────────────

  @state() configDraft: ConfigDraft = emptyConfigDraft();
  @state() configBaseline: ConfigDraft = emptyConfigDraft();

  // ── Notices ─────────────────────────────────────────

  @state() noticeMessage = "";
  @state() noticeTone: NoticeTone = "success";

  // ── Loading / Error ─────────────────────────────────

  @state() loadingDashboard = false;
  @state() loadingTargets = false;
  @state() loadingDetail = false;
  @state() loadingDiffs = false;
  @state() loadingCommits = false;
  @state() loadingPatchIds: string[] = [];
  @state() patchErrors: ReadonlyMap<string, string> = new Map();
  @state() loadingConfig = false;
  @state() savingConfig = false;
  @state() testResults: Partial<
    Record<
      "gitlab" | "github" | "reviewboard" | "openai",
      TestConnectionResult & { testing?: boolean }
    >
  > = {};
  @state() runningReview = false;
  @state() runningSummary = false;
  @state() loadingChat = false;
  @state() postingGeneratedReview = false;
  @state() postingSummary = false;
  @state() postingInline = false;
  @state() postingDiscussionReply = false;
  @state() targetsError = "";
  @state() detailError = "";
  @state() diffsError = "";
  @state() commitsError = "";
  @state() dashboardError = "";
  @state() reviewWarnings: string[] = [];

  // ── Provider Repositories ───────────────────────────

  @state() providerRepositories: Record<ProviderId, ProviderRepositoryOption[]> =
    createProviderRecord(() => []);
  @state() selectedRepositories: Record<ProviderId, ProviderRepositoryOption | null> =
    createProviderRecord(() => null);
  @state() loadingProviderRepositories: Record<ProviderId, boolean> = createProviderRecord(
    () => false
  );
  @state() providerRepositoriesError: Record<ProviderId, string> = createProviderRecord(() => "");

  // ── Theme ───────────────────────────────────────────

  @state() uiTheme: UITheme = "dark";
  @state() sidebarCollapsed = true;

  // ── Lifecycle ───────────────────────────────────────

  connectedCallback() {
    super.connectedCallback();
    this.uiTheme = this.readStoredTheme();
    this.sidebarCollapsed = this.readStoredSidebarState();
    this.syncTheme();
    if (isProviderSection(this.router.section)) {
      const view = this.readReviewView();
      this.stateFilter = view.state;
      this.workspaceTab = view.tab;
      this.searchTerm = view.search;
    }
    void this.loadInitialData();
  }

  protected override firstUpdated() {
    this.dismissBootLoader();
  }

  // ── Data Loading ────────────────────────────────────

  private async loadInitialData(options: { preserveProvider?: boolean } = {}) {
    this.loadingDashboard = true;
    this.loadingConfig = true;
    this.dashboardError = "";

    const dashboardRequest = loadDashboard()
      .then((dashboard) => {
        this.dashboard = dashboard;
        const section = this.router.section;
        if (isProviderSection(section)) {
          this.provider = section;
          void this.openProviderQueue(section, { force: options.preserveProvider });
        } else if (!options.preserveProvider) {
          this.provider =
            providerOrder.find((p) => this.providerIsReady(p, dashboard)) ??
            providerOrder.find((p) => dashboard.providers?.[p]?.configured) ??
            this.provider;
        }
      })
      .catch((error) => {
        this.dashboardError = this.toMessage(error);
      })
      .finally(() => {
        this.loadingDashboard = false;
      });

    if (options.preserveProvider) {
      this.loadedRepositories.clear();
      this.clearQueue();
    }
    try {
      const [, agents, config] = await Promise.allSettled([
        dashboardRequest,
        loadReviewAgents(),
        loadConfig(),
      ]);
      if (agents.status === "fulfilled") {
        this.agentOptions = agents.value;
        this.selectedAgents = agents.value
          .filter((option) => option.selected)
          .map((option) => option.value);
      }
      if (config.status === "rejected") throw config.reason;
      this.applyConfig(config.value);
    } catch (error) {
      this.setNotice(this.toMessage(error), "error");
    } finally {
      this.loadingConfig = false;
    }
  }

  private async ensureProviderRepositoriesLoaded(
    provider: ProviderId,
    options: { force?: boolean } = {}
  ) {
    if (!this.dashboard?.providers?.[provider]?.configured) return;
    const pending = this.repositoryRequests.get(provider);
    if (pending) return pending;
    if (!options.force && this.loadedRepositories.has(provider)) return;

    const request = this.fetchProviderRepositories(provider);
    this.repositoryRequests.set(provider, request);
    try {
      await request;
    } finally {
      this.repositoryRequests.delete(provider);
    }
  }

  private async fetchProviderRepositories(provider: ProviderId) {
    this.loadingProviderRepositories = {
      ...this.loadingProviderRepositories,
      [provider]: true,
    };
    this.providerRepositoriesError = {
      ...this.providerRepositoriesError,
      [provider]: "",
    };

    try {
      const repositories = await loadProviderRepositories(provider);
      this.loadedRepositories.add(provider);
      this.providerRepositories = {
        ...this.providerRepositories,
        [provider]: repositories,
      };

      const selected = this.selectedRepositories[provider];
      const nextSelected = selected
        ? (repositories.find((r) => r.id === selected.id) ?? null)
        : null;

      this.selectedRepositories = {
        ...this.selectedRepositories,
        [provider]: nextSelected,
      };
      if (provider === this.provider && selected && !nextSelected) this.clearQueue();
    } catch (error) {
      this.providerRepositoriesError = {
        ...this.providerRepositoriesError,
        [provider]: this.toMessage(error),
      };
    } finally {
      this.loadingProviderRepositories = {
        ...this.loadingProviderRepositories,
        [provider]: false,
      };
    }
  }

  private clearQueue() {
    this.queueRequest++;
    this.loadingTargets = false;
    this.targetsError = "";
    this.targets = [];
    this.selectedTarget = null;
    this.resetWorkspaceState();
  }

  private async openProviderQueue(provider: ProviderId, options: { force?: boolean } = {}) {
    const request = this.queueRequest;
    await this.ensureProviderRepositoriesLoaded(provider, options);
    if (request !== this.queueRequest || provider !== this.provider) return;
    if (this.selectedRepository) await this.loadTargets();
  }

  private async loadTargets({ refresh = false } = {}) {
    if (!refresh) this.clearQueue();
    const request = ++this.queueRequest;
    this.loadingTargets = true;
    this.targetsError = "";

    const providerError = this.providerAvailabilityError;
    if (providerError) {
      this.targetsError = this.selectedRepositories[this.provider] ? providerError : "";
      this.loadingTargets = false;
      return;
    }

    try {
      const targets = await loadReviewTargets(
        this.provider,
        this.stateFilter,
        this.activeRepositoryContext
      );
      if (request !== this.queueRequest) return;
      this.targets = targets;
      const current = this.selectedTarget;
      const nextTarget = targets.find((target) => target.id === current?.id) ?? targets[0];
      if (nextTarget && nextTarget.id !== current?.id) {
        this.loadTargetDetail(nextTarget);
      } else if (!nextTarget) {
        this.selectedTarget = null;
        this.resetWorkspaceState();
      }
    } catch (error) {
      if (request === this.queueRequest) this.targetsError = this.toMessage(error);
    } finally {
      if (request === this.queueRequest) this.loadingTargets = false;
    }
  }

  private loadTargetDetail(target: ReviewTarget) {
    if (target.id === this.selectedTarget?.id && !this.detailError && !this.diffsError) return;
    this.resetWorkspaceState();
    const request = this.reviewRequest;
    const context = this.activeRepositoryContext;
    const { provider, id } = target;
    this.selectedTarget = target;
    this.detailTarget = target;
    this.loadingDetail = true;
    this.loadingDiffs = true;

    void loadReviewDetail(provider, id, context)
      .then((detail) => {
        if (request === this.reviewRequest) this.detailTarget = { ...target, ...detail };
      })
      .catch((error) => {
        if (request === this.reviewRequest) this.detailError = this.toMessage(error);
      })
      .finally(() => {
        if (request === this.reviewRequest) this.loadingDetail = false;
      });

    void loadReviewDiffs(provider, id, context)
      .then((files) => {
        if (request !== this.reviewRequest) return;
        this.diffFiles = files;
        if (files[0] && this.workspaceTab === "diff") void this.selectFile(files[0]);
      })
      .catch((error) => {
        if (request === this.reviewRequest) this.diffsError = this.toMessage(error);
      })
      .finally(() => {
        if (request === this.reviewRequest) this.loadingDiffs = false;
      });

    if (this.workspaceTab === "commits") void this.ensureCommitsLoaded();
    if (this.workspaceTab === "comments") void this.loadDiscussions();
  }

  private async ensureCommitsLoaded() {
    if (!this.selectedTarget || this.commitsLoaded || this.loadingCommits) return;
    const { provider, id } = this.selectedTarget;
    const request = this.reviewRequest;
    this.loadingCommits = true;
    this.commitsError = "";
    try {
      const commits = await loadReviewCommits(provider, id, this.activeRepositoryContext);
      if (request !== this.reviewRequest) return;
      this.commits = commits;
      this.commitsLoaded = true;
    } catch (error) {
      if (request === this.reviewRequest) this.commitsError = this.toMessage(error);
    } finally {
      if (request === this.reviewRequest) this.loadingCommits = false;
    }
  }

  private async selectFile(file: ReviewDiffFile) {
    if (this.selectedFileId !== file.id) {
      this.selectedLine = null;
      this.inlineDraft = "";
    }
    this.selectedFileId = file.id;
    if (file.patch !== undefined || this.pendingPatches.has(file.id) || !this.selectedTarget ||
        this.provider !== "reviewboard" || file.diffSetId === undefined ||
        file.fileDiffId === undefined) return;

    const request = this.reviewRequest;
    if (this.patchErrors.has(file.id)) {
      const errors = new Map(this.patchErrors);
      errors.delete(file.id);
      this.patchErrors = errors;
    }
    this.pendingPatches.add(file.id);
    this.loadingPatchIds = [...this.pendingPatches];
    try {
      const patch = await loadReviewBoardFilePatch(
        this.selectedTarget.id, file.diffSetId, file.fileDiffId, file.diffRevision
      );
      if (request !== this.reviewRequest) return;
      this.diffFiles = this.diffFiles.map((item) =>
        item.id === file.id ? { ...item, patch } : item
      );
    } catch (error) {
      if (request === this.reviewRequest) {
        this.patchErrors = new Map(this.patchErrors).set(file.id, this.toMessage(error));
      }
    } finally {
      if (request === this.reviewRequest) {
        this.pendingPatches.delete(file.id);
        this.loadingPatchIds = [...this.pendingPatches];
      }
    }
  }

  private async loadDiscussions({ force = false } = {}) {
    const target = this.selectedTarget;
    if (!target || target.provider === "reviewboard") return;
    // A post may complete after another fetch began, so forced loads supersede it.
    if (!force && (this.discussionsLoaded || this.loadingDiscussions)) return;

    this.discussionsLoaded = false;
    this.loadingDiscussions = true;
    this.discussionsError = "";
    const review = this.reviewRequest;
    const request = ++this.discussionRequest;
    const isCurrent = () => review === this.reviewRequest && request === this.discussionRequest;

    try {
      const discussions = await loadReviewDiscussions(
        target.provider,
        target.id,
        this.activeRepositoryContext
      );
      if (isCurrent()) {
        this.discussions = discussions;
        this.discussionsLoaded = true;
      }
    } catch (error) {
      if (isCurrent()) this.discussionsError = this.toMessage(error);
    } finally {
      if (isCurrent()) this.loadingDiscussions = false;
    }
  }

  // ── Section Navigation ──────────────────────────────

  private async handleSectionChange(section: DashboardSection) {
    this.analysisPanelOpen = false;
    this.router.navigate(section);
    if (!isProviderSection(section)) return;

    const view = this.readReviewView();
    this.searchTerm = view.search;
    if (section !== this.provider || view.state !== this.stateFilter) {
      this.provider = section;
      this.stateFilter = view.state;
      this.workspaceTab = view.tab;
      this.clearQueue();
    } else if (this.workspaceTab !== view.tab) {
      await this.handleWorkspaceTabChange(view.tab, false);
    }

    if (!this.targets.length && !this.loadingTargets) await this.openProviderQueue(section);
  }

  private readReviewView(): { tab: WorkspaceTab; state: ReviewState; search: string } {
    const query = this.router.query;
    const tab = query.get("tab");
    const state = query.get("state");
    return {
      tab: tab === "overview" ||
        (this.router.section !== "reviewboard" && (tab === "commits" || tab === "comments")) ? tab : "diff",
      state: reviewStates.find((value) => value === state) ?? "opened",
      search: query.get("q") ?? "",
    };
  }

  private writeReviewView(replace = false) {
    const query = new URLSearchParams();
    if (this.workspaceTab !== "diff") query.set("tab", this.workspaceTab);
    if (this.stateFilter !== "opened") query.set("state", this.stateFilter);
    if (this.searchTerm) query.set("q", this.searchTerm);
    this.router.setQuery(query, replace);
  }

  private async handleStateChange(nextState: ReviewState) {
    if (nextState === this.stateFilter) {
      return;
    }
    this.stateFilter = nextState;
    this.writeReviewView();
    await this.loadTargets();
  }

  private async handleWorkspaceTabChange(tab: WorkspaceTab, updateUrl = true) {
    if (this.workspaceTab === tab && tab !== "commits") return;
    this.workspaceTab = tab;
    if (updateUrl) this.writeReviewView();

    if (tab !== "diff") {
      this.selectedLine = null;
    }

    if (tab === "comments") {
      await this.loadDiscussions();
    } else if (tab === "commits") {
      await this.ensureCommitsLoaded();
    } else if (tab === "diff" && !this.selectedFileId && this.diffFiles[0]) {
      await this.selectFile(this.diffFiles[0]);
    }
  }

  private async handleOpenCommentLocation(detail: {
    filePath: string;
    line?: number;
    positionType?: "old" | "new";
  }) {
    const file =
      this.diffFiles.find((item) => item.path === detail.filePath) ??
      this.diffFiles.find((item) => item.oldPath === detail.filePath);
    if (!file) {
      this.setNotice(
        this.loadingDiffs
          ? "The diff is still loading. Try opening the comment again when it’s ready."
          : `Could not find ${detail.filePath} in this review’s diff.`,
        "error"
      );
      return;
    }

    const request = this.reviewRequest;
    await Promise.all([this.selectFile(file), this.handleWorkspaceTabChange("diff")]);
    if (
      request !== this.reviewRequest ||
      this.selectedFileId !== file.id ||
      this.workspaceTab !== "diff"
    ) {
      return;
    }
    this.commentLocation = { fileId: file.id, line: detail.line, positionType: detail.positionType };
  }

  // ── AI Workflow Handlers ────────────────────────────

  private async handleRunReview() {
    if (this.runningReview || !this.selectedTarget || !this.canRunRepositoryWorkflows) {
      return;
    }

    this.runningReview = true;
    const request = this.reviewRequest;
    this.analysisTab = "review";
    this.reviewWarnings = [];
    try {
      const response = await runReview({
        provider: this.selectedTarget.provider,
        targetId: this.selectedTarget.id,
        repoPath: this.activeRepositoryContext?.repoPath || undefined,
        url: this.activeRepositoryContext?.remoteUrl || undefined,
        agentNames: this.selectedAgents,
        inlineComments: this.inlineCommentsEnabled,
        userFeedback: this.feedbackDraft.trim() || undefined,
      });
      if (request !== this.reviewRequest) return;
      this.reviewResult = response.result;
      this.reviewWarnings = response.warnings;
      this.feedbackDraft = "";
      this.setNotice("AI review is ready. Inspect it before posting anything.", "success");
    } catch (error) {
      if (request === this.reviewRequest) this.setNotice(this.toMessage(error), "error");
    } finally {
      if (request === this.reviewRequest) this.runningReview = false;
    }
  }

  private async handleRunSummary() {
    if (this.runningSummary || !this.selectedTarget || !this.canRunRepositoryWorkflows) {
      return;
    }

    this.runningSummary = true;
    const request = this.reviewRequest;
    this.analysisTab = "summary";
    try {
      const response = await runSummary({
        provider: this.selectedTarget.provider,
        targetId: this.selectedTarget.id,
        repoPath: this.activeRepositoryContext?.repoPath || undefined,
        url: this.activeRepositoryContext?.remoteUrl || undefined,
      });
      if (request !== this.reviewRequest) return;
      this.summaryResult = response.result;
      this.setNotice("Summary generated for the active review target.", "success");
    } catch (error) {
      if (request === this.reviewRequest) this.setNotice(this.toMessage(error), "error");
    } finally {
      if (request === this.reviewRequest) this.runningSummary = false;
    }
  }

  private async ensureChatContext() {
    if (this.loadingChat || !this.selectedTarget || this.chatContext || !this.canRunRepositoryWorkflows) {
      return;
    }

    this.loadingChat = true;
    const request = this.reviewRequest;
    try {
      const context = await loadChatContext({
        provider: this.selectedTarget.provider,
        targetId: this.selectedTarget.id,
        repoPath: this.activeRepositoryContext?.repoPath || undefined,
        url: this.activeRepositoryContext?.remoteUrl || undefined,
      });
      if (request === this.reviewRequest) this.chatContext = context;
    } catch (error) {
      if (request === this.reviewRequest) this.setNotice(this.toMessage(error), "error");
    } finally {
      if (request === this.reviewRequest) this.loadingChat = false;
    }
  }

  private async handleAskQuestion() {
    if (this.loadingChat || !this.chatContext || !this.chatQuestion.trim() || !this.canRunRepositoryWorkflows) {
      return;
    }

    this.loadingChat = true;
    const request = this.reviewRequest;
    try {
      const response = await answerChatQuestion({
        context: this.chatContext,
        question: this.chatQuestion.trim(),
        history: this.chatHistory,
      });
      if (request !== this.reviewRequest) return;
      this.chatHistory = response.history;
      this.chatQuestion = "";
    } catch (error) {
      if (request === this.reviewRequest) this.setNotice(this.toMessage(error), "error");
    } finally {
      if (request === this.reviewRequest) this.loadingChat = false;
    }
  }

  // ── Post Handlers ───────────────────────────────────

  private async handlePostGeneratedReview() {
    if (this.postingGeneratedReview || !this.selectedTarget || !this.reviewResult) {
      return;
    }

    this.postingGeneratedReview = true;
    const request = this.reviewRequest;
    try {
      const response = await postGeneratedReview({
        provider: this.selectedTarget.provider,
        result: this.reviewResult,
      });
      if (request !== this.reviewRequest) return;
      await this.loadDiscussions({ force: true });
      if (request === this.reviewRequest) {
        this.setNotice(
          `Posted generated review${response.posted.inlineNoteIds.length > 0 ? ` with ${response.posted.inlineNoteIds.length} inline comments` : ""}.`,
          "success"
        );
      }
    } catch (error) {
      if (request === this.reviewRequest) this.setNotice(this.toMessage(error), "error");
    } finally {
      if (request === this.reviewRequest) this.postingGeneratedReview = false;
    }
  }

  private async handlePostSummaryComment() {
    const draft = this.summaryDraft;
    if (this.postingSummary || !this.selectedTarget || !draft.trim()) {
      return;
    }

    this.postingSummary = true;
    const request = this.reviewRequest;
    try {
      await postSummaryComment({
        provider: this.selectedTarget.provider,
        targetId: this.selectedTarget.id,
        body: draft.trim(),
        repositoryContext: this.activeRepositoryContext,
      });
      if (request !== this.reviewRequest) return;
      if (this.summaryDraft === draft) this.summaryDraft = "";
      await this.loadDiscussions({ force: true });
      if (request === this.reviewRequest) {
        this.setNotice("Summary comment posted to the provider.", "success");
      }
    } catch (error) {
      if (request === this.reviewRequest) this.setNotice(this.toMessage(error), "error");
    } finally {
      if (request === this.reviewRequest) this.postingSummary = false;
    }
  }

  private async handlePostInlineComment() {
    const line = this.selectedLine;
    const draft = this.inlineDraft;
    if (this.postingInline || !this.selectedTarget || !line || !draft.trim()) {
      return;
    }

    this.postingInline = true;
    const request = this.reviewRequest;
    try {
      await postInlineComment({
        provider: this.selectedTarget.provider,
        targetId: this.selectedTarget.id,
        filePath: line.filePath,
        line: line.line,
        positionType: line.positionType,
        source: { oldFilePath: line.oldFilePath, oldLine: line.oldLine },
        body: draft.trim(),
        repositoryContext: this.activeRepositoryContext,
      });
      if (request !== this.reviewRequest) return;
      if ((this.selectedLine === line || this.selectedLine === null) && this.inlineDraft === draft) {
        this.inlineDraft = "";
        this.selectedLine = null;
      }
      await this.loadDiscussions({ force: true });
      if (request === this.reviewRequest) this.setNotice("Inline comment posted.", "success");
    } catch (error) {
      if (request === this.reviewRequest) this.setNotice(this.toMessage(error), "error");
    } finally {
      if (request === this.reviewRequest) this.postingInline = false;
    }
  }

  private startReplyToThread(thread: ReviewDiscussionThread) {
    if (
      !thread.replyable ||
      this.savingDiscussionMessage ||
      this.replyingToThreadId === thread.id ||
      !this.discussions.some((item) => item.id === thread.id)
    ) {
      return;
    }
    this.clearDiscussionMessageEdit();
    this.replyingToThreadId = thread.id;
    this.discussionReplyDraft = "";
  }

  private cancelReplyToThread() {
    this.replyingToThreadId = "";
    this.discussionReplyDraft = "";
  }

  private startEditingDiscussionMessage(detail: {
    thread: ReviewDiscussionThread;
    message: ReviewDiscussionThread["messages"][number];
  }) {
    const target = { threadId: detail.thread.id, messageId: detail.message.id };
    const message = this.findDiscussionMessage(target);
    if (
      this.savingDiscussionMessage ||
      this.isEditingDiscussionMessage(target) ||
      !message
    ) {
      return;
    }
    this.cancelReplyToThread();
    this.editingDiscussionThreadId = target.threadId;
    this.editingDiscussionMessageId = target.messageId;
    this.editingDiscussionDraft = message.body;
  }

  private isEditingDiscussionMessage({ threadId, messageId }: DiscussionMessageTarget) {
    return this.editingDiscussionThreadId === threadId && this.editingDiscussionMessageId === messageId;
  }

  private clearDiscussionMessageEdit() {
    this.editingDiscussionThreadId = "";
    this.editingDiscussionMessageId = "";
    this.editingDiscussionDraft = "";
  }

  private cancelEditingDiscussionMessage(detail: DiscussionMessageTarget) {
    if (!this.savingDiscussionMessage && this.isEditingDiscussionMessage(detail)) {
      this.clearDiscussionMessageEdit();
    }
  }

  private updateDiscussionEditDraft(detail: DiscussionMessageTarget & { body: string }) {
    if (this.isEditingDiscussionMessage(detail)) this.editingDiscussionDraft = detail.body;
  }

  private findDiscussionMessage({ threadId, messageId }: DiscussionMessageTarget) {
    return this.discussions
      .find((thread) => thread.id === threadId)
      ?.messages.find((message) => message.id === messageId);
  }

  private async handlePostDiscussionReply(detail: {
    threadId: string;
    replyTargetId?: string;
    body: string;
  }) {
    const body = detail.body.trim();
    const draft = this.discussionReplyDraft;
    if (
      this.postingDiscussionReply ||
      !this.selectedTarget ||
      this.replyingToThreadId !== detail.threadId ||
      !body
    ) {
      return;
    }

    this.postingDiscussionReply = true;
    const request = this.reviewRequest;
    try {
      await replyToReviewDiscussion({
        provider: this.selectedTarget.provider,
        targetId: this.selectedTarget.id,
        threadId: detail.threadId,
        replyTargetId: detail.replyTargetId,
        body,
        repositoryContext: this.activeRepositoryContext,
      });
      if (request !== this.reviewRequest) return;
      if (
        this.replyingToThreadId === detail.threadId &&
        this.discussionReplyDraft === draft &&
        draft.trim() === body
      ) {
        this.cancelReplyToThread();
      }
      await this.loadDiscussions({ force: true });
      if (request === this.reviewRequest) this.setNotice("Reply posted to the discussion.", "success");
    } catch (error) {
      if (request === this.reviewRequest) this.setNotice(this.toMessage(error), "error");
    } finally {
      if (request === this.reviewRequest) this.postingDiscussionReply = false;
    }
  }

  private async handleSaveDiscussionMessageEdit(detail: DiscussionMessageTarget & { body: string }) {
    const body = detail.body.trim();
    const draft = this.editingDiscussionDraft;
    if (
      this.savingDiscussionMessage ||
      !this.selectedTarget ||
      !this.isEditingDiscussionMessage(detail) ||
      !body
    ) {
      return;
    }

    this.savingDiscussionMessage = true;
    const request = this.reviewRequest;
    try {
      await updateReviewDiscussionMessage({
        provider: this.selectedTarget.provider,
        targetId: this.selectedTarget.id,
        threadId: detail.threadId,
        messageId: detail.messageId,
        body,
        repositoryContext: this.activeRepositoryContext,
      });
      if (request !== this.reviewRequest) return;
      if (
        this.isEditingDiscussionMessage(detail) &&
        this.editingDiscussionDraft === draft &&
        draft.trim() === body
      ) {
        this.clearDiscussionMessageEdit();
      }
      await this.loadDiscussions({ force: true });
      if (request === this.reviewRequest) this.setNotice("Comment updated.", "success");
    } catch (error) {
      if (request === this.reviewRequest) this.setNotice(this.toMessage(error), "error");
    } finally {
      if (request === this.reviewRequest) this.savingDiscussionMessage = false;
    }
  }

  private async handleDeleteDiscussionMessage(detail: DiscussionMessageTarget) {
    if (
      this.deletingDiscussionThreadId ||
      !this.selectedTarget ||
      !this.findDiscussionMessage(detail)
    ) {
      return;
    }

    const confirmed = window.confirm("Delete this comment permanently? This cannot be undone.");
    if (!confirmed) {
      return;
    }

    this.deletingDiscussionThreadId = detail.threadId;
    this.deletingDiscussionMessageId = detail.messageId;
    const request = this.reviewRequest;
    try {
      await deleteReviewDiscussionMessage({
        provider: this.selectedTarget.provider,
        targetId: this.selectedTarget.id,
        threadId: detail.threadId,
        messageId: detail.messageId,
        repositoryContext: this.activeRepositoryContext,
      });
      if (request !== this.reviewRequest) return;
      if (this.isEditingDiscussionMessage(detail)) {
        this.clearDiscussionMessageEdit();
      }
      await this.loadDiscussions({ force: true });
      if (request === this.reviewRequest) this.setNotice("Comment deleted.", "success");
    } catch (error) {
      if (request === this.reviewRequest) this.setNotice(this.toMessage(error), "error");
    } finally {
      if (
        request === this.reviewRequest &&
        this.deletingDiscussionThreadId === detail.threadId &&
        this.deletingDiscussionMessageId === detail.messageId
      ) {
        this.deletingDiscussionThreadId = "";
        this.deletingDiscussionMessageId = "";
      }
    }
  }

  // ── Repository Handlers ─────────────────────────────

  private async handleProviderRepositorySelected(event: CustomEvent<ProviderRepositoryOption>) {
    const repository = event.detail;
    this.selectedRepositories = {
      ...this.selectedRepositories,
      [repository.provider]: repository,
    };
    await this.loadTargets();
  }

  private clearSelectedRepository(provider: ProviderId = this.provider) {
    this.selectedRepositories = {
      ...this.selectedRepositories,
      [provider]: null,
    };
    this.clearQueue();
  }

  // ── Config Handlers ─────────────────────────────────

  private handleConfigField<K extends keyof ConfigDraft>(key: K, value: ConfigDraft[K]) {
    this.configDraft = {
      ...this.configDraft,
      [key]: value,
    };
  }

  private handleAgentDefaultToggle(value: string, checked: boolean) {
    const next = new Set(this.configDraft.defaultReviewAgents);
    if (checked) {
      next.add(value);
    } else if (next.size > 1) {
      next.delete(value);
    }
    this.handleConfigField("defaultReviewAgents", Array.from(next));
  }

  private async handleTestConnection(provider: "gitlab" | "github" | "reviewboard" | "openai") {
    this.testResults = {
      ...this.testResults,
      [provider]: { testing: true, ok: false, message: "Testing…" },
    };
    try {
      const overrides: { url?: string; token?: string } = {};
      if (provider === "gitlab") {
        overrides.url = this.configDraft.gitlabUrl.trim() || undefined;
        overrides.token = this.configDraft.gitlabKey.trim() || undefined;
      } else if (provider === "github") {
        overrides.url = this.configDraft.githubUrl.trim() || undefined;
        overrides.token = this.configDraft.githubToken.trim() || undefined;
      } else if (provider === "reviewboard") {
        overrides.url = this.configDraft.rbUrl.trim() || undefined;
        overrides.token = this.configDraft.rbToken.trim() || undefined;
      } else if (provider === "openai") {
        overrides.url = this.configDraft.openaiApiUrl.trim() || undefined;
        overrides.token = this.configDraft.openaiApiKey.trim() || undefined;
      }
      const result = await testConnection(provider, overrides);
      this.testResults = { ...this.testResults, [provider]: result };
    } catch (error) {
      this.testResults = {
        ...this.testResults,
        [provider]: {
          ok: false,
          message: error instanceof Error ? error.message : String(error),
        },
      };
    }
  }

  private handleConfigReset() {
    this.configDraft = this.cloneDraft(this.configBaseline);
  }

  private async handleConfigSave() {
    this.savingConfig = true;
    try {
      const payload: CRConfigRecord = {
        openaiApiUrl: this.configDraft.openaiApiUrl.trim(),
        openaiApiKey: this.configDraft.openaiApiKey.trim(),
        openaiModel: this.configDraft.openaiModel.trim(),
        defaultReviewAgents:
          this.configDraft.defaultReviewAgents.length > 0
            ? this.configDraft.defaultReviewAgents
            : ["general"],
        gitlabUrl: this.configDraft.gitlabUrl.trim(),
        gitlabKey: this.configDraft.gitlabKey.trim(),
        githubUrl: this.optionalString(this.configDraft.githubUrl),
        githubToken: this.optionalString(this.configDraft.githubToken),
        rbUrl: this.optionalString(this.configDraft.rbUrl),
        rbToken: this.optionalString(this.configDraft.rbToken),
        gitlabWebhookSecret: this.optionalString(this.configDraft.gitlabWebhookSecret),
        githubWebhookSecret: this.optionalString(this.configDraft.githubWebhookSecret),
        rbWebhookSecret: this.optionalString(this.configDraft.rbWebhookSecret),
        sslCertPath: this.optionalString(this.configDraft.sslCertPath),
        sslKeyPath: this.optionalString(this.configDraft.sslKeyPath),
        sslCaPath: this.optionalString(this.configDraft.sslCaPath),
        webhookConcurrency: this.parseIntegerDraft(
          this.configDraft.webhookConcurrency,
          "Webhook concurrency"
        ),
        webhookQueueLimit: this.parseIntegerDraft(
          this.configDraft.webhookQueueLimit,
          "Webhook queue limit"
        ),
        webhookJobTimeoutMs: this.parseIntegerDraft(
          this.configDraft.webhookJobTimeoutMs,
          "Webhook job timeout"
        ),
        terminalTheme: this.configDraft.terminalTheme || undefined,
        gitlabEnabled: this.configDraft.gitlabEnabled,
        githubEnabled: this.configDraft.githubEnabled,
        reviewboardEnabled: this.configDraft.reviewboardEnabled,
        gitlabWebhookEnabled: this.configDraft.gitlabWebhookEnabled,
        githubWebhookEnabled: this.configDraft.githubWebhookEnabled,
        reviewboardWebhookEnabled: this.configDraft.reviewboardWebhookEnabled,
      };

      const saved = await saveConfig(payload);
      this.applyConfig(saved, this.dashboard, this.agentOptions);
      await this.loadInitialData({ preserveProvider: true });
      this.setNotice(
        "Settings saved.",
        "success"
      );
    } catch (error) {
      this.setNotice(this.toMessage(error), "error");
    } finally {
      this.savingConfig = false;
    }
  }

  // ── Agent Toggle ────────────────────────────────────

  private toggleAgent(value: string, checked: boolean) {
    const next = new Set(this.selectedAgents);
    if (checked) {
      next.add(value);
    } else if (next.size > 1) {
      next.delete(value);
    }
    this.selectedAgents = Array.from(next);
  }

  // ── Helpers ─────────────────────────────────────────

  private resetWorkspaceState() {
    this.reviewRequest++;
    this.analysisPanelOpen = false;
    this.pendingPatches.clear();
    this.loadingPatchIds = [];
    this.patchErrors = new Map();
    this.loadingDetail = false;
    this.loadingDiffs = false;
    this.loadingCommits = false;
    this.commitsLoaded = false;
    this.runningReview = false;
    this.runningSummary = false;
    this.loadingChat = false;
    this.postingGeneratedReview = false;
    this.postingSummary = false;
    this.postingInline = false;
    this.postingDiscussionReply = false;
    this.detailError = "";
    this.diffsError = "";
    this.commitsError = "";
    this.detailTarget = null;
    this.diffFiles = [];
    this.commits = [];
    this.selectedFileId = "";
    this.selectedLine = null;
    this.summaryDraft = "";
    this.inlineDraft = "";
    this.reviewResult = null;
    this.summaryResult = null;
    this.chatContext = null;
    this.chatHistory = [];
    this.chatQuestion = "";
    this.discussions = [];
    this.discussionsLoaded = false;
    this.loadingDiscussions = false;
    this.discussionsError = "";
    this.commentLocation = null;
    this.replyingToThreadId = "";
    this.discussionReplyDraft = "";
    this.clearDiscussionMessageEdit();
    this.savingDiscussionMessage = false;
    this.deletingDiscussionThreadId = "";
    this.deletingDiscussionMessageId = "";
    this.feedbackDraft = "";
    this.reviewWarnings = [];
  }

  private setNotice(message: string, tone: NoticeTone) {
    if (this.noticeTimer) {
      clearTimeout(this.noticeTimer);
      this.noticeTimer = null;
    }
    this.noticeMessage = message;
    this.noticeTone = tone;
    this.noticeTimer = setTimeout(() => {
      this.noticeMessage = "";
      this.noticeTimer = null;
    }, 5000);
  }

  private clearNotice() {
    if (this.noticeTimer) {
      clearTimeout(this.noticeTimer);
      this.noticeTimer = null;
    }
    this.noticeMessage = "";
  }

  private toMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
  }

  /** Signal the inline boot loader to begin its exit animation. */
  private dismissBootLoader() {
    const dismiss = (window as unknown as Record<string, unknown>).__crBootDismiss;
    if (typeof dismiss === "function") dismiss();
  }

  private optionalString(value: string): string | undefined {
    const trimmed = value.trim();
    return trimmed ? trimmed : undefined;
  }

  private parseIntegerDraft(value: string, label: string): number {
    const parsed = Number.parseInt(value, 10);
    if (!Number.isFinite(parsed) || parsed <= 0) {
      throw new Error(`${label} must be a positive integer.`);
    }
    return parsed;
  }

  private cloneDraft(draft: ConfigDraft): ConfigDraft {
    return {
      ...draft,
      defaultReviewAgents: [...draft.defaultReviewAgents],
    };
  }

  private applyConfig(
    config: CRConfigRecord,
    dashboard: DashboardData | null = this.dashboard,
    agentOptions: ReviewAgentOption[] = this.agentOptions
  ) {
    const normalized = this.normalizeConfigDraft(config, dashboard, agentOptions);
    this.configDraft = normalized;
    this.configBaseline = this.cloneDraft(normalized);
  }

  private normalizeConfigDraft(
    config: CRConfigRecord,
    dashboard: DashboardData | null,
    agentOptions: ReviewAgentOption[]
  ): ConfigDraft {
    const defaultAgents =
      config.defaultReviewAgents && config.defaultReviewAgents.length > 0
        ? config.defaultReviewAgents
        : dashboard?.config?.defaultReviewAgents?.length
          ? dashboard.config.defaultReviewAgents
          : agentOptions.filter((option) => option.selected).map((option) => option.value);

    return {
      openaiApiUrl: config.openaiApiUrl ?? dashboard?.config?.openai?.apiUrl ?? "",
      openaiApiKey: config.openaiApiKey ?? "",
      openaiModel: config.openaiModel ?? dashboard?.config?.openai?.model ?? "",
      defaultReviewAgents: defaultAgents.length > 0 ? defaultAgents : ["general"],
      gitlabUrl: config.gitlabUrl ?? dashboard?.config?.gitlab?.url ?? "",
      gitlabKey: config.gitlabKey ?? "",
      githubUrl: config.githubUrl ?? dashboard?.config?.github?.url ?? "",
      githubToken: config.githubToken ?? "",
      rbUrl: config.rbUrl ?? dashboard?.config?.reviewboard?.url ?? "",
      rbToken: config.rbToken ?? "",
      gitlabWebhookSecret: config.gitlabWebhookSecret ?? "",
      githubWebhookSecret: config.githubWebhookSecret ?? "",
      rbWebhookSecret: config.rbWebhookSecret ?? "",
      sslCertPath: config.sslCertPath ?? "",
      sslKeyPath: config.sslKeyPath ?? "",
      sslCaPath: config.sslCaPath ?? "",
      webhookConcurrency: String(
        config.webhookConcurrency ?? dashboard?.config?.webhook?.concurrency ?? 3
      ),
      webhookQueueLimit: String(
        config.webhookQueueLimit ?? dashboard?.config?.webhook?.queueLimit ?? 50
      ),
      webhookJobTimeoutMs: String(
        config.webhookJobTimeoutMs ?? dashboard?.config?.webhook?.jobTimeoutMs ?? 600000
      ),
      terminalTheme: config.terminalTheme ?? "",
      gitlabEnabled: config.gitlabEnabled !== false,
      githubEnabled: config.githubEnabled !== false,
      reviewboardEnabled: config.reviewboardEnabled !== false,
      gitlabWebhookEnabled:
        config.gitlabWebhookEnabled ??
        dashboard?.config?.webhook?.providers?.gitlab?.enabled ??
        true,
      githubWebhookEnabled:
        config.githubWebhookEnabled ??
        dashboard?.config?.webhook?.providers?.github?.enabled ??
        true,
      reviewboardWebhookEnabled:
        config.reviewboardWebhookEnabled ??
        dashboard?.config?.webhook?.providers?.reviewboard?.enabled ??
        true,
    };
  }

  // ── Computed Getters ────────────────────────────────

  private get configured() {
    return this.dashboard?.providers?.[this.provider]?.configured ?? false;
  }

  private get providerAvailabilityError() {
    return this.providerAvailabilityErrorFor(this.provider, this.dashboard);
  }

  private get activeRepositoryContext(): RepositoryContext | undefined {
    const repository = this.selectedRepository;
    if (!repository) {
      return undefined;
    }

    return {
      mode: "remote",
      remoteUrl: repository.remoteUrl,
      repositoryId: repository.repositoryId,
    };
  }

  private get canRunRepositoryWorkflows() {
    if (!this.selectedRepository) {
      return false;
    }

    if (this.provider === "reviewboard") {
      return Boolean(this.selectedRepository.repositoryId);
    }

    return Boolean(this.selectedRepository.remoteUrl);
  }

  private get selectedRepository() {
    return this.selectedRepositories[this.provider];
  }

  private get providerRepositoryOptions() {
    return this.providerRepositories[this.provider];
  }

  private get providerRepositoryLoading() {
    return this.loadingProviderRepositories[this.provider];
  }

  private get providerRepositoryError() {
    return this.providerRepositoriesError[this.provider];
  }

  private providerAvailabilityErrorFor(
    provider: ProviderId,
    dashboard: DashboardData | null = this.dashboard
  ) {
    const providerData = dashboard?.providers?.[provider];
    if (!providerData?.configured) {
      return `${providerLabels[provider]} is not configured yet.`;
    }

    if (
      this.providerRepositoriesError[provider] &&
      this.providerRepositories[provider].length === 0
    ) {
      return this.providerRepositoriesError[provider];
    }

    if (!this.selectedRepositories[provider]) {
      return this.providerRepositorySelectionMessage(provider);
    }

    return "";
  }

  private providerIsReady(provider: ProviderId, dashboard: DashboardData | null = this.dashboard) {
    return !this.providerAvailabilityErrorFor(provider, dashboard);
  }

  private providerRepositorySelectionMessage(provider: ProviderId) {
    if (provider === "gitlab") {
      return "Choose a GitLab project to load merge requests.";
    }
    if (provider === "github") {
      return "Choose a GitHub repository to load pull requests.";
    }
    return "Choose a Review Board repository to load review requests.";
  }

  // ── Theme ───────────────────────────────────────────

  private readStoredTheme(): UITheme {
    try {
      return window.localStorage.getItem("pv:web-theme") === "light" ? "light" : "dark";
    } catch {
      return "dark";
    }
  }

  private persistTheme(theme: UITheme) {
    try {
      window.localStorage.setItem("pv:web-theme", theme);
    } catch {
      // Ignore storage errors in restricted environments.
    }
  }

  private readStoredSidebarState() {
    try {
      return window.localStorage.getItem("pv:web-sidebar") === "collapsed";
    } catch {
      return false;
    }
  }

  private toggleSidebar() {
    this.sidebarCollapsed = !this.sidebarCollapsed;
    try {
      window.localStorage.setItem(
        "pv:web-sidebar",
        this.sidebarCollapsed ? "collapsed" : "expanded"
      );
    } catch {
      // Ignore storage errors in restricted environments.
    }
  }

  private syncTheme() {
    if (this.uiTheme === "dark") {
      document.documentElement.classList.add("dark");
    } else {
      document.documentElement.classList.remove("dark");
    }
    const themeColor = this.uiTheme === "light" ? "#f7f6f2" : "#141916";
    document.querySelector('meta[name="theme-color"]')?.setAttribute("content", themeColor);
  }

  private toggleUiTheme() {
    this.uiTheme = this.uiTheme === "dark" ? "light" : "dark";
    this.persistTheme(this.uiTheme);
    this.syncTheme();
  }

  // ── Render ──────────────────────────────────────────

  render() {
    const section = this.router.section;

    return html`
      <div
        class=${this.sidebarCollapsed ? "cr-layout--sidebar-collapsed" : ""}
        @section-change=${(e: CustomEvent) => void this.handleSectionChange(e.detail)}
        @theme-toggle=${() => this.toggleUiTheme()}
        @sidebar-toggle=${() => this.toggleSidebar()}
      >
        <div class="cr-app-body">
          <main
            class="cr-app-main ${isProviderSection(section) ? "cr-app-main--review" : ""}"
          >
            ${
              section === "overview"
                ? this.renderOverviewPage()
                : section === "settings"
                  ? this.renderSettingsPage()
                  : this.renderProviderPage()
            }
          </main>
        </div>

        <cr-sidebar-nav
          .activeSection=${section}
          .uiTheme=${this.uiTheme}
          .collapsed=${this.sidebarCollapsed}
        ></cr-sidebar-nav>

        ${this.analysisPanelOpen ? "" : this.renderNotice()}
      </div>
    `;
  }

  private renderNotice() {
    return html`<cr-toast-notification
      .message=${this.noticeMessage}
      .tone=${this.noticeTone}
      @dismiss=${() => this.clearNotice()}
    ></cr-toast-notification>`;
  }

  private renderOverviewPage() {
    return html`
      <cr-overview-page
        .dashboard=${this.dashboard}
        .selectedRepositories=${this.selectedRepositories}
        .loading=${this.loadingDashboard}
        .error=${this.dashboardError}
      ></cr-overview-page>
    `;
  }

  private renderSettingsPage() {
    return html`
      <cr-settings-page
        .configDraft=${this.configDraft}
        .configBaseline=${this.configBaseline}
        .agentOptions=${this.agentOptions}
        .testResults=${this.testResults}
        .savingConfig=${this.savingConfig}
        .loadingConfig=${this.loadingConfig}
        @config-field-change=${(e: CustomEvent) =>
          this.handleConfigField(e.detail.key, e.detail.value)}
        @config-save=${() => void this.handleConfigSave()}
        @config-reset=${() => this.handleConfigReset()}
        @test-connection=${(e: CustomEvent) => void this.handleTestConnection(e.detail)}
        @agent-default-toggle=${(e: CustomEvent) =>
          this.handleAgentDefaultToggle(e.detail.value, e.detail.checked)}
      ></cr-settings-page>
    `;
  }

  private renderProviderPage() {
    return html`
      <cr-provider-page
        .provider=${this.provider}
        .configured=${this.configured}
        .loading=${this.loadingDashboard && !this.dashboard}
        .setupError=${this.dashboardError}
        .targets=${this.targets}
        .selectedTarget=${this.selectedTarget}
        .detailTarget=${this.detailTarget}
        .diffFiles=${this.diffFiles}
        .commits=${this.commits}
        .selectedFileId=${this.selectedFileId}
        .selectedLine=${this.selectedLine}
        .stateFilter=${this.stateFilter}
        .workspaceTab=${this.workspaceTab}
        .analysisTab=${this.analysisTab}
        .analysisPanelOpen=${this.analysisPanelOpen}
        .analysisNotice=${this.analysisPanelOpen ? this.renderNotice() : null}
        .summaryDraft=${this.summaryDraft}
        .inlineDraft=${this.inlineDraft}
        .chatQuestion=${this.chatQuestion}
        .feedbackDraft=${this.feedbackDraft}
        .replyingToThreadId=${this.replyingToThreadId}
        .discussionReplyDraft=${this.discussionReplyDraft}
        .agentOptions=${this.agentOptions}
        .selectedAgents=${this.selectedAgents}
        .inlineCommentsEnabled=${this.inlineCommentsEnabled}
        .reviewResult=${this.reviewResult}
        .summaryResult=${this.summaryResult}
        .chatContext=${this.chatContext}
        .chatHistory=${this.chatHistory}
        .discussions=${this.discussions}
        .loadingDiscussions=${this.loadingDiscussions}
        .discussionsError=${this.discussionsError}
        .commentLocation=${this.commentLocation}
        .editingDiscussionThreadId=${this.editingDiscussionThreadId}
        .editingDiscussionMessageId=${this.editingDiscussionMessageId}
        .editingDiscussionDraft=${this.editingDiscussionDraft}
        .savingDiscussionMessage=${this.savingDiscussionMessage}
        .deletingDiscussionThreadId=${this.deletingDiscussionThreadId}
        .deletingDiscussionMessageId=${this.deletingDiscussionMessageId}
        .loadingTargets=${this.loadingTargets}
        .loadingDetail=${this.loadingDetail}
        .loadingDiffs=${this.loadingDiffs}
        .loadingCommits=${this.loadingCommits}
        .loadingPatchIds=${this.loadingPatchIds}
        .patchErrors=${this.patchErrors}
        .loadingChat=${this.loadingChat}
        .runningReview=${this.runningReview}
        .runningSummary=${this.runningSummary}
        .postingGeneratedReview=${this.postingGeneratedReview}
        .postingSummary=${this.postingSummary}
        .postingInline=${this.postingInline}
        .postingDiscussionReply=${this.postingDiscussionReply}
        .targetsError=${this.targetsError}
        .detailError=${this.detailError}
        .diffsError=${this.diffsError}
        .commitsError=${this.commitsError}
        .reviewWarnings=${this.reviewWarnings}
        .providerRepositoryOptions=${this.providerRepositoryOptions}
        .selectedRepository=${this.selectedRepository}
        .providerRepositoryLoading=${this.providerRepositoryLoading}
        .providerRepositoryError=${this.providerRepositoryError}
        .canRunRepositoryWorkflows=${this.canRunRepositoryWorkflows}
        .searchTerm=${this.searchTerm}
        @target-selected=${(e: CustomEvent) => this.loadTargetDetail(e.detail)}
        @open-ai-assistant=${() => { this.analysisPanelOpen = true; }}
        @close-analysis-panel=${() => { this.analysisPanelOpen = false; }}
        @state-filter-change=${(e: CustomEvent) => void this.handleStateChange(e.detail)}
        @queue-refresh=${() => void this.loadTargets({ refresh: true })}
        @file-selected=${(e: CustomEvent) => void this.selectFile(e.detail)}
        @workspace-tab-change=${(e: CustomEvent) => void this.handleWorkspaceTabChange(e.detail)}
        @line-selected=${(e: CustomEvent) => {
          this.selectedLine = e.detail;
        }}
        @close-inline=${() => {
          this.selectedLine = null;
          this.inlineDraft = "";
        }}
        @inline-draft-change=${(e: CustomEvent) => {
          this.inlineDraft = e.detail;
        }}
        @summary-draft-change=${(e: CustomEvent) => {
          this.summaryDraft = e.detail;
        }}
        @reply-draft-change=${(e: CustomEvent) => {
          this.discussionReplyDraft = e.detail;
        }}
        @start-edit-discussion-message=${(e: CustomEvent) =>
          this.startEditingDiscussionMessage(e.detail)}
        @cancel-edit-discussion-message=${(e: CustomEvent<DiscussionMessageTarget>) =>
          this.cancelEditingDiscussionMessage(e.detail)}
        @discussion-edit-draft-change=${(e: CustomEvent<DiscussionMessageTarget & { body: string }>) =>
          this.updateDiscussionEditDraft(e.detail)}
        @question-change=${(e: CustomEvent) => {
          this.chatQuestion = e.detail;
        }}
        @feedback-change=${(e: CustomEvent) => {
          this.feedbackDraft = e.detail;
        }}
        @analysis-tab-change=${(e: CustomEvent) => {
          this.analysisTab = e.detail;
        }}
        @agent-toggle=${(e: CustomEvent) => this.toggleAgent(e.detail.value, e.detail.checked)}
        @inline-toggle=${(e: CustomEvent) => {
          this.inlineCommentsEnabled = e.detail;
        }}
        @run-review=${() => void this.handleRunReview()}
        @run-summary=${() => void this.handleRunSummary()}
        @post-generated-review=${() => void this.handlePostGeneratedReview()}
        @load-chat-context=${() => void this.ensureChatContext()}
        @ask-question=${() => void this.handleAskQuestion()}
        @post-summary-comment=${() => void this.handlePostSummaryComment()}
        @post-inline-comment=${() => void this.handlePostInlineComment()}
        @refresh-discussions=${() => {
          if (!this.loadingDiscussions) void this.loadDiscussions({ force: true });
        }}
        @open-comment-location=${(e: CustomEvent) => void this.handleOpenCommentLocation(e.detail)}
        @start-reply=${(e: CustomEvent) => this.startReplyToThread(e.detail)}
        @cancel-reply=${() => this.cancelReplyToThread()}
        @post-discussion-reply=${(e: CustomEvent) => void this.handlePostDiscussionReply(e.detail)}
        @save-discussion-message-edit=${(e: CustomEvent) =>
          void this.handleSaveDiscussionMessageEdit(e.detail)}
        @delete-discussion-message=${(e: CustomEvent) =>
          void this.handleDeleteDiscussionMessage(e.detail)}
        @insert-review=${() => {
          this.summaryDraft = this.reviewResult?.overallSummary || this.reviewResult?.output || "";
        }}
        @insert-summary=${() => {
          this.summaryDraft = this.summaryResult?.output || "";
        }}
        @provider-repository-selected=${(e: CustomEvent) => void this.handleProviderRepositorySelected(e)}
        @provider-repository-refresh=${() => void this.ensureProviderRepositoriesLoaded(this.provider, { force: true })}
        @repository-clear=${() => this.clearSelectedRepository()}
        @search-change=${(e: CustomEvent) => {
          this.searchTerm = e.detail;
          this.writeReviewView(true);
        }}
      ></cr-provider-page>
    `;
  }
}
