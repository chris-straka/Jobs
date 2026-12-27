export interface ModelConfig {
  url: string;
  /** Null for the local DeepSeek route, which adds the key itself. */
  key: string | null;
  model: string;
}

/** ccez-words on this Mac: DeepSeek's API with the keyring's key added. */
export const DEEPSEEK_URL = "http://127.0.0.1:8798/ai/deepseek";
export const DEEPSEEK_MODEL = "deepseek-flash";

/**
 * DeepSeek through the local route unless `MODEL_API_URL` names another
 * OpenAI-compatible server. Set but empty turns the model step off.
 */
export function modelConfigFromEnv(env: NodeJS.ProcessEnv = process.env): ModelConfig | null {
  const url = env.MODEL_API_URL ?? DEEPSEEK_URL;
  if (!url) return null;
  return { url, key: env.MODEL_API_KEY || null, model: env.MODEL_NAME || DEEPSEEK_MODEL };
}

/** How hard DeepSeek thinks first; other servers don't take these fields. */
export type Effort = "off" | "low" | "high";

function effortFields(cfg: ModelConfig, effort: Effort): Record<string, unknown> {
  if (!cfg.model.startsWith("deepseek")) return {};
  return effort === "off"
    ? { thinking: { type: "disabled" } }
    : { thinking: { type: "enabled" }, reasoning_effort: effort };
}

/** The one place that talks to the model. */
export function postChat(
  cfg: ModelConfig,
  body: Record<string, unknown>,
  effort: Effort,
  signal: AbortSignal,
): Promise<Response> {
  return fetch(`${cfg.url.replace(/\/$/, "")}/chat/completions`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(cfg.key ? { authorization: `Bearer ${cfg.key}` } : {}),
    },
    body: JSON.stringify({ model: cfg.model, ...effortFields(cfg, effort), ...body }),
    signal,
  });
}

/** Longest silence allowed in a streamed reply, thinking included. */
const SILENCE_MS = 30000;

/** The answer from a streamed reply, without the thinking before it. */
export async function readStream(body: ReadableStream<Uint8Array>): Promise<string> {
  const decoder = new TextDecoder();
  const reader = body.getReader();
  let pending = "";
  let answer = "";
  let done = false;
  const take = (line: string): void => {
    if (!line.startsWith("data:")) return;
    const data = line.slice(5).trim();
    if (data === "[DONE]") {
      done = true;
      return;
    }
    const part = JSON.parse(data) as {
      choices?: { delta?: { content?: string | null }; finish_reason?: string | null }[];
      error?: { message?: string };
    };
    if (part.error) throw new Error(part.error.message ?? "the model stopped with an error");
    answer += part.choices?.[0]?.delta?.content ?? "";
    if (part.choices?.[0]?.finish_reason) done = true;
  };
  for (;;) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const silence = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("the model went quiet")), SILENCE_MS);
    });
    try {
      const chunk = await Promise.race([reader.read(), silence]);
      if (chunk.done) break;
      pending += decoder.decode(chunk.value, { stream: true });
    } catch (err) {
      void reader.cancel().catch(() => undefined);
      throw err;
    } finally {
      clearTimeout(timer);
    }
    const lines = pending.split("\n");
    pending = lines.pop() ?? "";
    lines.forEach(take);
  }
  take(pending);
  if (!done) throw new Error("the reply was cut off");
  return answer;
}

/**
 * Ask for a JSON object.
 *
 * `stream` reads the reply as it is written. Long answers need it: the local
 * route gives up on an unstreamed one after two minutes and starts again.
 *
 * @returns the reply text and its parsed object
 * @throws on HTTP errors, timeouts, aborts, and replies that aren't JSON
 */
export async function askJson(
  cfg: ModelConfig,
  system: string,
  user: string,
  opts: { effort: Effort; timeoutMs: number; signal?: AbortSignal; stream?: boolean },
): Promise<{ content: string; json: Record<string, unknown> }> {
  const timeout = AbortSignal.timeout(opts.timeoutMs);
  const res = await postChat(
    cfg,
    {
      messages: [
        { role: "system", content: system },
        { role: "user", content: user },
      ],
      response_format: { type: "json_object" },
      ...(opts.stream ? { stream: true } : {}),
    },
    opts.effort,
    opts.signal ? AbortSignal.any([timeout, opts.signal]) : timeout,
  );
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  let content: string;
  if (res.body && res.headers.get("content-type")?.includes("event-stream")) {
    content = await readStream(res.body);
  } else {
    const reply = (await res.json()) as { choices?: { message?: { content?: string } }[] };
    content = reply.choices?.[0]?.message?.content ?? "";
  }
  const json: unknown = JSON.parse(
    content
      .replace(/^```(?:json)?/m, "")
      .replace(/```$/m, "")
      .trim(),
  );
  if (typeof json !== "object" || json === null) throw new Error("reply is not a JSON object");
  return { content, json: json as Record<string, unknown> };
}

/** Postings are a few thousand characters; this only stops a runaway page. */
export const POSTING_LIMIT = 40000;

/** The model's order over the real list: unknown items dropped, missing ones kept at the end. */
export function reorderSkills(skills: string[], order: unknown): string[] {
  if (!Array.isArray(order)) return [];
  const picked = order.filter((s): s is string => skills.includes(s as string));
  return picked.length === 0 ? [] : [...new Set([...picked, ...skills])];
}
