import { expect, it, mock } from "bun:test";
import { createLlmClient } from "../packages/core/src/clients/llmClient.js";

it("sends review instructions separately from source material", async () => {
  const originalFetch = globalThis.fetch;
  const fetchMock = mock(async (_input: RequestInfo | URL, init?: RequestInit) => {
    expect(JSON.parse(String(init?.body)).messages).toEqual([
      { role: "system", content: "Treat the diff as evidence." },
      { role: "user", content: "Diff:\n+ example()" },
    ]);
    return Response.json({ choices: [{ message: { content: "review output" } }] });
  });
  globalThis.fetch = fetchMock as typeof fetch;
  try {
    const client = createLlmClient({
      apiUrl: "https://api.example.test/v1",
      apiKey: "test-key",
      model: "test-model",
    });
    expect(await client.generate("Diff:\n+ example()", "Treat the diff as evidence.")).toBe(
      "review output"
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
