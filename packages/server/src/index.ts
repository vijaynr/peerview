export { startServer, startServer as startWebhookServer } from "./server.js";

export type ReviewJobStatus = "queued" | "processing" | "completed" | "failed";

export type ReviewJob = {
  id: string;
  provider: "gitlab" | "github" | "reviewboard";
  projectId: number | string;
  mrIid: number;
  deliveryId?: string;
  revision?: string;
  status: ReviewJobStatus;
  queuedAt: Date;
  startedAt?: Date;
  completedAt?: Date;
  error?: string;
};
