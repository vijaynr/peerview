import {
  createRuntimeGitHubClient,
  createRuntimeGitLabClient,
  createRuntimeReviewBoardClient,
  logger,
  repoRootFromModule,
  type WorkflowRuntime,
} from "@pv/core";
import {
  maybePostGitHubReviewComment,
  maybePostReviewBoardComment,
  maybePostReviewComment,
  runReviewBoardWorkflow,
  runReviewWorkflow,
} from "@pv/workflows";
import type { ReviewJob } from "./index.js";

export class WorkQueue {
  private queue: ReviewJob[] = [];
  private processing = new Map<string, ReviewJob>();
  private completed = new Map<string, ReviewJob>();
  private deliveries = new Map<string, string>();
  private revisions = new Map<string, string>();
  private activeWorkers = 0;

  constructor(private runtime: WorkflowRuntime) {}

  public enqueue(
    provider: "gitlab" | "github" | "reviewboard",
    projectId: number | string,
    mrIid: number,
    { deliveryId, revision }: Pick<ReviewJob, "deliveryId" | "revision"> = {}
  ): string | null {
    const deliveryKey = JSON.stringify([provider, projectId, mrIid, deliveryId]);
    const revisionKey = this.revisionKey({ provider, projectId, mrIid, revision });
    const duplicate =
      (deliveryId && this.deliveries.get(deliveryKey)) ||
      (revision && this.revisions.get(revisionKey));
    if (duplicate) return duplicate;

    if (this.queue.length >= this.runtime.webhookQueueLimit) {
      logger.error("server", "Queue at capacity, rejecting job", {
        queueSize: this.queue.length,
        maxSize: this.runtime.webhookQueueLimit,
        provider,
        projectId,
        mrIid,
      });
      return null;
    }

    const jobId = `${provider}-${projectId}-${mrIid}-${crypto.randomUUID()}`;
    const job: ReviewJob = {
      id: jobId,
      provider,
      projectId,
      mrIid,
      deliveryId,
      revision,
      status: "queued",
      queuedAt: new Date(),
    };

    if (deliveryId) this.deliveries.set(deliveryKey, jobId);
    if (revision) this.revisions.set(revisionKey, jobId);
    this.queue.push(job);
    console.log(`[QUEUE] Job ${jobId} queued (Position: ${this.queue.length})`);

    // Start processing if workers available
    this.processNext();

    return jobId;
  }

  private revisionKey(
    job: Pick<ReviewJob, "provider" | "projectId" | "mrIid" | "revision">
  ): string {
    // Review Board request IDs are unique per server, regardless of repository name.
    return JSON.stringify([
      job.provider,
      job.provider === "reviewboard" ? null : String(job.projectId),
      job.mrIid,
      job.revision,
    ]);
  }

  private async getCurrentRevision(job: ReviewJob): Promise<string | undefined> {
    const project = String(job.projectId);
    switch (job.provider) {
      case "gitlab": {
        const mr = await createRuntimeGitLabClient(this.runtime).getMergeRequest(
          project,
          job.mrIid
        );
        return mr.diff_refs?.head_sha;
      }
      case "github": {
        const pr = await createRuntimeGitHubClient(this.runtime).getPullRequest(project, job.mrIid);
        return pr.head?.sha;
      }
      case "reviewboard": {
        const diff = await createRuntimeReviewBoardClient(this.runtime).getLatestDiffSet(job.mrIid);
        return diff ? String(diff.revision) : undefined;
      }
    }
  }

