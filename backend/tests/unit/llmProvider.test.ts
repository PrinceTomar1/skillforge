import { describe, expect, it, beforeEach, vi } from "vitest";

async function freshProvider(env: {
  AI_PROVIDER?: string;
  ANTHROPIC_API_KEY?: string;
  GEMINI_API_KEY?: string;
  GEMINI_FALLBACK_MODELS?: string;
}) {
  vi.resetModules();
  process.env.AI_PROVIDER = env.AI_PROVIDER ?? "";
  process.env.ANTHROPIC_API_KEY = env.ANTHROPIC_API_KEY ?? "";
  process.env.GEMINI_API_KEY = env.GEMINI_API_KEY ?? "";
  // Unset means "use the built-in fallback list"; "" disables fallback.
  if (env.GEMINI_FALLBACK_MODELS === undefined) delete process.env.GEMINI_FALLBACK_MODELS;
  else process.env.GEMINI_FALLBACK_MODELS = env.GEMINI_FALLBACK_MODELS;
  const mod = await import("../../src/services/ai/llmProvider");
  return mod.getLLMProvider();
}

describe("getLLMProvider provider selection", () => {
  beforeEach(() => {
    vi.resetModules();
  });

  it("falls back to the honest unconfigured provider when no provider/key is set", async () => {
    const provider = await freshProvider({});
    expect(provider.name).toBe("none");
    expect(provider.isConfigured).toBe(false);
  });

  it("falls back to unconfigured when AI_PROVIDER is set but the matching key is missing", async () => {
    const anthropicNoKey = await freshProvider({ AI_PROVIDER: "anthropic" });
    expect(anthropicNoKey.name).toBe("none");

    const geminiNoKey = await freshProvider({ AI_PROVIDER: "gemini" });
    expect(geminiNoKey.name).toBe("none");
  });

  it("selects the Anthropic provider when AI_PROVIDER=anthropic and a key is present", async () => {
    const provider = await freshProvider({ AI_PROVIDER: "anthropic", ANTHROPIC_API_KEY: "sk-ant-test-key" });
    expect(provider.name).toBe("anthropic");
    expect(provider.isConfigured).toBe(true);
  });

  it("selects the Gemini provider when AI_PROVIDER=gemini and a key is present", async () => {
    const provider = await freshProvider({ AI_PROVIDER: "gemini", GEMINI_API_KEY: "test-gemini-key" });
    expect(provider.name).toBe("gemini");
    expect(provider.isConfigured).toBe(true);
  });

  it("the unconfigured provider's message mentions both supported providers, not just one", async () => {
    const provider = await freshProvider({});
    const message = await provider.generate({ system: "", messages: [] });
    expect(message).toContain("AI_PROVIDER=anthropic");
    expect(message).toContain("AI_PROVIDER=gemini");
  });
});

describe("Gemini streaming idle watchdog", () => {
  it("rejects a stream that stalls without producing data, instead of hanging forever", async () => {
    vi.useFakeTimers();
    try {
      // A single model (no fallback), so it gets the full idle budget.
      const provider = await freshProvider({ AI_PROVIDER: "gemini", GEMINI_API_KEY: "test-gemini-key", GEMINI_FALLBACK_MODELS: "" });
      const { GEMINI_STREAM_IDLE_TIMEOUT_MS } = await import("../../src/services/ai/llmProvider");
      // Simulate the SDK call that never resolves or rejects.
      (provider as unknown as { client: { models: { generateContentStream: () => Promise<never> } } }).client.models.generateContentStream =
        () => new Promise<never>(() => {});

      const pending = provider.generateStream({ system: "", messages: [{ role: "user", content: "hi" }] }, () => {});
      const assertion = expect(pending).rejects.toThrow(/no data/);
      await vi.advanceTimersByTimeAsync(GEMINI_STREAM_IDLE_TIMEOUT_MS + 1);
      await assertion;
    } finally {
      vi.useRealTimers();
    }
  });

  it("still streams every chunk and returns the full text when the model responds normally", async () => {
    const provider = await freshProvider({ AI_PROVIDER: "gemini", GEMINI_API_KEY: "test-gemini-key" });
    async function* fakeStream() {
      yield { text: "Hello" };
      yield { text: ", world" };
    }
    (provider as unknown as { client: { models: { generateContentStream: () => Promise<AsyncGenerator<{ text: string }>> } } }).client.models.generateContentStream =
      async () => fakeStream();

    const chunks: string[] = [];
    const full = await provider.generateStream({ system: "", messages: [{ role: "user", content: "hi" }] }, (t) => chunks.push(t));
    expect(chunks).toEqual(["Hello", ", world"]);
    expect(full).toBe("Hello, world");
  });
});

