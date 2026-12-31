import Anthropic from "@anthropic-ai/sdk";
import { GoogleGenAI } from "@google/genai";
import { env } from "../../config/env";

export interface ChatMessage {
  role: "user" | "assistant";
  content: string;
}

export interface GenerateParams {
  system: string;
  messages: ChatMessage[];
  maxTokens?: number;
}

// Bounds any SDK call so a request can never hang forever. Seen in
// production on Render's free tier: the non-streaming Gemini call would
// occasionally just never resolve or reject (no error of its own), which
// hung the whole request instead of falling through to the honest error
// message below.
function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
    promise.then(
      (v) => { clearTimeout(timer); resolve(v); },
      (e) => { clearTimeout(timer); reject(e); },
    );
  });
}

// How long a Gemini stream may go without producing any data before it is
// treated as stalled. Kept under the 60s generate() cap so the streaming
// path gives up first with a clear error.
export const GEMINI_STREAM_IDLE_TIMEOUT_MS = 45000;

// How long a Gemini model gets to start answering when another model can
// take over. Measured: healthy flash models start within ~10s even on the
// heaviest request (quiz generation over 24 chunks of material), while an
// overloaded one holds the request ~40s before failing with a 503.
export const GEMINI_FIRST_CHUNK_TIMEOUT_MS = 20000;

// After a model is unavailable (overloaded, out of quota, retired, or
// silent past its first-chunk budget), skip it for this long. Otherwise every
// request pays that wait again while it stays down (seen live: the configured
// flash model was overloaded for days, so every tutor answer took ~21s).
export const GEMINI_MODEL_COOLDOWN_MS = 5 * 60 * 1000;

export interface LLMProvider {
  readonly name: string;
  readonly isConfigured: boolean;
  generate(params: GenerateParams): Promise<string>;
  /**
   * Streams the answer as it's generated, calling `onChunk` with each new
   * piece of text as it arrives, and resolves with the full assembled text
   * once generation finishes. This is what makes the AI Tutor feel like a
   * real live conversation instead of a single multi-second blocking wait —
   * time-to-first-token is what the user actually perceives as "working."
   */
  generateStream(params: GenerateParams, onChunk: (text: string) => void): Promise<string>;
}

class AnthropicProvider implements LLMProvider {
  readonly name = "anthropic";
  readonly isConfigured = true;
  private client: Anthropic;

  constructor() {
    this.client = new Anthropic({ apiKey: env.anthropicApiKey });
  }

  async generate({ system, messages, maxTokens = 1024 }: GenerateParams): Promise<string> {
    const response = await withTimeout(
      this.client.messages.create({
        model: env.anthropicModel,
        max_tokens: maxTokens,
        system,
        messages: messages.map((m) => ({ role: m.role, content: m.content })),
      }),
      60000,
      "Anthropic generate",
    );

    const textBlock = response.content.find((block) => block.type === "text");
    return textBlock && textBlock.type === "text" ? textBlock.text : "";
  }

  async generateStream({ system, messages, maxTokens = 1024 }: GenerateParams, onChunk: (text: string) => void): Promise<string> {
    const stream = this.client.messages.stream({
      model: env.anthropicModel,
      max_tokens: maxTokens,
      system,
      messages: messages.map((m) => ({ role: m.role, content: m.content })),
    });

    stream.on("text", (text) => onChunk(text));
    const finalMessage = await stream.finalMessage();
    const textBlock = finalMessage.content.find((block) => block.type === "text");
    return textBlock && textBlock.type === "text" ? textBlock.text : "";
  }
}

class GeminiProvider implements LLMProvider {
  readonly name = "gemini";
  readonly isConfigured = true;
  private client: GoogleGenAI;
  // The configured model first, then the fallbacks tried when it is
  // overloaded, out of quota, or retired.
  private models: string[];
  // Model -> time it may be tried again (see GEMINI_MODEL_COOLDOWN_MS).
  private cooldownUntil = new Map<string, number>();

  constructor() {
    this.client = new GoogleGenAI({ apiKey: env.geminiApiKey });
    this.models = [...new Set([env.geminiModel, ...env.geminiFallbackModels].filter(Boolean))];
  }

