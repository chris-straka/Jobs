import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import type { EditResponse, SavedResponse } from "@jat/shared";
import {
  inUse,
  loadInvariants,
  loadLibrary,
  readLetter,
  saveLetter,
  setProjectExcluded,
  writePrep,
} from "@jat/core";
import { chat, readChat } from "./chat.js";
import { buildResumeTyp } from "./draft.js";
import { changeResume, editOptions, rewordOptions } from "./edit.js";
import { distinctEvidence, draftCandidates, selectEvidence } from "./evidence.js";
import { eligibleMatch, includeMatch, quoteVerifier } from "./projects.js";
import { repoRoot } from "./repo.js";
import { startServer } from "./index.js";
import {
  fillPage,
  fittingOrder,
  rankByImpact,
  requiredBullets,
  projectOrderFor,
} from "./tailor.js";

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

describe("cover letter and chat", () => {
  const folder = "applications/2026-01-01_acme_developer";
  const mkDraft = async (): Promise<string> => {
    const tmp = await mkFixture();
    const dir = path.join(tmp, folder);
    await mkdir(dir, { recursive: true });
    const head = `company: "Acme"\nrole: "Developer"\ntrack: swe\nregion: ca\nstatus: draft`;
    await writeFile(path.join(dir, "job.md"), `---\n${head}\n---\n${JD}`);
    const [project] = draftCandidates(inUse(loadLibrary(tmp)), loadInvariants(tmp));
    const choice = { track: "swe", region: "ca", summary: "Developer.", fitOrder: [project.id] };
    const bullets = [{ project: project.id, id: project.bullets[0].id }];
    await writeFile(path.join(dir, "resume.typ"), buildResumeTyp({ ...choice, bullets }));
    return tmp;
  };

  it("never leaves a letter PDF that is too long, stale, or changed after applying", async () => {
    const tmp = await mkDraft();
    const dir = path.join(tmp, folder);
    const pdf = path.join(dir, "chris-straka-cover-letter.pdf");
    // Typst markup in the words stays words.
    const body = 'I read #panic("x") and *this*.';
    expect(saveLetter(tmp, folder, { to: "", body })).toEqual({
      to: "Hiring Team",
      body,
      pdf: true,
    });
    const long = "One more paragraph about it.\n\n".repeat(60);
    expect(saveLetter(tmp, folder, { to: "Dana", body: long }).problem).toContain("one page");
    expect(existsSync(pdf)).toBe(false);
    expect(readLetter(tmp, folder).body).toBe(long);

    const job = path.join(dir, "job.md");
    await writeFile(job, (await readFile(job, "utf8")).replace("status: draft", "status: applied"));
    expect(() => saveLetter(tmp, folder, { to: "", body })).toThrow("Already applied");
    await writeFile(job, (await readFile(job, "utf8")).replace("applied", "draft"));
    // A letter written by hand is never replaced.
    await rm(path.join(dir, "cover-letter.json"));
    await writeFile(path.join(dir, "cover-letter.typ"), "By hand.");
    expect(() => saveLetter(tmp, folder, { to: "", body })).toThrow("by hand");
    expect(await readFile(path.join(dir, "cover-letter.typ"), "utf8")).toBe("By hand.");
  });

  it("sends no contact details and offers only wording that is true and fits", async () => {
    const tmp = await mkDraft();
    const profile = Bun.YAML.parse(
      await readFile(path.join(tmp, "content", "profile.yml"), "utf8"),
    ) as { email: string; phone: string };
    saveLetter(tmp, folder, { to: "Dana Secret", body: "I like tools. I like maps." });
    const { spots, bullets } = editOptions(tmp, folder);
    const part = spots.find((s) => s.part !== "summary")!.part;
    let sent = "";
    let edits: object[] = [];
    const model = http.createServer((req, res) => {
      sent = "";
      req.on("data", (c: Buffer) => (sent += c.toString()));
      req.on("end", () => {
        const content = JSON.stringify({ reply: "Fix it.", edits });
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify({ choices: [{ message: { content } }] }));
      });
    });
    model.listen(0, "127.0.0.1");
    process.env.MODEL_API_URL = await listening(model);
    try {
      const ask = (doc: "resume" | "letter", turn: string) =>
        chat(
          tmp,
          { folder, doc, ai: "deepseek", turn, message: "Better?" },
          new AbortController().signal,
        );
      edits = [
        { before: "I like maps.", after: "I saved 98765 hours." },
        { before: "I like", after: "I love" },
        { before: "Not in it.", after: "Gone." },
      ];
      const letter = await ask("letter", "a");
      expect(letter.edits.map((e) => e.after)).toEqual(["I saved 98765 hours."]);
      expect(letter.edits[0].check).toContain("98765");
      for (const secret of [profile.email, profile.phone, "Dana Secret"])
        expect(sent).not.toContain(secret);

      edits = [
        { part, to: bullets[0].to },
        { part, to: "made:up" },
        { part, text: "Saved the company 98765 hours of work." },
        { part: "made:up", text: "Led a team of engineers." },
      ];
      const resume = await ask("resume", "b");
      expect(resume.edits.map((e) => e.to)).toEqual([bullets[0].to]);
      // Suggesting changes nothing, and both answers are kept.
      expect(readLetter(tmp, folder).body).toBe("I like tools. I like maps.");
      expect(readChat(tmp, folder).turns.map((t) => t.id)).toEqual(["a", "b"]);
    } finally {
      process.env.MODEL_API_URL = "";
      model.close();
    }
  });
});

