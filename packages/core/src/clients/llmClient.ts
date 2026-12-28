import type { LlmConfig } from "../types/llm.js";
import { generateTextWithLlm } from "../utils/llm.js";

export interface LlmClient {
  generate(prompt: string, systemInstructions?: string): Promise<string>;
}

export function createLlmClient(config: LlmConfig): LlmClient {
  return {
    generate: (prompt, systemInstructions) =>
      generateTextWithLlm(config, prompt, systemInstructions),
  };
}
