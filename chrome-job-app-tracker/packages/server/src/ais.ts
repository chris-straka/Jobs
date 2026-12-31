import { spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { withToolPath } from "@jat/core";
import type { AiId } from "@jat/shared";
import { askJson, modelConfigFromEnv } from "./model.js";

const TIMEOUT_MS = 150000;

/**
 * The prompt holds a web page's text, which could carry instructions. So each
 * command-line AI runs with its tools off, in an empty folder, and gets the
 * prompt on stdin, where other programs can't list it.
 */
let emptyDir: string | undefined;

function run(cmd: string, args: string[], input: string, signal: AbortSignal): Promise<string> {
  emptyDir ??= mkdtempSync(path.join(tmpdir(), "jat-ai-"));
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { cwd: emptyDir, env: withToolPath(), signal });
    let out = "";
    let err = "";
    child.stdout.setEncoding("utf8").on("data", (s: string) => (out += s));
    child.stderr.setEncoding("utf8").on("data", (s: string) => (err += s));
    child.stdin.on("error", () => undefined); // it quit early; "close" says why
    child.on("error", (e: NodeJS.ErrnoException) =>
      reject(e.code === "ENOENT" ? new Error(`${cmd} isn't installed on this Mac.`) : e),
    );
    child.on("close", (code) => {
      if (code === 0) resolve(out);
      else reject(new Error((err.trim() || out.trim()).split("\n").at(-1)?.slice(0, 200) || cmd));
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

export async function askAi(
  ai: AiId,
  system: string,
  user: string,
  signal: AbortSignal,
): Promise<string> {
  const timeout = AbortSignal.timeout(TIMEOUT_MS);
  try {
    return await asks[ai](system, user, AbortSignal.any([signal, timeout]));
  } catch (err) {
    if (timeout.aborted) throw new Error("No answer in time. Ask again.");
    throw err;
  }
}