describe("Gemini model fallback", () => {
  type FakeRequest = { model: string; config: { httpOptions?: { retryOptions?: { attempts?: number } } } };
  type FakeStream = AsyncGenerator<{ text: string }>;

  function mockStream(provider: unknown, impl: (req: FakeRequest) => Promise<FakeStream>) {
    (provider as { client: { models: { generateContentStream: (req: FakeRequest) => Promise<FakeStream> } } }).client.models.generateContentStream =
      impl;
  }
  async function* chunks(...texts: string[]): FakeStream {
    for (const text of texts) yield { text };
  }
  function overloaded() {
    return Object.assign(new Error("This model is currently experiencing high demand."), { status: 503 });
  }
  const ask = { system: "", messages: [{ role: "user" as const, content: "hi" }] };

  it("answers from the next model when the configured one is overloaded", async () => {
    const provider = await freshProvider({ AI_PROVIDER: "gemini", GEMINI_API_KEY: "k", GEMINI_FALLBACK_MODELS: "backup-model" });
    const calls: string[] = [];
    mockStream(provider, async (req) => {
      calls.push(req.model);
      if (req.model === "backup-model") return chunks("Answer ", "from backup");
      throw overloaded();
    });

    const seen: string[] = [];
    const full = await provider.generateStream(ask, (t) => seen.push(t));
    expect(full).toBe("Answer from backup");
    expect(seen).toEqual(["Answer ", "from backup"]);
    expect(calls).toHaveLength(2);
    expect(calls[1]).toBe("backup-model");
  });

  it("moves on when the configured model hasn't started answering in time", async () => {
    vi.useFakeTimers();
    try {
      const provider = await freshProvider({ AI_PROVIDER: "gemini", GEMINI_API_KEY: "k", GEMINI_FALLBACK_MODELS: "backup-model" });
      const { GEMINI_FIRST_CHUNK_TIMEOUT_MS } = await import("../../src/services/ai/llmProvider");
      mockStream(provider, async (req) => (req.model === "backup-model" ? chunks("from backup") : new Promise<never>(() => {})));

      const pending = provider.generateStream(ask, () => {});
      await vi.advanceTimersByTimeAsync(GEMINI_FIRST_CHUNK_TIMEOUT_MS + 1);
      await expect(pending).resolves.toBe("from backup");
    } finally {
      vi.useRealTimers();
    }
  });

  it("doesn't switch models once part of an answer has been sent", async () => {
    const provider = await freshProvider({ AI_PROVIDER: "gemini", GEMINI_API_KEY: "k", GEMINI_FALLBACK_MODELS: "backup-model" });
    const calls: string[] = [];
    async function* partialThenFail(): FakeStream {
      yield { text: "Partial" };
      throw overloaded();
    }
    mockStream(provider, async (req) => {
      calls.push(req.model);
      return partialThenFail();
    });

    const seen: string[] = [];
    await expect(provider.generateStream(ask, (t) => seen.push(t))).rejects.toThrow(/high demand/);
    expect(calls).toHaveLength(1);
    expect(seen).toEqual(["Partial"]);
  });

  it("reports the last model's error when every model fails", async () => {
    const provider = await freshProvider({ AI_PROVIDER: "gemini", GEMINI_API_KEY: "k", GEMINI_FALLBACK_MODELS: "backup-a, backup-b" });
    const calls: string[] = [];
    mockStream(provider, async (req) => {
      calls.push(req.model);
      throw overloaded();
    });

    await expect(provider.generateStream(ask, () => {})).rejects.toMatchObject({ status: 503 });
    expect(calls.slice(1)).toEqual(["backup-a", "backup-b"]);
  });

  it("skips the SDK's own retry except on the last model", async () => {
    const provider = await freshProvider({ AI_PROVIDER: "gemini", GEMINI_API_KEY: "k", GEMINI_FALLBACK_MODELS: "backup-model" });
    const attempts: Array<number | undefined> = [];
    mockStream(provider, async (req) => {
      attempts.push(req.config.httpOptions?.retryOptions?.attempts);
      if (req.model === "backup-model") return chunks("ok");
      throw overloaded();
    });

    await provider.generateStream(ask, () => {});
    expect(attempts).toEqual([1, 2]);
  });

  it("uses a built-in fallback list when none is configured", async () => {
    const provider = await freshProvider({ AI_PROVIDER: "gemini", GEMINI_API_KEY: "k" });
    const calls: string[] = [];
    mockStream(provider, async (req) => {
      calls.push(req.model);
      if (calls.length === 2) return chunks("ok");
      throw overloaded();
    });

    expect(await provider.generateStream(ask, () => {})).toBe("ok");
    expect(calls).toHaveLength(2);
    expect(calls[1]).not.toBe(calls[0]);
  });
});

