export type ProviderId = "gitlab" | "github" | "reviewboard";
export type ReviewState = "opened" | "closed" | "merged" | "all";
export type DashboardSection = "overview" | ProviderId | "settings";
export type TerminalTheme = "auto" | "dark" | "light";
export type RepositorySourceMode = "local" | "remote";
export type UITheme = "dark" | "light";

export type RepositoryContext = {
  mode: RepositorySourceMode;
  repoPath?: string;
  remoteUrl?: string;
  repositoryId?: number;
};

export type ProviderRepositoryOption = {
  provider: ProviderId;
  id: string;
  label: string;
  subtitle?: string;
  description?: string;
  remoteUrl?: string;
  repositoryId?: number;
  defaultBranch?: string;
  visibility?: string;
  private?: boolean;
};

export type DashboardRequest = {
  id: number | string;
  title: string;
  url: string;
  state?: string;
  draft?: boolean;
  author?: string;
  sourceBranch?: string;
  targetBranch?: string;
  repository?: string;
  updatedAt?: string;
};

export type ProviderDashboard = {
  configured: boolean;
  repository?: string;
  error?: string;
  items: DashboardRequest[];
};

export type DashboardData = {
  generatedAt?: string;
  repository: {
    cwd?: string;
    remoteUrl?: string;
    source?: "local" | "remote" | "none";
  };
  config: {
    openai: {
      configured?: boolean;
      model?: string;
      apiUrl?: string;
    };
    gitlab?: {
      configured?: boolean;
      url?: string;
    };
    github?: {
      configured?: boolean;
      url?: string;
    };
    reviewboard?: {
      configured?: boolean;
      url?: string;
    };
    defaultReviewAgents: string[];
    webhook: {
      sslEnabled?: boolean;
      concurrency: number;
      queueLimit: number;
      jobTimeoutMs?: number;
      providers: Record<ProviderId, { enabled: boolean }>;
    };
  };
  providers: Record<ProviderId, ProviderDashboard>;
};

export type ReviewAgentOption = {
  title: string;
  value: string;
  description?: string;
  selected?: boolean;
};

export type ReviewWorkflowResult = {
  output: string;
  contextLabel: string;
  overallSummary?: string;
  reviewedRevision?: string;
  selectedAgents: string[];
  aggregated: boolean;
  agentResults?: Array<{
    name: string;
    output: string;
    overallSummary?: string;
    failed?: boolean;
    error?: string;
  }>;
  inlineComments: Array<{
    filePath: string;
    line: number;
    positionType: "new" | "old";
    comment: string;
  }>;
  mrIid?: number;
  prNumber?: number;
  projectPath?: string;
  repoPath?: string;
  gitlabUrl?: string;
  githubUrl?: string;
  rbUrl?: string;
  guidelines?: string;
};

export type ReviewChatHistoryEntry = {
  question: string;
  answer: string;
};

export type ReviewChatContext = {
  contextLabel: string;
  mrContent: string;
  mrChanges: string;
  mrCommits: string;
  summary: string;
};

export type ReviewRunResponse = {
  result: ReviewWorkflowResult;
  warnings: string[];
};

export type ReviewSummaryResponse = {
  result: ReviewWorkflowResult;
};

export type ReviewChatContextResponse = {
  context: ReviewChatContext;
};

export type ReviewPostResponse = {
  posted: {
    summaryNoteId?: string;
    inlineNoteIds: string[];
  };
};

export type ReviewTarget = {
  provider: ProviderId;
  id: number;
  title: string;
  url?: string;
  state?: string;
  draft?: boolean;
  author?: string;
  repository?: string;
  sourceBranch?: string;
  targetBranch?: string;
  updatedAt?: string;
  description?: string;
  summary?: string;
  raw?: Record<string, unknown>;
};

export type ReviewCommit = {
  id: string;
  title: string;
  message?: string;
  author?: string;
  createdAt?: string;
  timestamp?: number;
  parents?: string[];
  url?: string;
  raw?: Record<string, unknown>;
};

export type ReviewDiffFile = {
  id: string;
  path: string;
  oldPath?: string;
  status?: string;
  additions?: number;
  deletions?: number;
  patch?: string;
  diffSetId?: number;
  diffRevision?: number;
  fileDiffId?: number;
  raw?: Record<string, unknown>;
};

export type SelectedInlineTarget = {
  filePath: string;
  oldFilePath?: string;
  oldLine?: number;
  line: number;
  positionType: "new" | "old";
  text: string;
  key: string;
  anchorTop: number;
  anchorLeft: number;
};

export type CRConfigRecord = {
  openaiApiUrl?: string;
  openaiApiKey?: string;
  openaiModel?: string;
  defaultReviewAgents?: string[];
  gitlabUrl?: string;
  gitlabKey?: string;
  githubUrl?: string;
  githubToken?: string;
  rbUrl?: string;
  rbToken?: string;
  gitlabWebhookSecret?: string;
  githubWebhookSecret?: string;
  rbWebhookSecret?: string;
  sslCertPath?: string;
  sslKeyPath?: string;
  sslCaPath?: string;
  webhookConcurrency?: number;
  webhookQueueLimit?: number;
  webhookJobTimeoutMs?: number;
  terminalTheme?: TerminalTheme;
  gitlabEnabled?: boolean;
  githubEnabled?: boolean;
  reviewboardEnabled?: boolean;
  gitlabWebhookEnabled?: boolean;
  githubWebhookEnabled?: boolean;
  reviewboardWebhookEnabled?: boolean;
};

export type ReviewDiscussionMessage = {
  id: string;
  body: string;
  author?: string;
  createdAt?: string;
  updatedAt?: string;
  url?: string;
  canEdit?: boolean;
  canDelete?: boolean;
  inline?: {
    filePath: string;
    line?: number;
    endLine?: number;
    positionType?: "new" | "old";
  };
};

export type ReviewDiscussionThread = {
  id: string;
  kind: "general" | "inline";
  title: string;
  replyable: boolean;
  replyTargetId?: string;
  resolved?: boolean;
  messages: ReviewDiscussionMessage[];
};

export type ReviewCommentLocation = {
  fileId: string;
  line?: number;
  positionType?: "old" | "new";
};

export const providerOrder: ProviderId[] = ["gitlab", "github", "reviewboard"];
export const reviewStates: ReviewState[] = ["opened", "closed", "merged", "all"];
export const providerLabels: Record<ProviderId, string> = {
  gitlab: "GitLab",
  github: "GitHub",
  reviewboard: "Review Board",
};
export const providerQueueLabels: Record<ProviderId, string> = {
  gitlab: "Merge Requests",
  github: "Pull Requests",
  reviewboard: "Review Requests",
};