describe("capture end to end", () => {
  it("fits another project instead of printing a detail without its opening bullet", () => {
    const opening = { project: "a", id: "opening" };
    const detail = { project: "a", id: "detail" };
    const other = { project: "b", id: "overview" };
    const lines = { "a:opening": 3, "a:detail": 1, "b:overview": 2 };
    expect(fillPage([opening, detail, other], lines, 4)).toEqual([other]);
    expect(fillPage([opening, detail, other], lines, 6)).toEqual([opening, detail]);
    expect(requiredBullets([other, opening, detail], [detail])).toEqual(
      new Set(["a:detail", "a:opening"]),
    );
  });

  it("fits the strongest eligible evidence for this job in each project's slots", () => {
    const a = { project: "a", id: "data" };
    const b = { project: "b", id: "data" };
    const c = { project: "a", id: "recovery" };
    const d = { project: "b", id: "recovery" };
    const proof = { project: "b", id: "proof" };
    const library = ["a", "b"].map((id) => ({
      id,
      name: id,
      bullets: ["data", "recovery", "proof"].map((id) => ({ id, text: id })),
    }));
    const picks = [
      { ...a, rank: 2 },
      { ...b, rank: 1 },
      { ...c, rank: 1 },
      { ...d, rank: 2 },
      { ...a, rank: 1 },
      { ...b, id: "unknown", rank: 1 },
    ];
    const ranked = rankByImpact(picks, [proof], library);
    expect(ranked).toEqual([c, b, a, d, proof]);
    // Project order is independent of the first bullet, library order and bullet ranks.
    const order = projectOrderFor(["missing", "b", "b", 1], ranked);
    expect(order).toEqual(["b", "a"]);
    const byFit = rankByImpact(picks, [proof], library, order);
    expect(byFit).toEqual([b, d, proof, c, a]);
    expect(fillPage(fittingOrder(byFit, new Set()), {}, 13)).toEqual([b, d, c]);
    expect(requiredBullets(ranked, [proof])).toEqual(new Set(["b:proof", "b:data"]));
    expect(fillPage(ranked, {}, 10)).toEqual([c, b]);
    const intro = { project: "a", id: "intro" };
    const configured = [
      {
        ...library[0],
        overview: "intro",
        bullets: [...library[0].bullets, { id: "intro", text: "What it does" }],
      },
      { ...library[1], overview: "unavailable" },
    ];
    // Omitted, misranked and summary-only introductions must all be safe.
    expect(rankByImpact(picks, [proof], configured)).toEqual([intro, c, b, a, d, proof]);
    expect(rankByImpact([{ ...a, rank: 0 }, b, { ...intro, rank: 5 }, c], [], configured)).toEqual([
      intro,
      b,
      a,
      c,
    ]);
    expect(rankByImpact([b], [c], configured)).toEqual([b, intro, c]);
    // Projects without a usable overview take the model's introductory choice.
    expect(
      rankByImpact(
        [
          { ...a, rank: 1 },
          { ...c, rank: 0 },
        ],
        [],
        library,
      ),
    ).toEqual([c, a]);
    expect(rankByImpact([c, b, a], [], library)).toEqual([c, b, a]);
    expect(
      rankByImpact(
        [
          { ...d, rank: -1 },
          { ...b, rank: 1 },
        ],
        [],
        library,
      ),
    ).toEqual([b, d]);
  });

  it("can replace an initial project with an approved business match while preserving summary proof", () => {
    const library = ["billing", "other", "extra", "dispatch"].map((id) => ({
      id,
      name: id,
      overview: "intro",
      bullets: ["intro", "detail"].map((id) => ({ id, text: id })),
    }));
    const proof = [{ project: "billing", id: "detail" }];
    const draft = rankByImpact(
      [
        { project: "other", id: "intro" },
        { project: "extra", id: "intro" },
      ],
      proof,
      library,
    );
    const raw = {
      project: "dispatch",
      id: "dispatch:detail",
      business: "We deliver parcels",
      quote: "Automate route planning.",
      why: "Routing deliveries.",
    };
    const match = eligibleMatch(raw, library);
    expect(match?.id).toBe("detail");
    const compared = includeMatch(draft, proof, match, library);
    expect(compared).toEqual([
      { project: "other", id: "intro" },
      { project: "billing", id: "intro" },
      ...proof,
      { project: "dispatch", id: "intro" },
    ]);
    expect(selectEvidence(compared, proof, library, undefined).ranked).toEqual(compared);
    const reviewed = selectEvidence(compared, proof, library, [
      { project: "dispatch", groups: [{ ids: ["intro"] }, { ids: ["detail"] }] },
    ]);
    expect(reviewed.ranked.at(-1)).toEqual({ project: "dispatch", id: "detail" });
    expect(eligibleMatch({ ...raw, id: "unknown" }, library)?.id).toBe("intro");
    expect(eligibleMatch({ ...raw, id: "[detail]" }, library)).toEqual(match);
    expect(eligibleMatch({ ...raw, project: "unknown" }, library)).toBeUndefined();
    expect(includeMatch(compared, proof, match, library)).toEqual(compared);
    expect(includeMatch(draft, proof, undefined, library)).toEqual(draft);
    const changed = library.slice(0, 3);
    expect(eligibleMatch(raw, changed)).toBeUndefined();
    expect(includeMatch(draft, proof, match, changed)).toEqual(draft);
    const verify = quoteVerifier("Maintain C# services and document APIs.");
    expect(verify("C++ services")).toBe("");
    expect(verify("C# services")).toBe("C# services");
  });

  it("uses one approved result per question without dropping proof or claiming test authorship", () => {
    const ref = (id: string) => ({ project: "a", id });
    const library = [
      {
        id: "a",
        name: "A",
        overview: "intro",
        bullets: [
          ...["intro", "repeat", "proof", "backup"].map((id) => ({ id, text: id })),
          { id: "test", text: "Authored automated tests." },
          { id: "clause", text: "Improved a service and added a regression test." },
          { id: "coding", text: "Wrote extensions for the compiler." },
          { id: "run", text: "Load-tested the service." },
          { id: "result", text: "Recovered in a simulated test." },
        ],
      },
    ];
    expect(draftCandidates(library, [])).toEqual(library);
    const eligible = draftCandidates(library, [
      "Never claim independent coding, test authorship or personal execution of experiments.",
    ]);
    expect(eligible[0].bullets.map((b) => b.id)).toEqual([
      "intro",
      "repeat",
      "proof",
      "backup",
      "result",
    ]);
    const proof = [ref("proof")];
    const initial = rankByImpact([ref("repeat"), ref("test")], proof, eligible);
    expect(initial).toEqual(["intro", "repeat", "proof"].map(ref));
    const groups = [
      { ids: ["repeat", "intro"] },
      { ids: ["test", "unknown", "result"] },
      { ids: ["backup", "proof"] },
    ];
    const { ranked } = selectEvidence(initial, proof, eligible, [
      { project: "other", groups },
      { project: "a", groups },
    ]);
    expect(ranked).toEqual(["intro", "result", "proof"].map(ref));
    expect(
      selectEvidence(initial, proof, eligible, [{ project: "a", groups: groups.slice(1) }]).ranked,
    ).toEqual(initial);
    const required = requiredBullets(ranked, proof);
    expect(fillPage(fittingOrder(ranked, required), {}, 8)).toEqual([ref("intro"), ...proof]);
    // A compound result can repeat the opening and a separate result.
    // Rejecting the compound must not reject the two distinct results.
    const [intro, repeat, , backup, result] = eligible[0].bullets;
    intro.text = "Managers export weekly reports from the dashboard.";
    repeat.text = "Managers download weekly statements that conceal private addresses.";
    result.text = "Removed addresses from exports to keep them private.";
    backup.text = "Managers can see outstanding approvals from the dashboard.";
    const order = ["intro", "repeat", "result", "backup"].map(ref);
    const overlap = (a: string, b: string) => ({ project: "a", a, b });
    const first = overlap(intro.text, repeat.text);
    const second = overlap(repeat.text, result.text);
    expect(distinctEvidence(order, [], eligible, [first, second])).toEqual(
      ["intro", "result", "backup"].map(ref),
    );
    expect(distinctEvidence(order, [], eligible, [second])).toEqual(
      ["intro", "repeat", "backup"].map(ref),
    );
    expect(distinctEvidence(order, [ref("result")], eligible, [second])).toEqual(
      ["intro", "result", "backup"].map(ref),
    );
    // A shared phrase alone is not evidence of repetition. A complete
    // sentence repeated under a different ID is caught even when offline.
    expect(distinctEvidence(order, [], eligible, [])).toEqual(order);
    repeat.text = result.text + " Another detail.";
    expect(distinctEvidence(order, [], eligible, [])).toEqual(
      ["intro", "repeat", "backup"].map(ref),
    );
  });

  it("uses the approved summary with its proof, fits one page, and says why", async () => {
    const tmp = await mkFixture();
    // A stale setting in a private library cannot override a posting.
    const projects = path.join(tmp, "content", "projects.yml");
    const library = Bun.YAML.parse(await readFile(projects, "utf8")) as {
      projects: {
        id: string;
        overview?: string;
        impact_order?: string[];
        bullets: { id: string; text: string }[];
      }[];
    };
    const project = library.projects.find((p) => p.id === "telemetry")!;
    project.overview = "arch";
    project.bullets.push({ id: "blocked", text: "Updated a service by writing tests." });
    const restated = "Allowed the rest of a batch to proceed despite an invalid entry.";
    project.bullets.push({ id: "paraphrase", text: restated });
    await writeFile(
      path.join(tmp, "content", "invariants.yml"),
      'invariants: ["Never claim test authorship."]',
    );
    project.impact_order = ["arch", "api-relay", "outbox"];
    await writeFile(projects, Bun.YAML.stringify(library));
    await writeFile(
      path.join(tmp, "content", "summaries.yml"),
      `summaries:
  - { id: other, track: swe, text: "Not this one.", display_skills: ["SQL"] }
  - { id: named, track: swe, text: "Engineer familiar with SQL.", display_skills: ["Languages | SQL"] }
  - { id: data, track: swe, text: "Engineer who proves it in {skills}.", skills: [SQL], backed_by: ["dbmodel:normalize"] }
  - { id: field, track: swe, text: "Monitoring systems.", backed_by: ["telemetry:outbox"] }
  - { id: excluded, track: swe, text: "Should never appear.", backed_by: ["hci:prototypes"] }
`,
    );
    setProjectExcluded(tmp, "hci", true);
    const telemetry = ["arch", "api-relay", "ai-pipeline", "ci", "terraform", "observability"];
    const canned = {
      projectOrder: ["nope", "hci", "telemetry", "telemetry", "dbmodel"],
      summary: "data",
      bullets: [
        { project: "telemetry", id: "nope" },
        { project: "nope", id: "arch" },
        { project: "hci", id: "prototypes", question: "Excluded question?" },
        // Keep array order fixed. Only ranks change with the posting.
        {
          project: "telemetry",
          id: "outbox",
          rank: 3,
          question: "When can an alert repeat?",
        },
        {
          project: "telemetry",
          id: "arch",
          rank: 2,
          quote: "backend engineer",
          question: "How do retries work?",
          drill: "Trace a retry.",
        },
        {
          project: "telemetry",
          id: "api-relay",
          rank: 1,
          quote: "Five days in a castle",
          question: "What does the API relay?",
        },
        ...[...telemetry, "mtls", "outbox", "dlq", "tracing"].map((id, i) => ({
          project: "telemetry",
          id,
          rank: i + 4,
        })),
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
        const request = requests.at(-1)!;
        const reply = structuredClone(canned);
        if (request.includes("Act as a second resume editor")) {
          const { pairs } = JSON.parse(JSON.parse(request).messages[1].content) as {
            pairs: { pair: number; first: string }[];
          };
          Object.assign(reply, {
            pairs: pairs.map(({ pair, first }) => ({
              pair,
              first: "What still works?",
              second: "What can the user do?",
              redundant: first === "rest of a batch",
            })),
          });
        } else if (request.includes("Compare A to B only")) {
          const { pairs } = JSON.parse(JSON.parse(request).messages[1].content) as {
            pairs: { pair: number; A: string; B: string }[];
          };
          const line = project.bullets.find((b) => b.id === "head-of-line")!.text;
          const duplicate = pairs.find((p) => p.A === line && p.B === restated);
          const excerpt = (s: string) => s.split(" ").slice(0, 4).join(" ");
          Object.assign(reply, {
            pairs: [
              // Plausible excerpts alone do not prove the benefits match.
              { pair: 1, a: excerpt(pairs[0].A), b: excerpt(pairs[0].B), same: "related topics" },
              ...(duplicate
                ? [
                    {
                      pair: duplicate.pair,
                      a: line.split(" ").slice(0, 6).join(" "),
                      b: "rest of a batch",
                      same: "other entries proceed",
                    },
                  ]
                : []),
              // A verdict cannot cite a different pair or just punctuation.
              { pair: 1, a: "made up", b: "made up", same: "invented" },
              { pair: 1, a: ".", b: ".", same: "invalid" },
              { pair: 1, a: excerpt(pairs[0].A), b: excerpt(pairs[0].B), same: "none" },
              {
                pair: 1,
                a: pairs[0].A.split(" ")[0],
                b: pairs[0].B.split(" ")[0],
                same: "too short",
              },
              { pair: -1, a: "a", b: "b", same: "invented" },
              null,
            ],
          });
        } else if (request.includes("Read a job posting before seeing")) {
          Object.assign(reply, {
            business: "We provide settlement services",
            duty: "Reconcile database records",
            example: "Compare incoming settlement files.",
          });
        } else if (request.includes("Identify the closest operational analogue")) {
          Object.assign(reply, { project: "dbmodel", id: "normalize", why: "Relational model." });
        } else if (
          request.includes("Compare evidence for the selected projects") &&
          request.includes("Reconcile database records")
        ) {
          Object.assign(reply, {
            projects: [
              {
                project: "telemetry",
                groups: [
                  { ids: ["arch"], quote: "Docker deployments" },
                  { ids: ["outbox"] },
                  { ids: ["api-relay"], quote: "invented quotation" },
                  { ids: ["head-of-line", "dlq"], quote: "Kafka event streaming" },
                  { ids: ["paraphrase"] },
                ],
              },
            ],
          });
        } else if (request.includes("Reconcile database records")) {
          reply.projectOrder = ["dbmodel", "telemetry"];
          reply.bullets[3].rank = 1;
          reply.bullets[4].rank = 0;
          reply.bullets[5].rank = 3;
        } else if (request.includes("Return every supplied bullet once")) {
          reply.bullets.push({ project: "telemetry", id: "head-of-line", rank: 1, quote: "" });
          reply.bullets[5].rank = 2;
        }
        return new Response(
          JSON.stringify({ choices: [{ message: { content: JSON.stringify(reply) } }] }),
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
      const savedOrder = async (folder: string) =>
        JSON.parse(await readFile(path.join(tmp, folder, "ranked.json"), "utf8")).projectOrder;
      expect(await savedOrder(body.folder)).toEqual(["telemetry", "dbmodel"]);
      expect(typ).not.toContain('"hci"');
      expect(typ).toContain('"arch"');
      expect(typ).not.toContain('"tracing"');
      // A rewrite sees the same checklist and only facts relevant to the selection.
      const review = await readFile(path.join(tmp, "templates", "resume-checklist.md"), "utf8");
      expect(requests[1]).toContain(review.split("\n")[0]);
      expect(requests[0]).toContain("Backend Engineer");
      expect(requests[0]).toContain("EMPLOYER: Acme");
      expect(requests[0]).not.toContain("LIBRARY:");
      expect(requests[1]).not.toContain("closest operational analogue for the duty");
      expect(requests[1]).toContain("projectOrder");
      expect(requests[1]).toContain("[arch] (overview)");
      expect(typ).toContain('"api-relay"');
      expect(typ).toContain('"outbox"');
      expect(typ).toContain('"arch", "api-relay", "outbox"');
      await rewordOptions(tmp, body.folder, "telemetry:arch");
      expect(requests.at(-1)).toContain(review.split("\n")[0]);
      expect(requests.at(-1)).toContain("CURRENT OPENING BULLET");
      expect(requests.at(-1)).not.toContain("[tracing]");
      await rewordOptions(tmp, body.folder, "telemetry:api-relay");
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
      expect(bullets.some((b) => b.to === "telemetry:blocked")).toBe(false);
      await expect(
        changeResume(tmp, {
          folder: body.folder,
          part: "telemetry:api-relay",
          to: "telemetry:blocked",
        }),
      ).rejects.toThrow("excluded or unavailable");
      expect(spots.find((s) => s.part === "dbmodel:normalize")?.proof).toBe(true);
      const prep = await saved("/prep");
      expect(prep.headers.get("access-control-allow-origin")).toBeNull();
      const { guide } = (await prep.json()) as { guide: string };
      expect(guide).toContain("How do retries work?");
      expect(guide).toContain("Trace a retry.");
      expect(guide.indexOf("Trace a retry.")).toBeLessThan(
        guide.indexOf("What does the API relay?"),
      );
      expect(guide.indexOf("What does the API relay?")).toBeLessThan(
        guide.indexOf("When can an alert repeat?"),
      );
      expect(guide).not.toContain("Excluded question?");
      expect(guide).not.toContain("Five days in a castle");
      expect(guide.match(/^### /gm)?.length).toBe(spots.length - 1);
      expect((await saved("/prep", "applications/.")).status).toBe(400);
      // The same candidates in a second posting must print in a different order.
      const other = await fetch(`${base}/api/capture`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          url: "https://example.com/jobs/46",
          company: "Acme",
          role: "Data Reliability Engineer",
          track: "swe",
          region: "uk",
          description:
            "We provide settlement services. Reconcile database records and recover unsent alerts after a crash. " +
            JD,
        }),
      });
      expect(other.status).toBe(200);
      const { folder: second } = (await other.json()) as { folder: string };
      const secondTyp = await readFile(path.join(tmp, second, "resume.typ"), "utf8");
      // Only the plausible false positive and the paraphrase reached
      // confirmation. The second reader does not see the suggested verdict.
      const confirmation = requests.findLast((r) => r.includes("Act as a second resume editor"))!;
      const checks = JSON.parse(JSON.parse(confirmation).messages[1].content).pairs;
      expect(checks).toHaveLength(2);
      expect(checks[1].first).toBe("rest of a batch");
      expect(checks[1].same).toBeUndefined();
      expect(await savedOrder(second)).toEqual(["dbmodel", "telemetry"]);
      expect(secondTyp.indexOf('"dbmodel"')).toBeGreaterThan(-1);
      expect(secondTyp.indexOf('"dbmodel"')).toBeLessThan(secondTyp.indexOf('"telemetry"'));
      // A better alternative can be absent from the original shortlist.
      expect(secondTyp).toContain('"arch", "outbox", "api-relay", "head-of-line"');
      expect(secondTyp).not.toContain('"dlq"');
      const {
        quotes,
        draftSelection,
        bullets: ranked,
      } = JSON.parse(await readFile(path.join(tmp, second, "ranked.json"), "utf8"));
      expect(ranked.map((b: { id: string }) => b.id)).not.toContain("paraphrase");
      const alternatives = (await (await saved("/edit", second)).json()) as EditResponse;
      expect(alternatives.bullets.some((b) => b.to === "telemetry:paraphrase")).toBe(true);
      expect(draftSelection.project).toBe("dbmodel");
      expect(draftSelection.quote).toBe("Reconcile database records");
      expect(requests.some((r) => r.includes("identified dbmodel as the closest"))).toBe(true);
      expect(secondTyp).not.toContain("settlement files");
      expect(quotes["telemetry:head-of-line"]).toBe("Kafka event streaming");
      expect(quotes["telemetry:arch"]).toBe("backend engineer");
      expect(quotes["telemetry:api-relay"]).toBeUndefined();
      const secondGuide = await readFile(path.join(tmp, second, "interview-prep.md"), "utf8");
      expect(secondGuide).toContain("When can an alert repeat?");
      expect(secondGuide.indexOf("When can an alert repeat?")).toBeLessThan(
        secondGuide.indexOf("What does the API relay?"),
      );
      const count = requests.length;
      await expect(
        changeResume(tmp, {
          folder: body.folder,
          part: "telemetry:arch",
          to: "telemetry:head-of-line",
        }),
      ).rejects.toThrow("introduces the project");
      await changeResume(tmp, {
        folder: body.folder,
        part: "telemetry:api-relay",
        to: "telemetry:head-of-line",
      });
      const edited = await readFile(path.join(tmp, body.folder, "resume.typ"), "utf8");
      expect(edited).not.toContain('"api-relay"');
      expect(requests.length).toBe(count + 1);
      expect(requests.at(-1)).toContain("Backend engineer.");
      expect(requests.at(-1)).not.toContain("Reconcile database records");
      expect(edited).toContain('"arch", "head-of-line", "outbox"');
      expect(await savedOrder(body.folder)).toEqual(["telemetry", "dbmodel"]);
      expect(edited.indexOf('"telemetry"')).toBeLessThan(edited.indexOf('"dbmodel"'));
      expect(edited).toContain('"normalize"');
      // A per-application omission survives even a summary with its own skills.
      const file = path.join(tmp, body.folder, "resume.typ");
      await writeFile(file, edited.replace(/^  skills: .*$/m, "  skills: none,"));
      await changeResume(tmp, { folder: body.folder, part: "summary", to: "other" });
      const swapped = await readFile(file, "utf8");
      expect(swapped).toContain('summary: "Not this one."');
      expect(swapped).toContain("  skills: none,");
      expect(swapped).toContain('"arch", "head-of-line", "outbox"');
      expect(requests.length).toBe(count + 1);
      expect(await readFile(path.join(tmp, second, "resume.typ"), "utf8")).toBe(secondTyp);
      // A legacy draft has only a bullet queue. Preserve its printed project order on edit.
      const oldFile = path.join(tmp, second, "ranked.json");
      const legacy = JSON.parse(await readFile(oldFile, "utf8"));
      delete legacy.projectOrder;
      legacy.bullets.sort(
        (a: { project: string }, b: { project: string }) =>
          Number(a.project === "dbmodel") - Number(b.project === "dbmodel"),
      );
      await writeFile(oldFile, JSON.stringify(legacy));
      await changeResume(tmp, { folder: second, part: "summary", to: "other" });
      const legacyTyp = await readFile(path.join(tmp, second, "resume.typ"), "utf8");
      expect(legacyTyp.indexOf('"dbmodel"')).toBeLessThan(legacyTyp.indexOf('"telemetry"'));
      expect(await savedOrder(second)).toEqual(["dbmodel", "telemetry"]);
      // An automatically omitted list comes back when the summary stops naming its skills.
      await changeResume(tmp, { folder: second, part: "summary", to: "named" });
      expect(await readFile(path.join(tmp, second, "resume.typ"), "utf8")).toContain(
        "skills: none",
      );
      await changeResume(tmp, { folder: second, part: "summary", to: "other" });
      expect(await readFile(path.join(tmp, second, "resume.typ"), "utf8")).toContain(
        'skills: ("SQL",)',
      );
      // Introducing a legacy runner-up through summary proof needs a project
      // comparison and its saved opening, even without a configured overview.
      delete project.overview;
      await writeFile(projects, Bun.YAML.stringify(library));
      await writeFile(oldFile, JSON.stringify(legacy));
      const secondFile = path.join(tmp, second, "resume.typ");
      await writeFile(secondFile, legacyTyp.replace(/^    \(id: "telemetry".*\n/m, ""));
      const beforeAdd = requests.length;
      await changeResume(tmp, { folder: second, part: "summary", to: "field" });
      expect(requests.length).toBe(beforeAdd + 1);
      expect(requests.at(-1)).toContain("All supplied projects are selected");
      expect(await readFile(secondFile, "utf8")).toContain('"arch", "outbox"');
      await expect(
        changeResume(tmp, { folder: second, part: "telemetry:arch", to: "telemetry:api-relay" }),
      ).rejects.toThrow("introduces the project");
      // Without even a saved opening, the editor must choose one from approved
      // alternatives, without printing the rest of the returned suggestions.
      project.bullets = project.bullets.filter((b) =>
        ["arch", "outbox", "api-relay"].includes(b.id),
      );
      await writeFile(projects, Bun.YAML.stringify(library));
      await writeFile(
        oldFile,
        JSON.stringify({ bullets: [{ project: "dbmodel", id: "normalize" }] }),
      );
      await writeFile(secondFile, legacyTyp.replace(/^    \(id: "telemetry".*\n/m, ""));
      await changeResume(tmp, { folder: second, part: "summary", to: "field" });
      expect(requests.at(-1)).toContain("Return every supplied bullet once");
      const introduced = await readFile(secondFile, "utf8");
      expect(introduced).toContain('"arch", "outbox"');
      expect(introduced).not.toContain('"api-relay"');
      // An old opening blocked for new selections keeps its place during
      // an unrelated edit, even when ranked.json no longer offers it.
      project.bullets.find((b) => b.id === "arch")!.text = "Authored automated tests.";
      await writeFile(projects, Bun.YAML.stringify(library));
      await changeResume(tmp, { folder: second, part: "summary", to: "other" });
      expect(await readFile(secondFile, "utf8")).toContain('"arch", "outbox"');
      await expect(
        changeResume(tmp, { folder: second, part: "telemetry:arch", to: "telemetry:api-relay" }),
      ).rejects.toThrow("introduces the project");
      await cp(path.join(REAL_ROOT, "content", "projects.yml"), projects);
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