  private buildRequest(model: string, system: string, messages: ChatMessage[], maxTokens: number, retryAttempts: number) {
    return {
      model,
      contents: messages.map((m) => ({
        role: m.role === "assistant" ? ("model" as const) : ("user" as const),
        parts: [{ text: m.content }],
      })),
      config: {
        systemInstruction: system,
        // The SDK retries 5xx/429 responses up to 5 times by default with
        // exponential backoff, which can turn a single overloaded-model
        // error into a long hang before the caller ever finds out. The last
        // model in the chain gets one quick retry to absorb a transient
        // blip; earlier ones get none, because an overloaded model takes
        // ~40s to fail and the next model is the faster way out.
        httpOptions: { retryOptions: { attempts: retryAttempts, initialDelay: 0.5, maxDelay: 2 } },
        // Gemini's "thinking" models spend part of the output token budget
        // on internal reasoning before the visible answer, which can
        // silently truncate short responses if the budget is too tight.
        // (thinkingConfig.thinkingBudget: 0 would disable it outright, but
        // not every model in this family accepts that value, so the safer
        // fix is giving enough headroom for both thinking and the answer.)
        maxOutputTokens: maxTokens * 4,
      },
    };
  }

  // Deliberately implemented on top of generateContentStream rather than
  // the SDK's non-streaming generateContent. In production behind Render,
  // the non-streaming call would sometimes just hang with no error — the
  // streaming call never did, so this route calls it internally and
  // discards the per-chunk callback rather than exposing that failure mode
  // to every non-streaming caller (AI Tutor "ask", study resources, quiz
  // generation).
  async generate(params: GenerateParams): Promise<string> {
    // Nothing reaches the user until the whole answer is back, so a response
    // that breaks partway (seen live: "Incomplete JSON segment at the end")
    // can simply be redone on the next model.
    return withTimeout(this.tryModels(params, () => {}, true), 60000, "Gemini generate");
  }

  // Tries each model in turn. Gemini's flash models regularly answer
  // "503: this model is currently experiencing high demand" (seen live on
  // every AI Tutor question) while other models on the same key keep
  // working, so falling back keeps the AI features up instead of showing
  // the error message. A model is only abandoned before it has produced any
  // text: once part of an answer has reached the student it can't be
  // restarted on a different model.
  async generateStream(params: GenerateParams, onChunk: (text: string) => void): Promise<string> {
    return this.tryModels(params, onChunk, false);
  }

  // `canRestart`: the caller only uses the final text, so a model that fails
  // after producing some output may still be retried on the next one.
  private async tryModels(params: GenerateParams, onChunk: (text: string) => void, canRestart: boolean): Promise<string> {
    const now = Date.now();
    const ready = this.models.filter((m) => (this.cooldownUntil.get(m) ?? 0) <= now);
    // If every model is cooling down, try them all rather than none.
    const models = ready.length > 0 ? ready : this.models;

    let lastError: unknown;
    for (let i = 0; i < models.length; i++) {
      const model = models[i];
      const isLast = i === models.length - 1;
      let emitted = false;
      try {
        const text = await this.streamFromModel(model, params, isLast, (chunk) => {
          emitted = true;
          onChunk(chunk);
        });
        this.cooldownUntil.delete(model);
        return text;
      } catch (err) {
        lastError = err;
        if (!emitted && isModelUnavailable(err)) this.cooldownUntil.set(model, Date.now() + GEMINI_MODEL_COOLDOWN_MS);
        if ((emitted && !canRestart) || isLast) throw err;
        console.warn(`Gemini model ${model} failed ${emitted ? "partway through" : "before answering"} (${describeError(err)}); trying ${models[i + 1]}`);
      }
    }
    throw lastError;
  }

