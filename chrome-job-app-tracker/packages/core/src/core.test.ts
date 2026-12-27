import { afterAll, describe, expect, it } from "bun:test";
import { writeFileSync } from "node:fs";
import { cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { addApplication } from "./add.js";
import { buildResumes, isPageOverflow } from "./build.js";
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
});
