import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import http from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import type { SavedResponse } from "@jat/shared";
import { repoRoot } from "./repo.js";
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

describe("capture end to end", () => {
  it("uses the approved summary with its proof, fits one page, and adds notes later", async () => {
    const tmp = await mkFixture();
    await writeFile(
      path.join(tmp, "content", "summaries.yml"),
      `summaries:
  - { id: other, track: swe, text: "Not this one." }
  - { id: data, track: swe, text: "Engineer who proves it in {skills}.", skills: [SQL], backed_by: ["dbmodel:sql"] }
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
      // No project on the page shows Rust.
      asked: ["Rust", "Invented", "Kafka"],
      points: [
        { point: "Kafka it asks for", quote: JD.slice(0, 20) },
        { point: "Made up", quote: "five days in a castle" },
      ],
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
      expect(typ).toContain('summary: "Engineer who proves it in Kafka and SQL."');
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
      expect(now.points).toEqual(["Kafka it asks for"]);
      const notesMd = await readFile(path.join(tmp, body.folder, "notes.md"), "utf8");
      expect(notesMd).toContain("# Acme — Backend Engineer");
      expect(notesMd).toContain("## From the posting\n- Kafka it asks for");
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
});
