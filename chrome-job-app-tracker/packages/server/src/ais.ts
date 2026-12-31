import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { withToolPath } from "@jat/core";
import type { AiId } from "@jat/shared";
import { askJson, modelConfigFromEnv } from "./model.js";

const TIMEOUT_MS = 120000;
/** How long an AI that failed is passed over, so a used-up plan costs one wait. */
const REST_MS = 15 * 60 * 1000;

/**
 * The prompt holds a web page's text, which could carry instructions. So each
 * command-line AI runs with its tools off, in an empty folder, and gets the
 * prompt on stdin, where other programs can't list it.
 */
let emptyDir: string | undefined;

/** Command Code has no tools-off switch, only these rules in the folder it runs in. */
const COMMAND_CODE_SETTINGS = {
  artifacts: false,
  permissions: {
    deny: ["WebFetch", "WebSearch", "Bash", "Read", "Write", "Edit", "SendMessage", "mcp__*"],
  },
};

function workDir(): string {
  if (!emptyDir) {
    const dir = mkdtempSync(path.join(tmpdir(), "jat-ai-"));
    mkdirSync(path.join(dir, ".commandcode"));
    writeFileSync(
      path.join(dir, ".commandcode", "settings.json"),
      JSON.stringify(COMMAND_CODE_SETTINGS),
    );
    emptyDir = dir;
  }
  return emptyDir;
}

function run(cmd: string, args: string[], input: string, signal: AbortSignal): Promise<string> {
  const cwd = workDir();
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { cwd, env: withToolPath(), signal });
    let out = "";
    let err = "";
    child.stdout.setEncoding("utf8").on("data", (s: string) => (out += s));
    child.stderr.setEncoding("utf8").on("data", (s: string) => (err += s));
    child.stdin.on("error", () => undefined); // it quit early; "close" says why
    child.on("error", (e: NodeJS.ErrnoException) =>
      reject(e.code === "ENOENT" ? new Error(`${cmd} isn't installed on this Mac.`) : e),
    );
    child.on("close", (code) => {
      const said = out.trim();
      // Some report a used-up plan as if it were the answer.
      const refused = !said || (said.length < 300 && !said.includes("{") && /limit/i.test(said));
      if (code === 0 && !refused) resolve(out);
      else
        reject(new Error((err.trim() || said).split("\n").at(-1)?.slice(0, 200) || "No answer."));
    });
    child.stdin.end(input);
  });
}

const CODEX_OFF = [
  "shell_tool",
  "unified_exec",
  "apps",
  "plugins",
  "hooks",
  "browser_use",
  "browser_use_external",
  "in_app_browser",
  "computer_use",
  "image_generation",
  "view_image",
  "multi_agent",
  "tool_suggest",
].flatMap((f) => ["--disable", f]);

/** Named because Carbon, the usual default, can stall for minutes on a prompt this long. */
const GEMINI_MODEL = "gemini-4-neon-medium";

/** Google Search has no off switch here; what it is asked goes only to Google. */
const GEMINI_SETTINGS = JSON.stringify({
  permissions: {
    deny: ["read_file", "write_file", "command", "read_url", "execute_url", "mcp"].map(
      (tool) => `${tool}(*)`,
    ),
  },
});

type Ask = (system: string, user: string, signal: AbortSignal) => Promise<string>;