  private async processNext() {
    if (this.activeWorkers >= this.runtime.webhookConcurrency) {
      return;
    }

    const job = this.queue.shift();
    if (!job) {
      return;
    }

    this.activeWorkers++;
    this.processing.set(job.id, job);
    job.status = "processing";
    job.startedAt = new Date();

    console.log(
      `[WORKER] Starting job ${job.id} (Active: ${this.activeWorkers}/${this.runtime.webhookConcurrency}, Provider: ${job.provider})`
    );

    const timeoutError = new Error(`Job timed out after ${this.runtime.webhookJobTimeoutMs}ms`);
    let timedOut = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeoutPromise = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        timedOut = true;
        reject(timeoutError);
      }, this.runtime.webhookJobTimeoutMs);
    });

    try {
      const reviewPromise = (async () => {
        const revision = job.revision ?? (await this.getCurrentRevision(job));
        if (timedOut) throw timeoutError;
        if (!revision) throw new Error("Could not determine the review revision.");
        const revisionKey = this.revisionKey({ ...job, revision });
        const existingJob = this.revisions.get(revisionKey);
        if (existingJob && existingJob !== job.id) return;
        job.revision = revision;
        this.revisions.set(revisionKey, job.id);

        const verifyCurrentRevision = async () => {
          if (timedOut) throw timeoutError;
          const current = await this.getCurrentRevision(job);
          if (timedOut) throw timeoutError;
          if (current !== revision)
            throw new Error("Review revision changed; review was not posted.");
        };
        const repoRoot = repoRootFromModule(import.meta.url);
        const agentNames = this.runtime.defaultReviewAgents;
        const agentMode = agentNames.length > 1 ? "multi" : "single";

        if (job.provider === "reviewboard") {
          const result = await runReviewBoardWorkflow({
            repoPath: process.cwd(),
            repoRoot,
            mode: "ci",
            workflow: "review",
            local: false,
            mrIid: Number(job.mrIid),
            state: "opened",
            inlineComments: false,
            provider: "reviewboard",
            agentNames,
            agentMode,
            expectedRevision: revision,
          });
          await verifyCurrentRevision();
          await maybePostReviewBoardComment(
            result,
            "ci",
            true,
            this.runtime.rbToken,
            verifyCurrentRevision
          );
          return result;
        }

        if (job.provider === "github") {
          const repoPath = String(job.projectId);
          const result = await runReviewWorkflow({
            repoPath: process.cwd(),
            repoRoot,
            mode: "ci",
            workflow: "review",
            local: false,
            provider: "github",
            prNumber: Number(job.mrIid),
            url: `https://github.com/${repoPath}/pull/${job.mrIid}`,
            state: "opened",
            inlineComments: false,
            agentNames,
            agentMode,
            expectedRevision: revision,
          });

          await verifyCurrentRevision();
          await maybePostGitHubReviewComment(result, "ci", true, this.runtime.githubToken);
          return result;
        }

        {
          const projectPath = String(job.projectId);
          const gitlabUrl = this.runtime.gitlabUrl;
          const result = await runReviewWorkflow({
            repoPath: process.cwd(),
            repoRoot,
            mode: "ci",
            workflow: "review",
            local: false,
            provider: "gitlab",
            mrIid: Number(job.mrIid),
            url: `${gitlabUrl}/${projectPath}/-/merge_requests/${job.mrIid}`,
            state: "opened",
            inlineComments: false,
            agentNames,
            agentMode,
            expectedRevision: revision,
          });

          await verifyCurrentRevision();
          await maybePostReviewComment(result, "ci", true, this.runtime.gitlabKey);
          return result;
        }
      })();

      // Wait for either completion or timeout
      await Promise.race([reviewPromise, timeoutPromise]);

      job.status = "completed";
      console.log(`[WORKER] Job ${job.id} completed successfully.`);
      logger.success("server", `Job ${job.id} completed`);
    } catch (err) {
      job.status = "failed";
      job.error = err instanceof Error ? err.message : String(err);
      console.error(`[WORKER] Job ${job.id} failed:`, job.error);
      logger.error("server", `Job ${job.id} failed`, err);
    } finally {
      clearTimeout(timer);
      job.completedAt = new Date();
      this.processing.delete(job.id);
      this.completed.set(job.id, job);
      this.activeWorkers--;

      // Cleanup old completed jobs (keep last 100)
      if (this.completed.size > 100) {
        const oldestId = this.completed.keys().next().value;
        const oldest = oldestId ? this.completed.get(oldestId) : undefined;
        if (oldest) {
          this.completed.delete(oldest.id);
          this.deliveries.delete(
            JSON.stringify([oldest.provider, oldest.projectId, oldest.mrIid, oldest.deliveryId])
          );
          const key = this.revisionKey(oldest);
          if (this.revisions.get(key) === oldest.id) this.revisions.delete(key);
        }
      }

      // Check for next job
      this.processNext();
    }
  }

  public getStatus() {
    return {
      queued: this.queue.length,
      processing: this.processing.size,
      completed: this.completed.size,
      activeWorkers: this.activeWorkers,
    };
  }
}
