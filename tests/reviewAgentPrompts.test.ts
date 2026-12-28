import { afterAll, beforeAll, describe, expect, it, mock } from "bun:test";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const tempRoot = path.join(
  os.tmpdir(),
  `cr-prompts-test-${Date.now()}-${Math.random().toString(16).slice(2)}`
);
const crDir = path.join(tempRoot, ".pv");
const promptsDir = path.join(crDir, "prompts");

mock.module("../packages/core/src/utils/paths.js", () => ({
  HOME_DIR: tempRoot,
  PV_DIR: crDir,
  PV_PROMPTS_DIR: promptsDir,
  PV_ASSETS_DIR: path.join(crDir, "assets"),
  PV_LOGS_DIR: path.join(crDir, "logs"),
  PV_CONF_PATH: path.join(tempRoot, ".pv.conf"),
  PV_CONF_KEY_PATH: path.join(crDir, "config.key"),
  repoRootFromModule: () => tempRoot,
  resourcesPathFromRepoRoot: (repoRoot: string) => path.join(repoRoot, "resources"),
}));

const {
  DEFAULT_REVIEW_AGENT_NAME,
  listBundledReviewAgentNames,
  loadPrompt,
  loadReviewAgentPrompt,
  normalizeReviewAgentNames,
} = await import("../packages/core/src/utils/promptsManager.js");

describe("review agent prompts", () => {
  beforeAll(async () => {
    await fs.mkdir(path.join(promptsDir, "review-agents"), { recursive: true });
  });

  afterAll(async () => {
    await fs.rm(tempRoot, { recursive: true, force: true });
  });

  it("loads bundled review agent prompts", async () => {
    const agents = listBundledReviewAgentNames();

    expect(agents).toEqual(["clean-code", "general", "performance", "security", "test-quality"]);

    const prompt = await loadReviewAgentPrompt("security", tempRoot);
    expect(prompt).toContain("security reviewer agent");
  });

  it("prefers user overrides for review agent prompts", async () => {
    const overridePath = path.join(promptsDir, "review-agents", "security.txt");
    await fs.writeFile(overridePath, "custom security prompt", "utf-8");

    const prompt = await loadReviewAgentPrompt("security", tempRoot);
    expect(prompt).toBe("custom security prompt");
  });

  it("loads and supports overriding the critic separately from selectable agents", async () => {
    expect(await loadPrompt("review-critic.txt", tempRoot)).toContain("You are the critic");
    await fs.writeFile(path.join(promptsDir, "review-critic.txt"), "custom critic prompt", "utf-8");
    expect(await loadPrompt("review-critic.txt", tempRoot)).toBe("custom critic prompt");
    expect(listBundledReviewAgentNames()).not.toContain("critic");
  });

  it("normalizes and defaults review agent names", () => {
    expect(normalizeReviewAgentNames([" Security ", "general", "security"])).toEqual([
      "security",
      "general",
    ]);
    expect(normalizeReviewAgentNames()).toEqual([DEFAULT_REVIEW_AGENT_NAME]);
  });
});
