import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import http from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { addApplication } from "@jat/core";
import type { SavedResponse } from "@jat/shared";
import { repoRoot } from "./repo.js";
import { modelConfigFromEnv } from "./model.js";
import { startServer } from "./index.js";

const REAL_ROOT = repoRoot();
const JD =
  "Backend engineer. Kafka event streaming, Docker deployments, distributed systems, " +
  "Postgres, gRPC. ".repeat(10);

const fixtures: string[] = [];

// Model settings the suite must never inherit: the HTTP tests tailor
// with live config, and an unset URL means the real DeepSeek route.
const MODEL_KEYS = [
  "MODEL_API_URL",
  "MODEL_API_KEY",
  "MODEL_NAME",
  "JAT_AUTO_DRAFT",
  "JAT_IDLE_TIMEOUT_MS",
];
const savedEnv = new Map<string, string | undefined>();
beforeAll(() => {
  for (const k of MODEL_KEYS) {
    savedEnv.set(k, process.env[k]);
    delete process.env[k];
  }
  process.env.MODEL_API_URL = "";
});
afterAll(async () => {
  for (const k of MODEL_KEYS) {
    const v = savedEnv.get(k);
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  await Promise.all(fixtures.map((d) => rm(d, { recursive: true, force: true })));
});

async function listening(server: http.Server): Promise<string> {
  if (!server.listening) await new Promise((r) => server.once("listening", r));
  const addr = server.address();
  return `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`;
}

/** Temp repo: content + templates copied (Typst will not follow symlinks
 *  outside --root). No scripts needed — @jat/core operates in-process. */
async function mkFixture(): Promise<string> {
  const tmp = await mkdtemp(path.join(tmpdir(), "jat-"));
  fixtures.push(tmp);
  await mkdir(path.join(tmp, "applications"), { recursive: true });
  await cp(path.join(REAL_ROOT, "content"), path.join(tmp, "content"), { recursive: true });
  await cp(path.join(REAL_ROOT, "templates"), path.join(tmp, "templates"), { recursive: true });
  return tmp;
}

describe("model", () => {
  it("is turned off by an empty URL", () => {
    expect(modelConfigFromEnv({ MODEL_API_URL: "" })).toBeNull();
  });
});

describe("resolve + status", () => {
  it("moves status over HTTP", async () => {
    const tmp = await mkFixture();
    const { folder } = addApplication(tmp, {
      url: "https://example.com/jobs/100",
      company: "Acme",
      role: "Backend Engineer",
      track: "swe" as const,
      region: "uk" as const,
      description: JD,
    });
    const server = startServer({ port: 0, root: tmp });
    try {
      const addr = server.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      const base = `http://127.0.0.1:${port}`;
      const resolved = await (
        await fetch(`${base}/api/resolve?url=${encodeURIComponent("https://example.com/jobs/100")}`)
      ).json();
      expect(resolved).toEqual({ folder, description: JD.trim(), status: "draft" });
      const changed = await fetch(`${base}/api/status`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ folder, status: "applied" }),
      });
      expect(changed.status).toBe(200);
      expect(await changed.json()).toEqual({ folder, status: "applied" });
      const bad = await fetch(`${base}/api/status`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ folder: "../escape", status: "applied" }),
      });
      expect(bad.status).toBe(400);
    } finally {
      server.close();
    }
  }, 120000);

  describe("idle shutdown", () => {
    it("closes an idle server", async () => {
      const tmp = await mkFixture();
      let shut = false;
      const server = startServer({
        port: 0,
        root: tmp,
        idleTimeoutMs: 50,
        onIdleShutdown: () => {
          shut = true;
        },
      });
      try {
        const deadline = Date.now() + 5000;
        while (!shut && Date.now() < deadline) {
          await new Promise((r) => setTimeout(r, 25));
        }
        expect(shut).toBe(true);
        expect(server.listening).toBe(false);
      } finally {
        if (server.listening) server.close();
      }
    });
  });

  it("persists false positives round-trip normalized", async () => {
    const tmp = await mkFixture();
    const server = startServer({ port: 0, root: tmp });
    try {
      const addr = server.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      const base = `http://127.0.0.1:${port}`;
      expect(await (await fetch(`${base}/api/ignore`)).json()).toEqual({
        falsePositives: [],
      });
      const posted = await fetch(`${base}/api/ignore`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ falsePositives: ["B.com ", "b.com"] }),
      });
      expect(posted.status).toBe(200);
      expect(await posted.json()).toEqual({ falsePositives: ["b.com"] });
      const raw = await readFile(path.join(tmp, ".jat", "ignore.json"), "utf8");
      expect(JSON.parse(raw)).toEqual({ falsePositives: ["b.com"] });
      const legacy = await fetch(`${base}/api/ignore`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ fpReported: ["B.com "], fpHosts: ["C.com"] }),
      });
      expect(legacy.status).toBe(200);
      expect(await legacy.json()).toEqual({ falsePositives: ["b.com", "c.com"] });
      const bad = await fetch(`${base}/api/ignore`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ falsePositives: "nope" }),
      });
      expect(bad.status).toBe(400);
    } finally {
      server.close();
    }
  }, 120000);

  it("returns 409 with the folder on duplicate saves", async () => {
    const tmp = await mkFixture();
    const server = startServer({ port: 0, root: tmp });
    try {
      const addr = server.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      const base = `http://127.0.0.1:${port}`;
      const payload = {
        url: "https://example.com/jobs/100",
        company: "Acme",
        role: "Backend Engineer",
        track: "swe",
        region: "uk",
        description: JD,
      };
      const post = (): Promise<Response> =>
        fetch(`${base}/api/capture`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(payload),
        });
      const first = (await (await post()).json()) as { folder?: unknown };
      expect(typeof first.folder).toBe("string");
      const folder = first.folder as string;
      expect(folder).toMatch(/^applications\//);
      const secondRes = await post();
      expect(secondRes.status).toBe(409);
      const second = (await secondRes.json()) as { error?: string; folder?: string };
      expect(second.error).toContain("already exists");
      expect(second.folder).toBe(folder);
    } finally {
      server.close();
    }
  }, 120000);
});

