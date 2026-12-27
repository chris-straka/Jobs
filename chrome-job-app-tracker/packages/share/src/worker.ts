import { ResumeId, ShareSnapshot } from "@jat/shared";
import { renderMessage, renderProgress } from "./page.js";

const KEY = "latest";
const RESUME_PREFIX = "resume:";
const BODY_LIMIT = 2 * 1024 * 1024;
const TIME_ZONE = "America/Edmonton";

export interface Env {
  SNAPSHOTS: {
    get(key: string): Promise<string | null>;
    get(key: string, type: "arrayBuffer"): Promise<ArrayBuffer | null>;
    put(key: string, v: string | ArrayBuffer): Promise<void>;
    delete(key: string): Promise<void>;
    list(opts: { prefix: string; cursor?: string }): Promise<{
      keys: { name: string }[];
      list_complete: boolean;
      cursor?: string;
    }>;
  };
  /** Held by `ja`; replaces the snapshot. */
  PUSH_TOKEN?: string;
}

const HEADERS = {
  "cache-control": "no-store",
  "referrer-policy": "no-referrer",
  "x-content-type-options": "nosniff",
  "x-robots-tag": "noindex, nofollow",
  "content-security-policy":
    "default-src 'none'; img-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
};

function html(body: string, status = 200): Response {
  return new Response(body, {
    status,
    headers: { ...HEADERS, "content-type": "text/html; charset=utf-8" },
  });
}

function json(status: number, body: unknown): Response {
  return Response.json(body, { status, headers: HEADERS });
}

async function sha256(data: ArrayBuffer | Uint8Array<ArrayBuffer>): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", data));
}

/** Compares digests, so timing says nothing about the secret. Unset fails closed. */
async function matches(given: string, secret: string | undefined): Promise<boolean> {
  if (!secret) return false;
  const digest = (s: string) => sha256(new TextEncoder().encode(s));
  const [a, b] = await Promise.all([digest(given), digest(secret)]);
  return a.reduce((diff, byte, i) => diff | (byte ^ b[i]), 0) === 0;
}

const dayIn = (d: Date): string =>
  new Intl.DateTimeFormat("en-CA", {
    timeZone: TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(d);

async function storedResumes(env: Env): Promise<string[]> {
  const ids: string[] = [];
  let cursor: string | undefined;
  do {
    const page = await env.SNAPSHOTS.list({ prefix: RESUME_PREFIX, cursor });
    ids.push(...page.keys.map((k) => k.name.slice(RESUME_PREFIX.length)));
    cursor = page.list_complete ? undefined : page.cursor;
  } while (cursor);
  return ids;
}

/** Stores the snapshot, drops resumes it no longer links to, and asks for new ones. */
async function receiveSnapshot(req: Request, env: Env): Promise<Response> {
  const text = await req.text();
  if (text.length > BODY_LIMIT) return json(413, { error: "too large" });
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return json(400, { error: "invalid JSON" });
  }
  const parsed = ShareSnapshot.safeParse(body);
  if (!parsed.success) return json(400, { error: "invalid snapshot" });
  await env.SNAPSHOTS.put(KEY, JSON.stringify(parsed.data));
  const wanted = new Set(parsed.data.apps.flatMap((a) => a.resume ?? []));
  const stored = new Set(await storedResumes(env));
  for (const id of stored) {
    if (!wanted.has(id)) await env.SNAPSHOTS.delete(RESUME_PREFIX + id);
  }
  return json(200, { ok: true, missing: [...wanted].filter((id) => !stored.has(id)) });
}

async function receiveResume(req: Request, env: Env, id: string): Promise<Response> {
  const pdf = await req.arrayBuffer();
  if (pdf.byteLength > BODY_LIMIT) return json(413, { error: "too large" });
  const isPdf = new TextDecoder().decode(pdf.slice(0, 5)) === "%PDF-";
  const hash = [...(await sha256(pdf))].map((b) => b.toString(16).padStart(2, "0")).join("");
  if (!isPdf || hash !== id) return json(400, { error: "invalid resume" });
  await env.SNAPSHOTS.put(RESUME_PREFIX + id, pdf);
  return json(200, { ok: true });
}

async function receive(req: Request, env: Env, pathname: string): Promise<Response> {
  const token = (req.headers.get("authorization") ?? "").replace(/^Bearer /, "");
  if (!(await matches(token, env.PUSH_TOKEN))) return json(401, { error: "unauthorized" });
  if (pathname === "/api/snapshot") return receiveSnapshot(req, env);
  const id = ResumeId.safeParse(pathname.replace("/api/resume/", ""));
  return id.success ? receiveResume(req, env, id.data) : json(404, { error: "not found" });
}

async function showResume(env: Env, id: string): Promise<Response | null> {
  const pdf = await env.SNAPSHOTS.get(RESUME_PREFIX + id, "arrayBuffer");
  if (!pdf) return null;
  // The page's content policy would stop the browser's own PDF viewer.
  const headers: Record<string, string> = { ...HEADERS };
  delete headers["content-security-policy"];
  return new Response(pdf, {
    headers: {
      ...headers,
      "content-type": "application/pdf",
      "content-disposition": 'inline; filename="resume.pdf"',
    },
  });
}

async function show(env: Env): Promise<Response> {
  const stored = await env.SNAPSHOTS.get(KEY);
  if (!stored) {
    return html(renderMessage("The job hunt", "Nothing here yet. Check back soon."));
  }
  const snapshot = ShareSnapshot.parse(JSON.parse(stored));
  return html(renderProgress(snapshot, dayIn(new Date()), dayIn(new Date(snapshot.updated))));
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const { pathname } = new URL(req.url);
    if (pathname.startsWith("/api/") && req.method === "PUT") return receive(req, env, pathname);
    if (pathname === "/robots.txt") {
      return new Response("User-agent: *\nDisallow: /\n", { headers: HEADERS });
    }
    if (req.method !== "GET" && req.method !== "HEAD") return json(405, { error: "not allowed" });

    if (pathname === "/") return show(env);
    const id = /^\/resume\/([0-9a-f]{64})\.pdf$/.exec(pathname)?.[1];
    const resume = id ? await showResume(env, id) : null;
    if (resume) return resume;
    return new Response(null, { status: 303, headers: { ...HEADERS, location: "/" } });
  },
};