const asks: Record<AiId, Ask> = {
  claude: (system, user, signal) =>
    run(
      "claude",
      [
        ...["-p", "--restricted", "--strict-mcp-config", "--tools", ""],
        ...["--disable-slash-commands", "--no-session-persistence"],
        ...["--effort", "medium", "--system-prompt", system],
      ],
      user,
      signal,
    ),
  codex: (system, user, signal) =>
    run(
      "codex",
      [
        ...["exec", "--ephemeral", "--skip-git-repo-check", "-s", "read-only"],
        ...["--ignore-user-config", "--ignore-rules", "--no-subagents", "--no-read-memories"],
        ...["--web-search", "disabled", "--effort", "medium", ...CODEX_OFF, "-"],
      ],
      `${system}\n\n${user}`,
      signal,
    ),
  gemini: async (system, user, signal) => {
    const message = { role: "user", content: `${system}\n\n${user}` };
    const out = await run(
      "agy",
      [
        ...["--sandbox", "--disable-slash-commands", "--model", GEMINI_MODEL],
        ...["--settings", GEMINI_SETTINGS],
        ...["--input-format", "stream-json", "--output-format", "stream-json"],
      ],
      `${JSON.stringify({ event: "user", message })}\n`,
      signal,
    );
    for (const line of out.split("\n").reverse()) {
      if (!line.includes('"event":"result"')) continue;
      const { result } = JSON.parse(line) as { result: { response?: string; error?: string } };
      if (result.response) return result.response;
      throw new Error(result.error ?? "Gemini gave no answer.");
    }
    throw new Error("Gemini gave no answer.");
  },
  deepseek: async (system, user, signal) => {
    const cfg = modelConfigFromEnv();
    if (!cfg) throw new Error("DeepSeek is turned off in .env.");
    const opts = { effort: "high", timeoutMs: TIMEOUT_MS, signal, stream: true } as const;
    return (await askJson(cfg, system, user, opts)).content;
  },
};

/** What Command Code's GOAT plan has in place of each, best first. */
const FALLBACKS: Record<AiId, { model: string; name: string }[]> = {
  claude: [
    { model: "claude-sonnet-5-6", name: "Sonnet 5.6" },
    { model: "claude-haiku-5-5", name: "Haiku 5.5" },
  ],
  codex: [
    { model: "gpt-5.6-sol", name: "GPT-5.6 Sol" },
    { model: "gpt-6-luna", name: "GPT-6 Luna" },
  ],
  gemini: [
    { model: "google/gemini-helium", name: "Gemini Helium" },
    { model: "google/gemini-3.8-flash", name: "Gemini 3.8 Flash" },
  ],
  deepseek: [], // its own route already tries Command Code first
};

const viaCommandCode =
  (model: string): Ask =>
  (system, user, signal) =>
    run(
      "cmd",
      [
        ...["-p", "--model", model, "--permission-mode", "dont-ask", "--no-session"],
        ...["--safe-mode", "--no-skills", "--no-plugins"],
        ...["--no-auto-update", "--skip-onboarding"],
      ],
      `${system}\n\n${user}`,
      signal,
    );

const resting = new Map<string, number>();

/**
 * Asks the AI on its own plan, then the nearest models on Command Code.
 *
 * @returns the reply, and the stand-in's name when the AI itself didn't answer
 */
export async function askAi(
  ai: AiId,
  system: string,
  user: string,
  signal: AbortSignal,
): Promise<{ text: string; via?: string }> {
  const tries: { key: string; via?: string; ask: Ask }[] = [
    { key: ai, ask: asks[ai] },
    ...FALLBACKS[ai].map((f) => ({ key: f.model, via: f.name, ask: viaCommandCode(f.model) })),
  ];
  const awake = tries.filter((t) => (resting.get(t.key) ?? 0) < Date.now());
  let why = "";
  // All resting: try them anyway rather than refuse without asking.
  for (const { key, via, ask } of awake.length ? awake : tries) {
    const timeout = AbortSignal.timeout(TIMEOUT_MS);
    try {
      const text = await ask(system, user, AbortSignal.any([signal, timeout]));
      resting.delete(key);
      return { text, via };
    } catch (err) {
      signal.throwIfAborted();
      const reason = timeout.aborted
        ? "No answer in time."
        : err instanceof Error
          ? err.message
          : String(err);
      console.warn(`${key} didn't answer: ${reason}`);
      resting.set(key, Date.now() + REST_MS);
      why ||= reason;
    }
  }
  throw new Error(why);
}