describe("capture end to end", () => {
  it("uses the approved summary with its proof, fits one page, and adds notes later", async () => {
    const tmp = await mkFixture();
    await writeFile(
      path.join(tmp, "content", "summaries.yml"),
      `summaries:
  - { id: other, track: swe, text: "Not this one." }
  - { id: data, track: swe, text: "Engineer who proves it.", backed_by: ["dbmodel:sql"] }
`,
    );
    const telemetry = ["arch", "api-relay", "ai-pipeline", "ci", "terraform", "observability"];
    const canned = {
      summary: "data",
      bullets: [
        { project: "telemetry", id: "nope" },
        { project: "nope", id: "arch" },
        ...telemetry.map((id) => ({ project: "telemetry", id })),
        ...["mtls", "outbox", "dlq", "tracing"].map((id) => ({ project: "telemetry", id })),
        { project: "hci", id: "prototypes" },
      ],
      skills: ["Kafka", "Invented", "SQL"],
      notes: "## Before you apply\n- Check.\n\n## Interview prep\n- System design.",
    };
    process.env.MODEL_API_URL = "http://model.test";
    process.env.MODEL_API_KEY = "k";
    const prevFetch = globalThis.fetch;
    globalThis.fetch = (async (url: unknown, init?: unknown) => {
      if (String(url).startsWith("http://model.test")) {
        return new Response(
          JSON.stringify({ choices: [{ message: { content: JSON.stringify(canned) } }] }),
          {
            headers: { "content-type": "application/json" },
          },
        );
      }
      return prevFetch(url as string, init as RequestInit);
    }) as typeof fetch;
    const server = startServer({ port: 0, root: tmp });
    try {
      const addr = server.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      const base = `http://127.0.0.1:${port}`;
      // Unknown clients have no stage.
      const missing = await fetch(`${base}/api/progress?client=nope`);
      expect(missing.status).toBe(404);
      const res = await fetch(`${base}/api/capture`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          url: "https://example.com/jobs/44",
          company: "Acme",
          role: "Backend Engineer",
          track: "swe",
          region: "uk",
          description: JD,
          clientId: "test-client-1",
        }),
      });
      expect(res.status).toBe(200);
      const body = (await res.json()) as { folder: string; buildOk: boolean };
      expect(body.buildOk).toBe(true);
      const typ = await readFile(path.join(tmp, body.folder, "resume.typ"), "utf8");
      expect(typ).toContain('summary: "Engineer who proves it."');
      expect(typ).toContain('skills: ("Kafka, SQL, ');
      expect(typ).not.toContain("nope");
      expect(typ).not.toContain("Invented");
      // The bullet behind the summary leads; what ranked last was cut.
      expect(typ.indexOf('"dbmodel"')).toBeLessThan(typ.indexOf('"telemetry"'));
      expect(typ).toContain('"arch"');
      expect(typ).not.toContain('"tracing"');
      // The form shows both; no web page may read them.
      const saved = (rest: string, folder = body.folder): Promise<Response> =>
        fetch(`${base}/api/saved${rest}?folder=${encodeURIComponent(folder)}`);
      let shown = await saved("");
      expect(shown.headers.get("access-control-allow-origin")).toBeNull();
      let now = (await shown.json()) as SavedResponse;
      expect(now.resume).toBe(true);
      for (let i = 0; now.writing && i < 100; i++) {
        await new Promise((r) => setTimeout(r, 20));
        shown = await saved("");
        now = (await shown.json()) as SavedResponse;
      }
      expect(now.notes.map((n) => n.title)).toEqual(["Before you apply", "Interview prep"]);
      const notesMd = await readFile(path.join(tmp, body.folder, "notes.md"), "utf8");
      expect(notesMd).toContain("# Acme — Backend Engineer");
      expect(notesMd).toContain("## Interview prep");
      const pdf = await saved("/resume.pdf");
      expect(pdf.headers.get("access-control-allow-origin")).toBeNull();
      expect(await pdf.text()).toStartWith("%PDF-");
      const png = await saved("/resume.png");
      expect(png.headers.get("content-type")).toBe("image/png");
      expect((await png.arrayBuffer()).byteLength).toBeGreaterThan(10000);
      expect((await saved("", "applications/..")).status).toBe(400);
      // Finished captures leave no stage behind.
      const gone = await fetch(`${base}/api/progress?client=test-client-1`);
      expect(gone.status).toBe(404);
    } finally {
      server.close();
      globalThis.fetch = prevFetch;
      process.env.MODEL_API_URL = "";
      delete process.env.MODEL_API_KEY;
    }
  }, 120000);

  it("rolls back the scaffold when the model fails", async () => {
    const tmp = await mkFixture();
    const model = http.createServer((_req, res) => res.writeHead(503).end()).listen(0, "127.0.0.1");
    process.env.MODEL_API_URL = await listening(model);
    const server = startServer({ port: 0, root: tmp });
    try {
      const addr = server.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      const base = `http://127.0.0.1:${port}`;
      const payload = {
        url: "https://example.com/jobs/45",
        company: "Acme",
        role: "Backend Engineer",
        track: "swe",
        region: "uk",
        description: JD,
        clientId: "rollback-1",
      };
      const post = (): Promise<Response> =>
        fetch(`${base}/api/capture`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(payload),
        });
      const res = await post();
      expect(res.status).toBe(500);
      const body = (await res.json()) as { error?: string };
      expect(body.error).toContain("tailoring failed");
      expect(body.error).toContain("HTTP 503");
      expect(body.error).toContain("nothing saved");
      // Folder and tracker row are gone…
      expect(await readdir(path.join(tmp, "applications"))).toEqual([]);
      const csv = await readFile(path.join(tmp, "applications.csv"), "utf8");
      expect(csv.trim()).toBe("date,company,role,track,region,status,url,folder");
      // …so retrying starts clean instead of hitting a duplicate.
      expect((await post()).status).toBe(500);
    } finally {
      server.close();
      model.close();
      model.closeAllConnections();
      process.env.MODEL_API_URL = "";
    }
  }, 120000);

  it("stops a running model call on cancel and rolls the folder back", async () => {
    const tmp = await mkFixture();
    const model = http.createServer(() => {}).listen(0, "127.0.0.1"); // never answers
    process.env.MODEL_API_URL = await listening(model);
    const server = startServer({ port: 0, root: tmp });
    try {
      const addr = server.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      const base = `http://127.0.0.1:${port}`;
      const cancelPayload = (clientId: string): Promise<Response> =>
        fetch(`${base}/api/cancel`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ clientId }),
        });
      // Unknown clients and bad bodies never touch a run.
      expect((await cancelPayload("nope")).status).toBe(404);
      const bad = await fetch(`${base}/api/cancel`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({}),
      });
      expect(bad.status).toBe(400);
      // Start a capture that hangs in the model call, then cancel it. The run
      // registers after scaffold/fit/build, so poll until cancel lands.
      const capture = fetch(`${base}/api/capture`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          url: "https://example.com/jobs/46",
          company: "Acme",
          role: "Backend Engineer",
          track: "swe",
          region: "uk",
          description: JD,
          clientId: "cancel-1",
        }),
      });
      let killed = false;
      const deadline = Date.now() + 90000;
      while (!killed && Date.now() < deadline) {
        const r = await cancelPayload("cancel-1");
        if (r.status === 200) {
          expect(await r.json()).toEqual({ cancelled: true });
          killed = true;
        } else {
          expect(r.status).toBe(404);
          await new Promise((r2) => setTimeout(r2, 200));
        }
      }
      expect(killed).toBe(true);
      const res = await capture;
      expect(res.status).toBe(500);
      const body = (await res.json()) as { error?: string };
      expect(body.error).toContain("cancelled by user");
      expect(body.error).toContain("nothing saved");
      expect(await readdir(path.join(tmp, "applications"))).toEqual([]);
      const csv = await readFile(path.join(tmp, "applications.csv"), "utf8");
      expect(csv.trim()).toBe("date,company,role,track,region,status,url,folder");
    } finally {
      server.close();
      model.close();
      model.closeAllConnections();
      process.env.MODEL_API_URL = "";
    }
  }, 120000);
});
