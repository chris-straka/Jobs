import { detailIn } from "./personal.js";
import { afterAll, describe, expect, it } from "bun:test";
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DuplicateApplication, addApplication, removeApplication } from "./add.js";
import { buildResumes, isPageOverflow, withToolPath } from "./build.js";
import { formatRow, parseCsv } from "./csv.js";
import { findByUrl } from "./library.js";
import { readFalsePositives, writeFalsePositives } from "./ignore.js";
import { setApplicationStatus } from "./status.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const jobsRoot = path.resolve(here, "..", "..", "..", "..");

const tmpDirs: string[] = [];
afterAll(async () => {
  await Promise.all(tmpDirs.map((d) => rm(d, { recursive: true, force: true })));
});

async function mkRoot(): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), "jat-core-"));
  tmpDirs.push(dir);
  await mkdir(path.join(dir, "applications"), { recursive: true });
  return dir;
}

const INPUT = {
  url: "https://example.com/jobs/1",
  company: "Acme, Inc.",
  role: 'Backend "Engineer"',
  track: "swe",
  region: "uk",
  description: "A very long posting. ".repeat(10),
};

describe("csv", () => {
  it("round-trips commas and quotes", () => {
    const row = {
      date: "2026-09-09",
      company: "Acme, Inc.",
      role: 'Backend "Engineer"',
      track: "swe",
      region: "uk",
      status: "draft",
      url: "https://example.com/jobs/1",
      folder: "applications/2026-09-09_acme-inc_backend-engineer",
    };
    const { rows } = parseCsv(
      `date,company,role,track,region,status,url,folder\n${formatRow(row)}\n`,
    );
    expect(rows).toEqual([row]);
  });
});

describe("addApplication", () => {
  it("scaffolds job.md, resume.typ, notes.md, and a CSV row", async () => {
    const root = await mkRoot();
    const { folder } = addApplication(root, INPUT, "2026-09-09");
    expect(folder).toBe("applications/2026-09-09_acme-inc_backend-engineer");
    const job = await readFile(path.join(root, folder, "job.md"), "utf8");
    expect(job).toContain("status: draft");
    expect(job).toContain(`url: "${INPUT.url}"`);
    expect(job).toContain(INPUT.description);
    const typ = await readFile(path.join(root, folder, "resume.typ"), "utf8");
    expect(typ).toContain('track: "swe"');
    const csv = await readFile(path.join(root, "applications.csv"), "utf8");
    expect(csv.split("\n")[0]).toBe("date,company,role,track,region,status,url,folder");
    expect(csv).toContain('"Acme, Inc."');
    expect(csv).toContain('"Backend ""Engineer"""');
  });

  it("rejects duplicates and bad input", async () => {
    const root = await mkRoot();
    const { folder } = addApplication(root, INPUT, "2026-09-09");
    expect(() => addApplication(root, INPUT, "2026-09-09")).toThrow("already exists");
    try {
      addApplication(root, INPUT, "2026-09-09");
      expect.unreachable();
    } catch (err) {
      expect(err).toBeInstanceOf(DuplicateApplication);
      expect((err as DuplicateApplication).folder).toBe(folder);
    }
    expect(() => addApplication(root, { ...INPUT, track: "pm" }, "2026-09-10")).toThrow(
      "track must be",
    );
    expect(() => addApplication(root, { ...INPUT, description: "  " }, "2026-09-10")).toThrow(
      "empty",
    );
  });

  it("removes the folder and its tracker row, keeping the rest", async () => {
    const root = await mkRoot();
    const { folder } = addApplication(root, INPUT, "2026-09-09");
    const other = addApplication(root, { ...INPUT, role: "Frontend Engineer" }, "2026-09-10");
    removeApplication(root, folder);
    await expect(readFile(path.join(root, folder, "job.md"), "utf8")).rejects.toThrow();
    const csv = await readFile(path.join(root, "applications.csv"), "utf8");
    expect(csv).not.toContain(folder);
    expect(csv).toContain(other.folder);
  });
});

