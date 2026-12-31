import { readFileSync } from "node:fs";
import { appendFile } from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import {
  CancelRequest,
  CancelResponse,
  CaptureRequest,
  CaptureResponse,
  ChangeRequest,
  ChatRequest,
  HealthResponse,
  JobReadRequest,
  LetterRequest,
  ResolveResponse,
  RewordResponse,
  SavedResponse,
  StatusRequest,
  StatusResponse,
} from "@jat/shared";
import { loadTrackerEnv, repoRoot, serverPort } from "./repo.js";

export { runProbe } from "./probe.js";
import {
  DuplicateApplication,
  addApplication,
  buildResumes,
  findByUrl,
  letterPdfPath,
  readApplicationStatus,
  parseFalsePositives,
  pushShare,
  readFalsePositives,
  readLetter,
  readSavedDescription,
  removeApplication,
  resumePdfPath,
  resumePicture,
  saveLetter,
  setApplicationStatus,
  writeFalsePositives,
  readPrep,
} from "@jat/core";
import type { BuildReport } from "@jat/core";
import { autoDraftEnabled } from "./draft.js";
import { chat, readChat } from "./chat.js";
import { changeResume, editOptions, rewordOptions } from "./edit.js";
import { modelConfigFromEnv } from "./model.js";
import { readJob } from "./read.js";
import { tailorResume } from "./tailor.js";

const BODY_LIMIT = 2 * 1024 * 1024;

/**
 * Live capture stages for the popup's progress poll. Entries are deleted
 * when their capture finishes; stale ones (crashed client) age out on read.
 */
const progress = new Map<string, { stage: string; at: number }>();
/** In-flight model runs by clientId, or "turn:ai" for the chat, so POST /api/cancel can kill them. */
const runs = new Map<string, AbortController>();
const PROGRESS_TTL_MS = 10 * 60 * 1000;

/**
 * Idle auto-shutdown so a forgotten server doesn't sit forever. The timer
 * resets on every request and never fires mid-capture (in-flight requests,
 * model runs, and fresh progress stages all defer it). `0` disables it.
 */
export const DEFAULT_IDLE_TIMEOUT_MS = 3 * 60 * 60 * 1000;

export function idleTimeoutMs(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env.JAT_IDLE_TIMEOUT_MS;
  if (raw === undefined) return DEFAULT_IDLE_TIMEOUT_MS;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) return DEFAULT_IDLE_TIMEOUT_MS;
  return n;
}

function formatIdle(ms: number): string {
  if (ms <= 0) return "off";
  if (ms % 3600000 === 0) return `${ms / 3600000}h`;
  if (ms % 60000 === 0) return `${ms / 60000}m`;
  return `${Math.round(ms / 1000)}s`;
}

/** Keep the public progress page current; the tracker change already stands. */
function shareInBackground(root: string): void {
  pushShare(root).catch((err: unknown) => {
    console.error("progress page not updated:", err instanceof Error ? err.message : err);
  });
}

function setStage(clientId: string | undefined, stage: string): void {
  if (!clientId) return;
  progress.set(clientId, { stage, at: Date.now() });
}

function takeStage(clientId: string | undefined): void {
  if (!clientId) return;
  progress.delete(clientId);
}

function readStage(clientId: unknown): string | null {
  if (typeof clientId !== "string" || !clientId) return null;
  const now = Date.now();
  for (const [k, v] of progress) {
    if (now - v.at > PROGRESS_TTL_MS) progress.delete(k);
  }
  return progress.get(clientId)?.stage ?? null;
}

