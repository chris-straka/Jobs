import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, renameSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import yaml from "js-yaml";
import { z } from "zod";
import { personalDetail } from "./personal.js";
import { SHARED_RESUME } from "./share.js";
import { writePrep } from "./prep.js";

/** The file that gets sent. */
export const RESUME_PDF = "chris-straka-resume.pdf";

const ProjectsFile = z.object({
  projects: z.array(
    z.object({
      bullets: z.array(z.object({ id: z.string(), text: z.string() })).default([]),
    }),
  ),
});

/** Bullet ids whose text starts with "TODO:" — never compilable. */
export function todoIds(root: string): string[] {
  const raw = readFileSync(path.join(root, "content", "projects.yml"), "utf8");
  const parsed = ProjectsFile.parse(yaml.load(raw));
  return parsed.projects.flatMap((p) =>
    p.bullets.filter((b) => b.text.startsWith("TODO:")).map((b) => b.id),
  );
}

export type Runner = (cmd: string, args: string[]) => { status: number | null; output: string };

const TOOL_PATHS = ["/opt/homebrew/bin", "/usr/local/bin", path.join(os.homedir(), ".local/bin")];

/**
 * Processes spawned outside a shell (native host, LaunchAgents) inherit a
 * skeletal PATH without user tools. These are the only other places they live.
 */
export function withToolPath(): NodeJS.ProcessEnv {
  const parts = (process.env.PATH ?? "").split(":").filter(Boolean);
  for (const d of TOOL_PATHS) if (!parts.includes(d)) parts.push(d);
  return { ...process.env, PATH: parts.join(":") };
}

export function defaultRunner(
  cmd: string,
  args: string[],
): { status: number | null; output: string } {
  const r = spawnSync(cmd, args, { encoding: "utf8", env: withToolPath() });
  return { status: r.status, output: `${r.stdout ?? ""}\n${r.stderr ?? ""}`.trim() };
}

export interface BuildReport {
  ok: boolean;
  lines: string[];
}

/** True when the report failed only because a resume spilled past one page. */
export function isPageOverflow(report: BuildReport): boolean {
  if (report.ok) return false;
  const lines = report.lines.join("\n");
  return /^\s*\d+ PAGES /m.test(lines) && !/^\s*(MISSING|TODO|FAILED) /m.test(lines);
}

/** Report lines when the PDF at `out` is not a verified single page, else `null`. */
export function compileOnePage(
  run: Runner,
  root: string,
  typ: string,
  out: string,
  rel: string,
  flags: string[] = [],
): string[] | null {
  const r = run("typst", ["compile", ...flags, "--root", root, typ, out]);
  if (r.status !== 0) {
    const detail = r.output.split("\n").filter((l) => l.trim());
    return [`  FAILED   ${rel}`, ...detail.map((l) => `           ${l}`)];
  }
  if (!existsSync(out)) return [`  FAILED   ${rel}  <- typst exited 0 but wrote no PDF`];
  // Typst emits an uncompressed Pages dictionary. Other dictionaries
  // (such as outlines) can have unrelated /Count entries.
  const pdf = readFileSync(out, "latin1");
  const count = /\/Type\s*\/Pages\b[^<>]*?\/Count\s+(\d+)\b/.exec(pdf);
  const pages = count ? Number(count[1]) : 0;
  if (!pdf.startsWith("%PDF-") || !/%%EOF\s*$/.test(pdf) || pages === 0) {
    return [`  FAILED   ${rel}  <- could not verify PDF page count`];
  }
  if (pages > 1) {
    return [`  ${pages} PAGES  ${rel}  <- turn down leading/bullet-gap or cut a bullet`];
  }
  return null;
}

/**
 * Compile resumes and enforce one page. Inputs are `resume.typ` paths or
 * application folders (relative to root or absolute). Mirrors `bin/build.sh`
 * output line-for-line (`ok` / `MISSING` / `TODO` / `FAILED` / `PAGES`).
 */
export function buildResumes(
  root: string,
  inputs: string[],
  run: Runner = defaultRunner,
): BuildReport {
  const lines: string[] = [];
  let fail = false;

  const hasTypst = ((): boolean => {
    try {
      const r = spawnSync("typst", ["--version"], { encoding: "utf8", env: withToolPath() });
      return r.status === 0;
    } catch {
      return false;
    }
  })();
  if (!hasTypst) {
    return { ok: false, lines: ["error: typst not found. Install it with:  brew install typst"] };
  }

  const ids = todoIds(root);
  const usesTodo = (text: string): string | null =>
    ids.find((id) => text.includes(`"${id}"`)) ?? null;

  const defaultsPath = path.join(root, "content", "defaults.yml");
  if (existsSync(defaultsPath)) {
    const hit = usesTodo(readFileSync(defaultsPath, "utf8"));
    if (hit) {
      lines.push(`  TODO     content/defaults.yml uses the not-yet-true bullet "${hit}"`);
      return { ok: false, lines };
    }
  }

  const targets = inputs.map((a) => {
    const abs = path.isAbsolute(a) ? a : path.join(root, a);
    const dir = abs.endsWith(".typ") ? path.dirname(abs) : abs;
    return { typ: path.join(dir, "resume.typ"), out: path.join(dir, RESUME_PDF) };
  });

  for (const t of targets) {
    const rel = path.relative(root, t.typ) || t.typ;
    if (!existsSync(t.typ)) {
      lines.push(`  MISSING  ${rel}`);
      fail = true;
      continue;
    }
    const hit = usesTodo(readFileSync(t.typ, "utf8"));
    if (hit) {
      lines.push(`  TODO     ${rel}  <- selects "${hit}", which is not true yet`);
      fail = true;
      continue;
    }
    // Compile beside the destination so only a verified, fresh PDF replaces
    // the last good one, in a single rename on the same filesystem. The shared
    // copy is built from the same sources and replaced together with it.
    const dir = path.dirname(t.out);
    const candidate = path.join(dir, `.resume-${randomUUID()}.pdf`);
    const sharedCandidate = path.join(dir, `.resume-${randomUUID()}.pdf`);
    try {
      const problem =
        compileOnePage(run, root, t.typ, candidate, rel) ??
        compileOnePage(run, root, t.typ, sharedCandidate, rel, ["--input", "shared=1"]);
      if (problem) {
        lines.push(...problem);
        fail = true;
        continue;
      }
      const detail = personalDetail(root, sharedCandidate);
      const shared = path.join(dir, SHARED_RESUME);
      if (detail) rmSync(shared, { force: true });
      else renameSync(sharedCandidate, shared);
      renameSync(candidate, t.out);
      lines.push(`  ok       ${path.relative(root, t.out)}`);
      const folder = path.relative(root, dir);
      if (folder.startsWith("applications/") && existsSync(path.join(dir, "job.md"))) {
        // An unavailable guide must never roll back a good save or PDF.
        try {
          lines.push("  prep     " + path.relative(root, writePrep(root, folder)));
        } catch (err) {
          lines.push("  WARNING  Interview guide unchanged. " + String(err));
        }
      }
      // The resume itself is fine to send; only the family page goes without.
      if (detail) lines.push(`  PRIVATE  progress page won't show this resume: ${detail}`);
    } catch (err) {
      lines.push(`  FAILED   ${rel}  <- ${err instanceof Error ? err.message : String(err)}`);
      fail = true;
    } finally {
      rmSync(candidate, { force: true });
      rmSync(sharedCandidate, { force: true });
    }
  }
  return { ok: !fail, lines };
}