describe("findByUrl", () => {
  it("matches across tracking params, case, www, and fragments", async () => {
    const root = await mkRoot();
    const { folder } = addApplication(
      root,
      { ...INPUT, url: "https://Example.com/jobs/1?utm_source=x" },
      "2026-09-09",
    );
    expect(findByUrl(root, "https://www.example.com/jobs/1/?fbclid=y#apply")).toBe(folder);
    expect(findByUrl(root, "https://other.com/jobs/1")).toBeNull();
    expect(findByUrl(root, "")).toBeNull();
  });
});

describe("false positives", () => {
  it("round-trips normalized", async () => {
    const root = await mkRoot();
    expect(readFalsePositives(root)).toEqual({ falsePositives: [] });
    writeFalsePositives(root, { falsePositives: ["B.com ", "a.com", "a.com"] });
    expect(readFalsePositives(root)).toEqual({ falsePositives: ["a.com", "b.com"] });
  });
});

describe("setApplicationStatus", () => {
  it("moves csv + job.md together and restores byte-identical", async () => {
    const root = await mkRoot();
    const { folder } = addApplication(root, INPUT, "2026-09-09");
    const jobBefore = await readFile(path.join(root, folder, "job.md"), "utf8");
    const csvBefore = await readFile(path.join(root, "applications.csv"), "utf8");
    expect(setApplicationStatus(root, folder, "applied")).toEqual({ old: "draft" });
    expect(
      (await readFile(path.join(root, folder, "job.md"), "utf8")).includes("status: applied"),
    ).toBe(true);
    expect(setApplicationStatus(root, folder, "draft")).toEqual({ old: "applied" });
    expect(await readFile(path.join(root, folder, "job.md"), "utf8")).toBe(jobBefore);
    expect(await readFile(path.join(root, "applications.csv"), "utf8")).toBe(csvBefore);
  });
});

describe("todoIds", () => {
  // The gate tests below bring their own library: content/ is gitignored
  // private data that drifts (bullets go from TODO to true), so a gate
  // test pinned to live bullet ids breaks on honest library edits.
  const LIBRARY = `projects:
  - id: telemetry
    bullets:
      - id: gitops
        text: "TODO: migrate deploys to GitOps"
      - id: arch
        text: Built the event pipeline.
`;

  async function fixtureRoot(projectsYml: string): Promise<string> {
    const root = await mkRoot();
    await mkdir(path.join(root, "content"), { recursive: true });
    await writeFile(path.join(root, "content", "projects.yml"), projectsYml);
    return root;
  }

  it("gates a TODO bullet selected in defaults.yml, without compiling", async () => {
    const root = await fixtureRoot(LIBRARY);
    await writeFile(
      path.join(root, "content", "defaults.yml"),
      `swe:\n  - id: telemetry\n    bullets: ["gitops"]\n`,
    );
    const { folder } = addApplication(root, INPUT, "2026-09-09");
    let called = false;
    const r = buildResumes(root, [folder], () => {
      called = true;
      return { status: 0, output: "" };
    });
    expect(called).toBe(false);
    expect(r.ok).toBe(false);
    expect(r.lines.join("\n")).toContain("TODO");
    expect(r.lines.join("\n")).toContain("defaults.yml");
    expect(r.lines.join("\n")).toContain("gitops");
  });
});

