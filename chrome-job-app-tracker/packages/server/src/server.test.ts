import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import http from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import type { EditResponse, SavedResponse } from "@jat/shared";
import { setProjectExcluded, writePrep } from "@jat/core";
import { changeResume, rewordOptions } from "./edit.js";
import { repoRoot } from "./repo.js";
import { startServer } from "./index.js";
import { applyImpactOrder, fillPage, rankByImpact, requiredBullets } from "./tailor.js";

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
  it("fits another project instead of printing a detail without its opening bullet", () => {
    const opening = { project: "a", id: "opening" };
    const detail = { project: "a", id: "detail" };
    const other = { project: "b", id: "overview" };
    const lines = { "a:opening": 3, "a:detail": 1, "b:overview": 2 };
    expect(fillPage([opening, detail, other], lines, 4)).toEqual([other]);
    expect(fillPage([opening, detail, other], lines, 6)).toEqual([opening, detail]);
    // A missing introduction must come from the eligible library, even
    // when a secondary detail is mandatory evidence for the summary.
    const library = [
      {
        id: "a",
        name: "Reports",
        overview: opening.id,
        bullets: [opening, detail].map(({ id }) => ({ id, text: id })),
      },
      {
        id: "b",
        name: "Alerts",
        overview: "unknown",
        bullets: [{ id: other.id, text: "Live alerts" }],
      },
    ];
    const ordered = rankByImpact([other, { ...detail, impact: "supporting" }], [detail], library);
    expect(ordered).toEqual([other, opening, detail]);
    expect(requiredBullets(ordered, [detail])).toEqual(new Set(["a:detail", "a:opening"]));
  });

  it("keeps the strongest result first even if the model omits it", () => {
    const result = { project: "a", id: "result" };
    const detail = { project: "a", id: "detail" };
    const proof = { project: "a", id: "proof" };
    const other = { project: "b", id: "other" };
    const library = [
      {
        id: "a",
        name: "Reports",
        bullets: [result, detail, proof].map(({ id }) => ({ id, text: id })),
      },
      { id: "b", name: "Alerts", bullets: [{ id: other.id, text: "Alert" }] },
    ];
    const ordered = [{ ...library[0], impactOrder: ["result", "proof", "detail"] }, library[1]];
    const picks = [{ ...detail, impact: "overview" }, other];
    const ranked = rankByImpact(picks, [proof], ordered);
    expect(ranked).toEqual([result, proof, other, detail]);
    expect(requiredBullets(ranked, [proof])).toEqual(new Set(["a:result", "a:proof"]));
    expect(rankByImpact(picks, [], ordered)).toEqual([result, detail, other]);
    // A deliberate swap can remove the opener. Keep other projects in their slots.
    expect(applyImpactOrder([detail, other, proof], ordered)).toEqual([proof, other, detail]);
    const unavailable = [{ ...library[0], impactOrder: ["missing"] }, library[1]];
    expect(rankByImpact(picks, [], unavailable)).toEqual([detail, other]);
    const direct = { ...proof, impact: "direct" };
    const secondary = { ...result, impact: "supporting" };
    expect(rankByImpact([secondary, direct, ...picks], [], library)).toEqual([
      detail,
      proof,
      other,
      result,
    ]);
    expect(rankByImpact([secondary, direct], [], library)).toEqual([proof, result]);
  });

  it("uses the approved summary with its proof, fits one page, and says why", async () => {
    const tmp = await mkFixture();
    const projects = path.join(tmp, "content", "projects.yml");
    const library = Bun.YAML.parse(await readFile(projects, "utf8")) as {
      projects: { id: string; impact_order?: string[] }[];
    };
    library.projects.find((p) => p.id === "telemetry")!.impact_order = [
      "api-relay",
      "arch",
      "outbox",
    ];
    await writeFile(projects, Bun.YAML.stringify(library));
    await writeFile(
      path.join(tmp, "content", "summaries.yml"),
      `summaries:
  - { id: other, track: swe, text: "Not this one.", display_skills: ["SQL"] }
  - { id: data, track: swe, text: "Engineer who proves it in {skills}.", skills: [SQL], backed_by: ["dbmodel:normalize"] }
  - { id: excluded, track: swe, text: "Should never appear.", backed_by: ["hci:prototypes"] }
`,
    );
    setProjectExcluded(tmp, "hci", true);
    const telemetry = ["arch", "api-relay", "ai-pipeline", "ci", "terraform", "observability"];
    const canned = {
      summary: "data",
      bullets: [
        { project: "telemetry", id: "nope" },
        { project: "nope", id: "arch" },
        { project: "hci", id: "prototypes", question: "Excluded question?" },
        // The model reverses the configured priorities and picks the wrong opener.
        {
          project: "telemetry",
          id: "outbox",
          impact: "overview",
          question: "When can an alert repeat?",
        },
        {
          project: "telemetry",
          id: "arch",
          impact: "supporting",
          quote: "backend engineer",
          question: "How do retries work?",
          drill: "Trace a retry.",
        },
        {
          project: "telemetry",
          id: "api-relay",
          impact: "direct",
          quote: "Five days in a castle",
        },
        ...telemetry.map((id) => ({ project: "telemetry", id })),
        ...["mtls", "outbox", "dlq", "tracing"].map((id) => ({ project: "telemetry", id })),
        { project: "hci", id: "prototypes" },
      ],
      skills: ["Kafka", "Invented", "SQL"],
      // No project on the page shows Rust.
      asked: ["Rust", "Invented", "Kafka"],
    };
    process.env.MODEL_API_URL = "http://model.test";
    process.env.MODEL_API_KEY = "k";
    const requests: string[] = [];
    const prevFetch = globalThis.fetch;
    globalThis.fetch = (async (url: unknown, init?: unknown) => {
      if (String(url).startsWith("http://model.test")) {
        requests.push(String((init as RequestInit).body));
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
      // Summary proof has a place on the page, without displacing the best match.
      expect(typ).toContain('"normalize"');
      expect(typ.indexOf('"telemetry"')).toBeLessThan(typ.indexOf('"dbmodel"'));
      expect(typ).not.toContain('"hci"');
      expect(typ).toContain('"arch"');
      expect(typ).not.toContain('"tracing"');
      // A rewrite sees the same checklist and only facts relevant to the selection.
      const review = await readFile(path.join(tmp, "templates", "resume-checklist.md"), "utf8");
      expect(requests[0]).toContain(review.split("\n")[0]);
      expect(requests[0]).toContain("[api-relay] (required opener)");
      expect(typ).toContain('"api-relay"');
      expect(typ).toContain('"outbox"');
      expect(typ.indexOf('"api-relay"')).toBeLessThan(typ.indexOf('"arch"'));
      expect(typ.indexOf('"arch"')).toBeLessThan(typ.indexOf('"outbox"'));
      await rewordOptions(tmp, body.folder, "telemetry:api-relay");
      expect(requests.at(-1)).toContain(review.split("\n")[0]);
      expect(requests.at(-1)).toContain("CURRENT OPENING BULLET");
      expect(requests.at(-1)).not.toContain("[tracing]");
      await rewordOptions(tmp, body.folder, "telemetry:arch");
      expect(requests.at(-1)).toContain("CURRENT SUPPORTING BULLET");
      await expect(rewordOptions(tmp, body.folder, "hci:prototypes")).rejects.toThrow(
        "That part isn't on this resume.",
      );
      // The form shows both; no web page may read them.
      const saved = (rest: string, folder = body.folder): Promise<Response> =>
        fetch(`${base}/api/saved${rest}?folder=${encodeURIComponent(folder)}`);
      const shown = await saved("");
      expect(shown.headers.get("access-control-allow-origin")).toBeNull();
      expect(((await shown.json()) as SavedResponse).resume).toBe(true);
      // Only words the posting really has are given as the reason.
      const { spots, summaries, bullets } = (await (await saved("/edit")).json()) as EditResponse;
      expect(summaries.some((s) => s.to === "excluded")).toBe(false);
      expect(bullets.some((b) => b.to.startsWith("hci:"))).toBe(false);
      expect(spots.find((s) => s.part === "dbmodel:normalize")?.proof).toBe(true);
      const prep = await saved("/prep");
      expect(prep.headers.get("access-control-allow-origin")).toBeNull();
      const { guide } = (await prep.json()) as { guide: string };
      expect(guide).toContain("How do retries work?");
      expect(guide).toContain("Trace a retry.");
      expect(guide.indexOf("Trace a retry.")).toBeLessThan(
        guide.indexOf("When can an alert repeat?"),
      );
      expect(guide).not.toContain("Excluded question?");
      expect(guide).not.toContain("Five days in a castle");
      expect(guide.match(/^### /gm)?.length).toBe(spots.length - 1);
      expect((await saved("/prep", "applications/.")).status).toBe(400);
      // Simulate a draft saved before the project got its impact order.
      const fileRanked = path.join(tmp, body.folder, "ranked.json");
      const stale = JSON.parse(await readFile(fileRanked, "utf8"));
      [stale.bullets[0], stale.bullets[2]] = [stale.bullets[2], stale.bullets[0]];
      await writeFile(fileRanked, JSON.stringify(stale));
      await changeResume(tmp, {
        folder: body.folder,
        part: "telemetry:arch",
        to: "telemetry:head-of-line",
      });
      const edited = await readFile(path.join(tmp, body.folder, "resume.typ"), "utf8");
      expect(edited).not.toContain('"arch"');
      expect(edited).toContain('"api-relay"');
      expect(edited.indexOf('"api-relay"')).toBeLessThan(edited.indexOf('"outbox"'));
      expect(edited.indexOf('"outbox"')).toBeLessThan(edited.indexOf('"head-of-line"'));
      expect(edited).toContain('"normalize"');
      // A per-application omission survives even a summary with its own skills.
      const file = path.join(tmp, body.folder, "resume.typ");
      await writeFile(file, edited.replace(/^  skills: .*$/m, "  skills: none,"));
      await changeResume(tmp, { folder: body.folder, part: "summary", to: "other" });
      const swapped = await readFile(file, "utf8");
      expect(swapped).toContain('summary: "Not this one."');
      expect(swapped).toContain("  skills: none,");
      expect((await saved("/edit")).status).toBe(200);
      const personal = path.join(tmp, body.folder, "interview-prep.md");
      await writeFile(personal, "My own notes");
      expect(() => writePrep(tmp, body.folder)).toThrow();
      expect((await saved("/prep")).status).toBe(404);
      expect(await readFile(personal, "utf8")).toBe("My own notes");
      const why = (id: string) => spots.find((s) => s.part === `telemetry:${id}`)?.quote;
      expect(why("arch")).toBe("backend engineer");
      expect(why("api-relay")).toBeUndefined();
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
