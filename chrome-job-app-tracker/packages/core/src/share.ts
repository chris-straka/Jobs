import { createHash } from "node:crypto";
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { AppStatus, Region, type ShareApp, type ShareSnapshot } from "@jat/shared";
import { z } from "zod";
import { parseCsv } from "./csv.js";

const LOG_FILE = path.join(".jat", "status-log.jsonl");
const CONFIG_FILE = path.join(".jat", "share.json");
/** The resume without its header, written by every build. */
export const SHARED_RESUME = "shared-resume.pdf";
/** That copy as it was when the application went out. Later builds leave it alone. */
const APPLIED_RESUME = "shared-resume-applied.pdf";
const PUSH_TIMEOUT_MS = 8000;

const LogEntry = z.object({
  at: z.string().datetime(),
  folder: z.string(),
  from: z.string(),
  to: AppStatus,
});
type LogEntry = z.infer<typeof LogEntry>;

/** `.jat/share.json`, written by packages/share/deploy.sh. Holds a secret. */
const ShareConfig = z.object({
  url: z.string().url(),
  pushToken: z.string().min(32),
});
type ShareConfig = z.infer<typeof ShareConfig>;

/**
 * Remember when a status changed. The tracker keeps only the current status,
 * so without this a rejection would erase the interview that came before it.
 */
export function logStatusChange(root: string, folder: string, from: string, to: AppStatus): void {
  if (from === to) return;
  mkdirSync(path.join(root, ".jat"), { recursive: true });
  const entry: LogEntry = { at: new Date().toISOString(), folder, from, to };
  appendFileSync(path.join(root, LOG_FILE), `${JSON.stringify(entry)}\n`);
}

/**
 * Keep the header-free resume an application went out with. Back to draft
 * drops it, so applying again keeps the new one.
 */
export function keepAppliedResume(root: string, folder: string, status: AppStatus): void {
  const kept = path.join(root, folder, APPLIED_RESUME);
  if (status === "draft") {
    rmSync(kept, { force: true });
    return;
  }
  if (status === "rejected" || status === "withdrawn" || existsSync(kept)) return;
  const built = path.join(root, folder, SHARED_RESUME);
  if (existsSync(built)) copyFileSync(built, kept);
}

function readAppliedResume(root: string, folder: string): { id: string; pdf: Buffer } | null {
  const file = path.join(root, folder, APPLIED_RESUME);
  if (!existsSync(file)) return null;
  const pdf = readFileSync(file);
  return { id: createHash("sha256").update(pdf).digest("hex"), pdf };
}

function readStatusLog(root: string): LogEntry[] {
  const file = path.join(root, LOG_FILE);
  if (!existsSync(file)) return [];
  const out: LogEntry[] = [];
  for (const line of readFileSync(file, "utf8").split("\n")) {
    if (!line.trim()) continue;
    try {
      const parsed = LogEntry.safeParse(JSON.parse(line));
      if (parsed.success) out.push(parsed.data);
    } catch {
      // A half-written line loses one date, not the page.
    }
  }
  return out;
}

/** Calendar day on this machine, not UTC: an evening change stays on its day. */
function localDay(iso: string): string {
  const d = new Date(iso);
  const two = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
}

const STEPS = ["applied", "interviewing", "offer"] as const;
type Reached = Pick<ShareApp, (typeof STEPS)[number] | "closed">;

const ResumesWanted = z.object({ missing: z.array(z.string()) });

/** Replay one application's changes. Moving back a step undoes the later ones. */
function replay(entries: LogEntry[]): Reached {
  const reached: Reached = { applied: null, interviewing: null, offer: null, closed: null };
  for (const e of entries) {
    const day = localDay(e.at);
    if (e.to === "rejected" || e.to === "withdrawn") {
      reached.closed = day;
      continue;
    }
    reached.closed = null;
    const at = e.to === "draft" ? -1 : STEPS.indexOf(e.to);
    STEPS.forEach((step, i) => {
      if (i > at) reached[step] = null;
      else if (i === at) reached[step] ??= day;
    });
  }
  return reached;
}

/** The snapshot plus the PDFs it links to, by id. */
interface Share {
  snapshot: ShareSnapshot;
  resumes: Map<string, Buffer>;
}

/**
 * What the public progress page shows. Applications withdrawn before they were ever
 * sent are left out: they were ideas, not applications.
 */
export function buildShare(root: string, now = new Date()): Share {
  const csv = path.join(root, "applications.csv");
  const rows = existsSync(csv) ? parseCsv(readFileSync(csv, "utf8")).rows : [];
  const log = readStatusLog(root);
  const apps: ShareApp[] = [];
  const resumes = new Map<string, Buffer>();
  for (const row of rows) {
    const stage = AppStatus.parse(row.status);
    const reached = replay(log.filter((e) => e.folder === row.folder));
    // Rows older than the log: a sent application counts from the day it was saved.
    if (stage !== "draft" && stage !== "withdrawn") reached.applied ??= row.date;
    if (reached.interviewing || reached.offer) reached.applied ??= row.date;
    if (stage === "withdrawn" && !reached.applied) continue;
    const resume = reached.applied ? readAppliedResume(root, row.folder) : null;
    if (resume) resumes.set(resume.id, resume.pdf);
    apps.push({
      company: row.company,
      role: row.role,
      region: Region.parse(row.region),
      stage,
      saved: row.date,
      ...reached,
      resume: resume?.id ?? null,
    });
  }
  return { snapshot: { updated: now.toISOString(), apps }, resumes };
}

function readShareConfig(root: string): ShareConfig | null {
  const file = path.join(root, CONFIG_FILE);
  if (!existsSync(file)) return null;
  return ShareConfig.parse(JSON.parse(readFileSync(file, "utf8")));
}

export type PushResult = { state: "off" } | { state: "sent"; apps: number; url: string };

/**
 * Send the current snapshot to the progress page. "off" until it is deployed.
 *
 * @throws when the page can't be reached or refuses the update
 */
export async function pushShare(root: string): Promise<PushResult> {
  const config = readShareConfig(root);
  if (!config) return { state: "off" };
  const { snapshot, resumes } = buildShare(root);
  const put = async (
    pathname: string,
    type: string,
    body: string | Uint8Array<ArrayBuffer>,
  ): Promise<Response> => {
    const res = await fetch(new URL(pathname, config.url), {
      method: "PUT",
      redirect: "error",
      headers: { authorization: `Bearer ${config.pushToken}`, "content-type": type },
      body,
      signal: AbortSignal.timeout(PUSH_TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`${config.url} answered ${res.status}`);
    return res;
  };
  // The page answers with the resumes it doesn't have yet.
  const answer = await put("/api/snapshot", "application/json", JSON.stringify(snapshot));
  const { missing } = ResumesWanted.parse(await answer.json());
  for (const id of missing) {
    const pdf = resumes.get(id);
    if (pdf) await put(`/api/resume/${id}`, "application/pdf", new Uint8Array(pdf));
  }
  return { state: "sent", apps: snapshot.apps.length, url: config.url };
}