function readBody(req: http.IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (c: Buffer) => {
      size += c.length;
      if (size > BODY_LIMIT) {
        req.destroy();
        reject(new Error("body too large"));
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

function json(res: http.ServerResponse, status: number, value: unknown): void {
  // Single-user localhost service: allow the popup (or any local page) to call it.
  res.writeHead(status, {
    "content-type": "application/json",
    "access-control-allow-origin": "*",
    "access-control-allow-methods": "GET, POST, OPTIONS",
    "access-control-allow-headers": "content-type",
  });
  res.end(JSON.stringify(value));
}

/**
 * The resume and notes carry private details, so unlike {@link json} no web
 * page may read them: no CORS header (the extension's host permission needs
 * none), and nothing for a name that merely points at this machine.
 */
function sendPrivate(
  res: http.ServerResponse,
  type: string,
  body: string | Buffer,
  file?: string,
): void {
  res.writeHead(200, {
    "content-type": type,
    // The name an employer sees when it is saved from the viewer.
    ...(file ? { "content-disposition": `inline; filename="${path.basename(file)}"` } : {}),
    "cache-control": "no-store",
    "cross-origin-resource-policy": "same-origin",
    "x-content-type-options": "nosniff",
  });
  res.end(body);
}

/** Not a name that merely points at this machine. */
function isLocal(req: http.IncomingMessage): boolean {
  return /^(127\.0\.0\.1|localhost)(:\d+)?$/.test(req.headers.host ?? "");
}

function sendPicture(res: http.ServerResponse, pdf: string): void {
  try {
    sendPrivate(res, "image/png", resumePicture(pdf));
  } catch (err) {
    json(res, 500, { error: err instanceof Error ? err.message : String(err) });
  }
}

/** These change or read private files, so only the extension may ask. */
const EXTENSION_ONLY = ["/api/change", "/api/reword", "/api/letter", "/api/chat"];

function serveSaved(root: string, req: http.IncomingMessage, res: http.ServerResponse): void {
  const url = new URL(req.url ?? "", "http://127.0.0.1");
  const folder = StatusRequest.shape.folder.safeParse(url.searchParams.get("folder"));
  if (!isLocal(req) || !folder.success) {
    json(res, 400, { error: "invalid folder" });
    return;
  }
  const pdf = resumePdfPath(root, folder.data);
  const letter = letterPdfPath(root, folder.data);
  if (url.pathname === "/api/saved") {
    const saved: SavedResponse = {
      resume: pdf !== null,
    };
    sendPrivate(res, "application/json", JSON.stringify(saved));
  } else if (url.pathname === "/api/saved/letter" || url.pathname === "/api/saved/chat") {
    try {
      const read = url.pathname.endsWith("chat") ? readChat : readLetter;
      sendPrivate(res, "application/json", JSON.stringify(read(root, folder.data)));
    } catch (err) {
      json(res, 409, { error: err instanceof Error ? err.message : String(err) });
    }
  } else if (letter && url.pathname === "/api/saved/letter.pdf") {
    sendPrivate(res, "application/pdf", readFileSync(letter), letter);
  } else if (letter && url.pathname === "/api/saved/letter.png") {
    sendPicture(res, letter);
  } else if (pdf && url.pathname === "/api/saved/prep") {
    try {
      sendPrivate(res, "application/json", JSON.stringify({ guide: readPrep(root, folder.data) }));
    } catch {
      json(res, 404, { error: "No interview guide for this application." });
    }
  } else if (pdf && url.pathname === "/api/saved/edit") {
    try {
      sendPrivate(res, "application/json", JSON.stringify(editOptions(root, folder.data)));
    } catch (err) {
      json(res, 409, { error: err instanceof Error ? err.message : String(err) });
    }
  } else if (pdf && url.pathname === "/api/saved/resume.pdf") {
    sendPrivate(res, "application/pdf", readFileSync(pdf), pdf);
  } else if (pdf && url.pathname === "/api/saved/resume.png") {
    sendPicture(res, pdf);
  } else {
    json(res, 404, { error: "not found" });
  }
}

/**
 * Starts the capture service on loopback only (never exposed to the LAN).
 *
 * Routes: `GET /health`, `POST /api/capture` (Zod-validated),
 * `GET /api/progress?client=` (live capture stages),
 * `POST /api/cancel` (kill a running capture by clientId), `OPTIONS`
 * preflight, plus resolve/status. A capture scaffolds via `@jat/core`
 * (the same code `ja` runs), tailors the resume, and answers once it is
 * built; notes follow in the background. Failures surface as 400 (bad
 * payload) or 500 (nothing saved).
 */
export function startServer(
  opts: {
    port?: number;
    root?: string;
    idleTimeoutMs?: number;
    onIdleShutdown?: () => void;
  } = {},
): http.Server {
  const root = opts.root ?? repoRoot();
  // The real server runs as `bun src/index.ts` (import.meta.main); library
  // callers (tests, embedders) opt in by passing idleTimeoutMs explicitly,
  // so an armed timer can never surprise them.
  const idleMs = opts.idleTimeoutMs ?? (import.meta.main ? idleTimeoutMs() : 0);
  let inFlight = 0;
  let idleTimer: ReturnType<typeof setTimeout> | undefined;
  function armIdle(): void {
    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = undefined;
    if (idleMs <= 0) return;
    idleTimer = setTimeout(onIdle, idleMs);
  }
  function onIdle(): void {
    idleTimer = undefined;
    // Never die mid-capture: an open request, a registered model run, or
    // a fresh progress stage means someone is still working.
    if (inFlight > 0 || runs.size > 0) {
      armIdle();
      return;
    }
    const now = Date.now();
    let fresh = false;
    for (const [k, v] of progress) {
      if (now - v.at > PROGRESS_TTL_MS) progress.delete(k);
      else fresh = true;
    }
    if (fresh) {
      armIdle();
      return;
    }
    console.log(`job capture server idle for ${formatIdle(idleMs)} — shutting down`);
    try {
      server.close();
    } finally {
      opts.onIdleShutdown?.();
    }
  }
  const server = http.createServer((req, res) => {
    armIdle();
    inFlight += 1;
    res.on("close", () => {
      inFlight -= 1;
    });
    void (async () => {
      if (req.method === "OPTIONS") {
        json(res, 204, null);
        return;
      }
      if (req.method === "GET" && req.url === "/health") {
        json(res, 200, HealthResponse.parse({ ok: true, root }));
        return;
      }
      if (req.method === "GET" && req.url?.startsWith("/api/resolve")) {
        const u = new URL(req.url, "http://127.0.0.1").searchParams.get("url") ?? "";
        const folder = findByUrl(root, u);
        json(
          res,
          200,
          ResolveResponse.parse({
            folder,
            description: folder ? readSavedDescription(root, folder) : null,
            status: folder ? readApplicationStatus(root, folder) : null,
          }),
        );
        return;
      }
      if (req.method === "GET" && req.url?.startsWith("/api/saved")) {
        serveSaved(root, req, res);
        return;
      }
      if (req.method === "POST" && EXTENSION_ONLY.includes(req.url ?? "")) {
        if (!isLocal(req) || !req.headers.origin?.startsWith("chrome-extension://")) {
          json(res, 403, { error: "not allowed" });
          return;
        }
        try {
          const body: unknown = JSON.parse(await readBody(req));
          const gone = new AbortController();
          res.on("close", () => gone.abort());
          if (req.url === "/api/letter") {
            const { folder, ...words } = LetterRequest.parse(body);
            sendPrivate(res, "application/json", JSON.stringify(saveLetter(root, folder, words)));
            return;
          }
          if (req.url === "/api/chat") {
            const request = ChatRequest.parse(body);
            // Bun doesn't say when a waiting client leaves, so Stop comes
            // through POST /api/cancel, as it does for a capture.
            const id = `${request.turn}:${request.ai}`;
            runs.set(id, gone);
            try {
              const answer = await chat(root, request, gone.signal);
              sendPrivate(res, "application/json", JSON.stringify(answer));
            } finally {
              runs.delete(id);
            }
            return;
          }
          const change = ChangeRequest.parse(body);
          if (req.url === "/api/change") {
            await changeResume(root, change);
            shareInBackground(root);
            sendPrivate(res, "application/json", "{}");
            return;
          }
          const options = await rewordOptions(root, change.folder, change.part, gone.signal);
          sendPrivate(res, "application/json", JSON.stringify(RewordResponse.parse({ options })));
        } catch (err) {
          json(res, 409, { error: err instanceof Error ? err.message : String(err) });
        }
        return;
      }
      if (req.method === "POST" && req.url === "/api/status") {
        let body: unknown;
        try {
          body = JSON.parse(await readBody(req));
        } catch {
          json(res, 400, { error: "invalid JSON body" });
          return;
        }
        const parsed = StatusRequest.safeParse(body);
        if (!parsed.success) {
          json(res, 400, { error: "invalid status change", issues: parsed.error.issues });
          return;
        }
        try {
          setApplicationStatus(root, parsed.data.folder, parsed.data.status);
        } catch (err) {
          json(res, 500, { error: err instanceof Error ? err.message : String(err) });
          return;
        }
        shareInBackground(root);
        json(res, 200, StatusResponse.parse(parsed.data));
        return;
      }
      if (req.method === "POST" && req.url === "/api/read") {
        let body: unknown;
        try {
          body = JSON.parse(await readBody(req));
        } catch {
          json(res, 400, { error: "invalid JSON body" });
          return;
        }
        const parsed = JobReadRequest.safeParse(body);
        if (!parsed.success) {
          json(res, 400, { error: "invalid read request", issues: parsed.error.issues });
          return;
        }
        json(res, 200, await readJob(parsed.data));
        return;
      }
      if (req.method === "GET" && req.url === "/api/ignore") {
        json(res, 200, readFalsePositives(root));
        return;
      }
      if (req.method === "POST" && req.url === "/api/ignore") {
        let body: unknown;
        try {
          body = JSON.parse(await readBody(req));
        } catch {
          json(res, 400, { error: "invalid JSON body" });
          return;
        }
        const parsed = parseFalsePositives(body);
        if (!parsed) {
          json(res, 400, { error: "invalid false positives" });
          return;
        }
        try {
          writeFalsePositives(root, parsed);
        } catch (err) {
          json(res, 500, { error: err instanceof Error ? err.message : String(err) });
          return;
        }
        json(res, 200, readFalsePositives(root));
        return;
      }
      if (req.method === "GET" && req.url?.startsWith("/api/progress")) {
        const client = new URL(req.url, "http://127.0.0.1").searchParams.get("client");
        const stage = readStage(client);
        if (!stage) {
          json(res, 404, { error: "unknown capture" });
          return;
        }
        json(res, 200, { stage });
        return;
      }
      if (req.method === "POST" && req.url === "/api/cancel") {
        let body: unknown;
        try {
          body = JSON.parse(await readBody(req));
        } catch {
          json(res, 400, { error: "invalid JSON body" });
          return;
        }
        const parsed = CancelRequest.safeParse(body);
        if (!parsed.success) {
          json(res, 400, { error: "invalid cancel", issues: parsed.error.issues });
          return;
        }
        // Aborting resolves the run as cancelled; the capture handler's
        // atomic-save rollback then removes the folder, so cancel leaves
        // nothing behind. Unknown client means the run already finished
        // (or never existed) — say so instead of claiming the kill.
        const run = runs.get(parsed.data.clientId);
        if (!run) {
          json(res, 404, { error: "unknown capture" });
          return;
        }
        run.abort();
        json(res, 200, CancelResponse.parse({ cancelled: true }));
        return;
      }
      if (req.method === "POST" && req.url === "/api/capture") {
        let body: unknown;
        try {
          body = JSON.parse(await readBody(req));
        } catch {
          json(res, 400, { error: "invalid JSON body" });
          return;
        }
        const parsed = CaptureRequest.safeParse(body);
        if (!parsed.success) {
          json(res, 400, { error: "invalid capture", issues: parsed.error.issues });
          return;
        }
        const clientId = parsed.data.clientId;
        try {
          setStage(clientId, "scaffold");
          const { folder } = addApplication(root, parsed.data);
          try {
            const { track, region, company, role, description } = parsed.data;
            let build: BuildReport;
            if (autoDraftEnabled() && modelConfigFromEnv()) {
              setStage(clientId, "model");
              // Registered for POST /api/cancel.
              const run = new AbortController();
              if (clientId) runs.set(clientId, run);
              try {
                const made = await tailorResume(
                  { root, folder, track, region, company, role, description },
                  { signal: run.signal },
                );
                build = made.build;
                if (!build.ok) throw new Error(build.lines.join(" ").trim());
              } catch (err) {
                // All or nothing: a save without its tailored resume leaves no
                // folder and no tracker row, so the next try starts clean.
                try {
                  removeApplication(root, folder);
                } catch (undo) {
                  console.error(`rollback failed for ${folder}:`, undo);
                }
                const reason = run.signal.aborted
                  ? "cancelled by user"
                  : err instanceof Error
                    ? err.message
                    : String(err);
                takeStage(clientId);
                json(res, 500, {
                  error: `tailoring failed — ${reason.slice(0, 200)}; nothing saved`,
                });
                return;
              } finally {
                if (clientId) runs.delete(clientId);
              }
            } else {
              setStage(clientId, "build");
              build = buildResumes(root, [folder]);
            }
            shareInBackground(root);
            takeStage(clientId);
            json(
              res,
              200,
              CaptureResponse.parse({
                folder,
                buildOk: build.ok,
                buildOutput: build.lines.join("\n"),
              }),
            );
          } catch (err) {
            takeStage(clientId);
            throw err;
          }
        } catch (err) {
          // Same date/company/role as a tracked application: point at it
          // instead of failing — the popup shows its saved state.
          if (err instanceof DuplicateApplication) {
            json(res, 409, { error: err.message, folder: err.folder });
          } else {
            json(res, 500, { error: String(err) });
          }
        }
        return;
      }
      json(res, 404, { error: "not found" });
    })();
  });
  const port = opts.port ?? serverPort();
  server.listen(port, "127.0.0.1");
  armIdle();
  server.on("listening", () => {
    const addr = server.address();
    const actual = typeof addr === "object" && addr ? addr.port : port;
    console.log(
      `job capture server on http://127.0.0.1:${actual} (root ${root}) (idle-shutdown ${formatIdle(idleMs)})`,
    );
  });
  return server;
}

if (import.meta.main) {
  loadTrackerEnv();
  startServer({ onIdleShutdown: () => process.exit(0) });
}