describe("buildResumes", () => {
  it("gates TODO bullets and counts pages from fixture files", async () => {
    const root = await mkRoot();
    await mkdir(path.join(root, "content"), { recursive: true });
    await writeFile(
      path.join(root, "content", "projects.yml"),
      `projects:\n  - id: telemetry\n    bullets:\n      - id: gitops\n        text: "TODO: migrate deploys to GitOps"\n`,
    );
    const dir = path.join(root, "applications", "2026-09-09_acme_x");
    await mkdir(dir, { recursive: true });
    const typ = path.join(dir, "resume.typ");
    const pdf = path.join(dir, "chris-straka-resume.pdf");
    const compile = (count: number) =>
      buildResumes(root, [dir], (_, args) => {
        writeFileSync(args.at(-1)!, `%PDF-1.7\n<</Type/Pages/Count ${count}>>\n%%EOF`);
        return { status: 0, output: "" };
      });

    await writeFile(typ, '(id: "telemetry", bullets: ("gitops"))\n');
    const todo = compile(1);
    expect(todo.ok).toBe(false);
    expect(todo.lines.join("\n")).toContain("TODO");
    expect(todo.lines.join("\n")).toContain("gitops");

    await writeFile(typ, "plain\n");
    const pages = compile(2);
    expect(pages.ok).toBe(false);
    expect(pages.lines.join("\n")).toContain("PAGES");
    expect(await readdir(dir)).toEqual(["resume.typ"]);

    const ok = compile(1);
    expect(ok.ok).toBe(true);
    expect(ok.lines.join("\n")).toContain("ok");
    expect(await readFile(pdf, "utf8")).toContain("/Count 1");
  });

  it("keeps the last good PDF if the next real Typst build spills onto a second page", async () => {
    const root = await mkRoot();
    await mkdir(path.join(root, "content"));
    await writeFile(path.join(root, "content", "projects.yml"), "projects: []\n");
    const { folder } = addApplication(root, INPUT, "2026-09-09");
    const dir = path.join(root, folder);
    const typ = path.join(dir, "resume.typ");
    const pdf = path.join(dir, "chris-straka-resume.pdf");
    await writeFile(typ, "First page\n");
    expect(buildResumes(root, [folder]).ok).toBe(true);
    const good = await readFile(pdf);
    const files = (await readdir(dir)).sort();
    await writeFile(typ, "First page\n#pagebreak()\nSecond page\n");
    expect(isPageOverflow(buildResumes(root, [folder]))).toBe(true);
    expect(await readFile(pdf)).toEqual(good);
    expect((await readdir(dir)).sort()).toEqual(files);
    await writeFile(typ, "Updated page\n");
    expect(buildResumes(root, [folder]).ok).toBe(true);
    expect(await readFile(pdf)).not.toEqual(good);
  });

  it("discards failed or unverified compiler output without replacing a previous PDF", async () => {
    const root = await mkRoot();
    await mkdir(path.join(root, "content"));
    await writeFile(path.join(root, "content", "projects.yml"), "projects: []\n");
    const dir = path.join(root, "applications", "2026-09-09_acme_x");
    await mkdir(dir);
    await writeFile(path.join(dir, "resume.typ"), "plain\n");
    const pdf = path.join(dir, "chris-straka-resume.pdf");
    await writeFile(pdf, "previous");
    const files = (await readdir(dir)).sort();
    for (const status of [1, 0]) {
      const r = buildResumes(root, [dir], (_, args) => {
        writeFileSync(args.at(-1)!, "%PDF-1.7\n<</Type/Outlines/Count 1>>\n%%EOF");
        return { status, output: "" };
      });
      expect(r.ok).toBe(false);
      expect(r.lines.join("\n")).toContain("FAILED");
      expect(await readFile(pdf, "utf8")).toBe("previous");
      expect((await readdir(dir)).sort()).toEqual(files);
    }
  });

  it("builds a shared copy without the header or the name", async () => {
    const root = await mkRoot();
    await cp(path.join(jobsRoot, "content"), path.join(root, "content"), { recursive: true });
    await cp(path.join(jobsRoot, "templates"), path.join(root, "templates"), { recursive: true });
    const { folder } = addApplication(root, { ...INPUT, track: "swe", region: "uk" }, "2026-09-09");
    expect(buildResumes(root, [folder]).ok).toBe(true);
    const read = (tool: string, file: string) =>
      spawnSync(tool, [path.join(root, folder, file), ...(tool === "pdftotext" ? ["-"] : [])], {
        encoding: "utf8",
        env: withToolPath(),
      }).stdout;
    const header = /straka|@|587|relocating|work authorization/i;
    const sent = read("pdftotext", "chris-straka-resume.pdf");
    const shared = read("pdftotext", "shared-resume.pdf");
    expect(sent).toMatch(header);
    expect(shared.trim()).toStartWith("SUMMARY");
    expect(shared).not.toMatch(header);
    expect(sent.slice(sent.indexOf("SUMMARY"))).toBe(shared);
    expect(read("pdfinfo", "shared-resume.pdf")).toContain("Pages:");
    expect(read("pdfinfo", "shared-resume.pdf")).not.toMatch(/straka/i);
    expect(await readFile(path.join(root, folder, "shared-resume.pdf"), "latin1")).not.toMatch(
      /mailto|straka/i,
    );
  });

  it("shares no copy when the body gives away who it is", async () => {
    const root = await mkRoot();
    await cp(path.join(jobsRoot, "templates"), path.join(root, "templates"), { recursive: true });
    await cp(path.join(jobsRoot, "content"), path.join(root, "content"), { recursive: true });
    await writeFile(
      path.join(root, "content", "profile.yml"),
      [
        "name: Ada Example",
        "email: ada@example.com",
        'phone: "+1 555-010-1234"',
        "locations: { us: Canada (Relocating to US), ca: 'Springfield, AB', uk: Canada }",
        "work_auth: { us: Work Authorization Test, ca: null, uk: null }",
        "summaries: { swe: Plain., csa: Plain. }",
        "",
      ].join("\n"),
    );
    const { folder } = addApplication(root, { ...INPUT, track: "swe", region: "ca" }, "2026-09-09");
    const dir = path.join(root, folder);
    const build = async (summary: string) => {
      await writeFile(
        path.join(dir, "resume.typ"),
        `#import "../../templates/lib.typ": resume\n#resume(track: "swe", region: "ca", summary: [${summary}])\n`,
      );
      const r = buildResumes(root, [folder]);
      expect(r.ok).toBe(true);
      const shared = (await readdir(dir)).includes("shared-resume.pdf");
      expect(r.lines.join("\n").includes("PRIVATE")).toBe(!shared);
      return { shared, lines: r.lines.join("\n") };
    };
    expect((await build("Builds things at the University of Springfield.")).shared).toBe(true);
    const named = await build("Ada builds things.");
    expect(named.shared).toBe(false);
    expect(named.lines).toContain("name");
    // The address is only in the link, not in the words on the page.
    const linked = await build('#link("https://portfolio.test")[My work].');
    expect(linked.shared).toBe(false);
    expect(linked.lines).toContain("web address");
  }, 20_000);

  it("spots each kind of personal detail", () => {
    const profile = {
      name: "Ada Example",
      email: "ada@example.com",
      phone: "+1 555-010-1234",
      locations: { us: "Canada (Relocating to US)", ca: "Springfield, AB" },
      work_auth: { us: "Work Authorization: Test", ca: null },
    };
    for (const [text, why] of [
      ["Built by ADA.", "name"],
      ["The Example\nengine", "name"],
      ["someone@mail.test", "email"],
      ["(555) 010-1234", "phone"],
      ["5550101234", "phone"],
      ["another line, 403-555-0199", "phone"],
      ["Springfield,\nAB", "location"],
      ["Canada (Relocating\nto US)", "location"],
      ["work authorization: test", "authorization"],
      ["see github.com/someone", "web address"],
    ]) {
      expect(`${text}: ${detailIn(text, profile)}`).toContain(why);
    }
    const clean =
      "University of Springfield, 2018. GitHub Actions, authorization middleware, 50-thread storm.";
    expect(detailIn(clean, profile)).toBeNull();
  });

  it("compiles every starter (track × region) to one page", async () => {
    const root = await mkRoot();
    await cp(path.join(jobsRoot, "content"), path.join(root, "content"), { recursive: true });
    await cp(path.join(jobsRoot, "templates"), path.join(root, "templates"), { recursive: true });
    // Region changes the header (locations, work-auth line), track changes
    // the whole body: swe/uk once spilled while swe/ca fit, so all six
    // combos compile. Distinct roles keep the folders distinct.
    for (const track of ["swe", "csa"]) {
      for (const region of ["uk", "ca", "us"]) {
        const { folder } = addApplication(
          root,
          { ...INPUT, track, region, role: `Backend Engineer ${track} ${region}` },
          "2026-09-09",
        );
        const r = buildResumes(root, [folder]);
        expect(`${track}/${region}: ${r.lines.join("\n")}`).toContain("ok");
        expect(r.ok).toBe(true);
        expect(r.lines.join("\n")).not.toContain("PRIVATE");
      }
    }
  }, 120000);
});