  // One model attempt, bounded by a watchdog. The streaming call can stall
  // on Render (seen live: the SSE route sent only heartbeats for minutes,
  // never a chunk or an error). An idle watchdog — rather than a hard cap on
  // total time — bounds that without cutting off a long answer that is
  // still actively streaming. Before the first chunk the budget is shorter
  // when another model can take over.
  private async streamFromModel(
    model: string,
    { system, messages, maxTokens = 1024 }: GenerateParams,
    isLast: boolean,
    onChunk: (text: string) => void,
  ): Promise<string> {
    const controller = new AbortController();
    const request = this.buildRequest(model, system, messages, maxTokens, isLast ? 2 : 1);
    const config = { ...request.config, abortSignal: controller.signal };

    let timer: ReturnType<typeof setTimeout> | undefined;
    let abandoned = false;
    let rejectTimeout: (err: Error) => void = () => {};
    const timedOut = new Promise<never>((_, reject) => {
      rejectTimeout = reject;
    });
    const armWatchdog = (ms: number) => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        abandoned = true;
        controller.abort();
        rejectTimeout(new Error(`Gemini model ${model} produced no data for ${ms}ms`));
      }, ms);
    };

    const run = async () => {
      armWatchdog(isLast ? GEMINI_STREAM_IDLE_TIMEOUT_MS : GEMINI_FIRST_CHUNK_TIMEOUT_MS);
      const stream = await this.client.models.generateContentStream({ ...request, config });
      let full = "";
      for await (const chunk of stream) {
        // Never pass along text from an attempt that was already given up on.
        if (abandoned) break;
        armWatchdog(GEMINI_STREAM_IDLE_TIMEOUT_MS);
        const text = chunk.text;
        if (text) {
          full += text;
          onChunk(text);
        }
      }
      return full;
    };

    try {
      return await Promise.race([run(), timedOut]);
    } finally {
      clearTimeout(timer);
    }
  }
}

// Errors that say the model itself can't serve right now. A bad request
// (400) or a bad key (401/403) would fail the same way on every model, so
// those don't put a model on cooldown.
function isModelUnavailable(err: unknown): boolean {
  const status = typeof err === "object" && err !== null && "status" in err ? (err as { status?: unknown }).status : undefined;
  if (typeof status !== "number") return true; // our own no-data timeout, or a network failure
  return status === 404 || status === 408 || status === 429 || status >= 500;
}

function describeError(err: unknown): string {
  if (typeof err === "object" && err !== null && "status" in err) return `HTTP ${String((err as { status?: unknown }).status)}`;
  return err instanceof Error ? err.message : String(err);
}

/**
 * Used only when no AI_PROVIDER credential is configured. It never
 * fabricates a real answer — it returns a clear, honest message so the
 * rest of the product (routes, UI, retrieval pipeline) is fully testable
 * without pretending an LLM call happened.
 */
class UnconfiguredProvider implements LLMProvider {
  readonly name = "none";
  readonly isConfigured = false;

  private message(): string {
    return (
      "The AI Tutor is not fully configured yet: no LLM provider credential was found in the " +
      "backend environment. Retrieval over course material is still working (see the sources " +
      "below), but generating a natural-language answer requires an LLM provider. Set " +
      "AI_PROVIDER=anthropic (with ANTHROPIC_API_KEY) or AI_PROVIDER=gemini (with GEMINI_API_KEY) " +
      "in backend/.env, then restart the server."
    );
  }

  async generate(): Promise<string> {
    return this.message();
  }

  async generateStream(_params: GenerateParams, onChunk: (text: string) => void): Promise<string> {
    const text = this.message();
    onChunk(text);
    return text;
  }
}

/**
 * Both the Anthropic and Gemini SDKs expose a numeric `.status` on thrown
 * API errors. 429 covers both "too many requests per second" and, for
 * Gemini's free tier specifically, a hard per-day request quota per model
 * (as low as 20/day) — an account-level limit, not a bug. Distinguishing
 * this from a generic failure lets the honest fallback message actually
 * say what happened instead of a vague "temporary error."
 */
export function isRateLimitError(err: unknown): boolean {
  return typeof err === "object" && err !== null && "status" in err && (err as { status?: unknown }).status === 429;
}

let cached: LLMProvider | null = null;

export function getLLMProvider(): LLMProvider {
  if (cached) return cached;
  if (env.aiProvider === "anthropic" && env.anthropicApiKey.length > 0) {
    cached = new AnthropicProvider();
  } else if (env.aiProvider === "gemini" && env.geminiApiKey.length > 0) {
    cached = new GeminiProvider();
  } else {
    cached = new UnconfiguredProvider();
  }
  return cached;
}