describe("Gemini model cooldown", () => {
  type FakeRequest = { model: string };
  type FakeStream = AsyncGenerator<{ text: string }>;
  function mockStream(provider: unknown, impl: (req: FakeRequest) => Promise<FakeStream>) {
    (provider as { client: { models: { generateContentStream: (req: FakeRequest) => Promise<FakeStream> } } }).client.models.generateContentStream =
      impl;
  }
  async function* chunks(...texts: string[]): FakeStream {
    for (const text of texts) yield { text };
  }
  const withStatus = (status: number) => Object.assign(new Error(`HTTP ${status}`), { status });
  const ask = { system: "", messages: [{ role: "user" as const, content: "hi" }] };

  async function setUp(primary: () => Promise<FakeStream>) {
    const provider = await freshProvider({ AI_PROVIDER: "gemini", GEMINI_API_KEY: "k", GEMINI_FALLBACK_MODELS: "backup-model" });
    const calls: string[] = [];
    mockStream(provider, async (req) => {
      calls.push(req.model);
      return req.model === "backup-model" ? chunks("from backup") : primary();
    });
    return { provider, calls };
  }

  it("skips a model that was just unavailable, so the next request doesn't wait for it again", async () => {
    const { provider, calls } = await setUp(() => Promise.reject(withStatus(503)));
    await provider.generateStream(ask, () => {});
    expect(calls).toHaveLength(2);

    calls.length = 0;
    expect(await provider.generateStream(ask, () => {})).toBe("from backup");
    expect(calls).toEqual(["backup-model"]);
  });

  it("tries the configured model again once the cooldown has passed", async () => {
    vi.useFakeTimers();
    try {
      const { provider, calls } = await setUp(() => Promise.reject(withStatus(503)));
      const { GEMINI_MODEL_COOLDOWN_MS } = await import("../../src/services/ai/llmProvider");
      await provider.generateStream(ask, () => {});
      const primaryModel = calls[0];

      vi.setSystemTime(Date.now() + GEMINI_MODEL_COOLDOWN_MS + 1);
      calls.length = 0;
      await provider.generateStream(ask, () => {});
      expect(calls[0]).toBe(primaryModel);
    } finally {
      vi.useRealTimers();
    }
  });

  it("doesn't put a model on cooldown for a bad request", async () => {
    const { provider, calls } = await setUp(() => Promise.reject(withStatus(400)));
    await provider.generateStream(ask, () => {});
    const primaryModel = calls[0];

    calls.length = 0;
    await provider.generateStream(ask, () => {});
    expect(calls[0]).toBe(primaryModel);
  });

  it("still tries every model when all of them are cooling down", async () => {
    const provider = await freshProvider({ AI_PROVIDER: "gemini", GEMINI_API_KEY: "k", GEMINI_FALLBACK_MODELS: "backup-model" });
    const calls: string[] = [];
    mockStream(provider, async (req) => {
      calls.push(req.model);
      throw withStatus(503);
    });
    await expect(provider.generateStream(ask, () => {})).rejects.toMatchObject({ status: 503 });

    calls.length = 0;
    await expect(provider.generateStream(ask, () => {})).rejects.toMatchObject({ status: 503 });
    expect(calls).toHaveLength(2);
  });
});

describe("Gemini non-streaming retry after a broken response", () => {
  type FakeStream = AsyncGenerator<{ text: string }>;
  it("redoes a response that broke partway on the next model, since nothing was shown yet", async () => {
    const provider = await freshProvider({ AI_PROVIDER: "gemini", GEMINI_API_KEY: "k", GEMINI_FALLBACK_MODELS: "backup-model" });
    const calls: string[] = [];
    async function* brokenThenFails(): FakeStream {
      yield { text: '{"plan": [' };
      throw new Error("Incomplete JSON segment at the end");
    }
    async function* complete(): FakeStream {
      yield { text: '{"plan": []}' };
    }
    (provider as unknown as { client: { models: { generateContentStream: (req: { model: string }) => Promise<FakeStream> } } }).client.models.generateContentStream =
      async (req) => {
        calls.push(req.model);
        return req.model === "backup-model" ? complete() : brokenThenFails();
      };

    expect(await provider.generate({ system: "", messages: [{ role: "user", content: "plan" }] })).toBe('{"plan": []}');
    expect(calls).toHaveLength(2);
  });
});
