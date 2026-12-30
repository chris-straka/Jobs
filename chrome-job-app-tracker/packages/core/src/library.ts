import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import yaml from "js-yaml";
import { z } from "zod";
import { canonicalPostingUrl } from "@jat/shared";
import { writeFileSafely } from "./write.js";
import type { BulletRef, LibraryProject } from "@jat/shared";

const ProjectsFile = z.object({
  projects: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      stack: z.string().default(""),
      context: z.string().default(""),
      overview: z.string().optional(),
      impact_order: z.array(z.string()).optional(),
      bullets: z
        .array(z.object({ id: z.string(), text: z.string(), retired: z.boolean().default(false) }))
        .default([]),
    }),
  ),
});

const SummariesFile = z.object({
  summaries: z.array(
    z.object({
      id: z.string(),
      track: z.string(),
      text: z.string(),
      /** Named in place of "{skills}" when the posting asks for too few. */
      skills: z.array(z.string()).default([]),
      backed_by: z.array(z.string()).default([]),
      display_skills: z.array(z.string()).min(1).optional(),
    }),
  ),
});

/** A summary the applicant approved, and the "project:bullet" pairs that prove it. */
export interface ApprovedSummary {
  id: string;
  text: string;
  backedBy: string[];
  /** Optional approved list for this summary's skills section. */
  displaySkills?: string[];
  /** Named when the posting asks for too few that the page can show. */
  skills: string[];
}

const InvariantsFile = z.object({ invariants: z.array(z.string()).default([]) });

const SkillsFile = z.record(z.string(), z.array(z.string()));

const ProfileFile = z.object({
  work_auth: z.record(z.string(), z.string().nullable()).default({}),
});

const EducationFile = z.object({
  entries: z
    .array(z.object({ degree: z.string(), school: z.string(), date: z.string() }))
    .default([]),
});

export interface ApplicantFacts {
  /** Work-authorization line for the region, or "" when absent. */
  workAuth: string;
  /** One "Degree, School (date)" line per entry. */
  education: string[];
  invariants: string[];
}

/**
 * Tolerant applicant facts for the draft: the region's
 * work-auth line, degree lines, and hard truths. Missing files or bad
 * shapes mean fewer facts, never a crash.
 */
export function loadApplicantFacts(root: string, region: string): ApplicantFacts {
  let workAuth = "";
  let education: string[] = [];
  try {
    const raw = readFileSync(path.join(root, "content", "profile.yml"), "utf8");
    const line = ProfileFile.parse(yaml.load(raw)).work_auth[region];
    if (typeof line === "string" && line.trim()) workAuth = line.trim();
  } catch {
    // fewer facts, not a crash
  }
  try {
    const raw = readFileSync(path.join(root, "content", "education.yml"), "utf8");
    education = EducationFile.parse(yaml.load(raw)).entries.map(
      (e) => `${e.degree}, ${e.school} (${e.date})`,
    );
  } catch {
    // fewer facts, not a crash
  }
  return { workAuth, education, invariants: loadInvariants(root) };
}

/**
 * Read the hard truths list. Missing file or bad shape means no invariants,
 * never a crash — the tailor simply gets no negative facts.
 */
export function loadInvariants(root: string): string[] {
  try {
    const raw = readFileSync(path.join(root, "content", "invariants.yml"), "utf8");
    return InvariantsFile.parse(yaml.load(raw)).invariants;
  } catch {
    return [];
  }
}

/** One track's skills as single items, in file order. Missing file means none. */
export function loadSkills(root: string, track: string): string[] {
  try {
    const raw = readFileSync(path.join(root, "content", "skills.yml"), "utf8");
    const lines = SkillsFile.parse(yaml.load(raw))[track] ?? [];
    return lines.flatMap((l) => l.split(/,\s*/)).filter((s) => s.length > 0);
  } catch {
    return [];
  }
}

/** The track's approved summaries, or none when there is no such file. */
export function loadSummaries(root: string, track: string): ApprovedSummary[] {
  const file = path.join(root, "content", "summaries.yml");
  if (!existsSync(file)) return [];
  return SummariesFile.parse(yaml.load(readFileSync(file, "utf8")))
    .summaries.filter((s) => s.track === track)
    .map((s) => ({
      id: s.id,
      text: s.text,
      skills: s.skills,
      backedBy: s.backed_by,
      displaySkills: s.display_skills,
    }));
}

/** What a stack calls a skill when it doesn't use the skill's own name. */
const ALSO_SHOWN_BY: Record<string, string[]> = {
  "C/C++": ["C", "C++"],
  "C#": [".NET"],
  NodeJS: ["Node", "Express"],
  SQL: ["Postgres", "SQLite", "DuckDB"],
};

/**
 * An approved summary with "{skills}" filled in: what the posting asks for,
 * as long as a project on the page shows it.
 */
export function summaryFor(
  summary: ApprovedSummary,
  asked: string[],
  bullets: BulletRef[],
  library: LibraryProject[],
): string {
  // "Next.js 16" and "C++23" are versions of the same skill.
  const stacks = library
    .filter((p) => bullets.some((b) => b.project === p.id))
    .flatMap((p) => (p.stack ?? "").split(/,\s*/).map((s) => s.replace(/\s*\d+$/, "")));
  const shown = (skill: string): boolean =>
    [skill, ...(ALSO_SHOWN_BY[skill] ?? [])].some((name) => stacks.includes(name));
  const named = [...new Set(asked)].filter(shown).slice(0, 4);
  for (const skill of [...summary.skills.filter(shown), ...summary.skills]) {
    if (named.length < 2 && !named.includes(skill)) named.push(skill);
  }
  const last = named.pop() ?? "";
  const list =
    named.length > 1 ? `${named.join(", ")}, and ${last}` : [...named, last].join(" and ");
  return summary.text.replace("{skills}", list);
}

/**
 * Rewords one bullet in content/projects.yml, leaving every other byte, and
 * keeps the old file in .jat/backups.
 *
 * @returns puts the old file back
 */
export function rewordBullet(root: string, project: string, id: string, text: string): () => void {
  const file = path.join(root, "content", "projects.yml");
  const before = readFileSync(file, "utf8");
  const lines = before.split("\n");
  const from = lines.indexOf(`  - id: ${project}`);
  const next = lines.findIndex((l, i) => i > from && l.startsWith("  - id: "));
  const bullet = lines.indexOf(`      - id: ${id}`, from);
  const at = lines.findIndex((l, i) => i > bullet && l.startsWith("        text: "));
  const end = next === -1 ? lines.length : next;
  if (from === -1 || bullet === -1 || bullet > end || at === -1 || at > end) {
    throw new Error("couldn't find that bullet in projects.yml");
  }
  lines[at] = `        text: ${JSON.stringify(text)}`;
  const now = loadLibraryFrom(lines.join("\n"));
  const was = loadLibraryFrom(before);
  const changed = now.flatMap((p, i) =>
    p.bullets.filter((b, j) => b.text !== was[i].bullets[j].text).map((b) => `${p.id}:${b.id}`),
  );
  if (changed.some((c) => c !== `${project}:${id}`)) throw new Error("that would change more");
  const backups = path.join(root, ".jat", "backups");
  mkdirSync(backups, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  writeFileSync(path.join(backups, `projects-${stamp}.yml`), before);
  writeFileSync(file, lines.join("\n"));
  return () => writeFileSync(file, before);
}

/** Read each time so both drafting and rewriting see edits to the same checklist. */
export function loadTailoringNotes(root: string): string {
  return ["templates/resume-checklist.md", "content/tailoring.md"]
    .map((file) => path.join(root, file))
    .filter((file) => existsSync(file))
    .map((file) => readFileSync(file, "utf8").trim())
    .filter(Boolean)
    .join("\n\n");
}

/**
 * Read the master bullet library. Unknown keys (e.g. `track`) are ignored.
 */
export function loadLibrary(root: string): LibraryProject[] {
  const excluded = exclusions(root);
  return loadLibraryFrom(readFileSync(path.join(root, "content", "projects.yml"), "utf8")).map(
    (p) => ({
      ...p,
      excluded: excluded.has(p.id),
    }),
  );
}

const exclusionsPath = (root: string) => path.join(root, ".jat", "excluded-projects.json");

export function exclusions(root: string): Set<string> {
  const file = exclusionsPath(root);
  if (!existsSync(file)) return new Set();
  try {
    return new Set(z.array(z.string()).parse(JSON.parse(readFileSync(file, "utf8"))));
  } catch {
    throw new Error("Check .jat/excluded-projects.json before choosing projects.");
  }
}

export function setProjectExcluded(root: string, id: string, excluded: boolean): void {
  const library = loadLibrary(root);
  if (!library.some((p) => p.id === id))
    throw new Error("Unknown project. Run ja projects to see the IDs.");
  const blocked = exclusions(root);
  if (excluded) blocked.add(id);
  else blocked.delete(id);
  writeFileSafely(exclusionsPath(root), JSON.stringify([...blocked].sort(), null, 2) + "\n");
}

/** What new choices are made from. Saved resumes can still use a retired bullet. */
export function inUse(library: LibraryProject[]): LibraryProject[] {
  return library
    .filter((p) => !p.excluded)
    .map((p) => ({
      ...p,
      bullets: p.bullets.filter((b) => !b.retired && !b.text.includes("TODO")),
    }))
    .filter((p) => p.bullets.length > 0);
}

/** A summary is a choice of projects too. All its supporting bullets must be eligible. */
export function availableSummaries(
  root: string,
  track: string,
  eligible: LibraryProject[],
): ApprovedSummary[] {
  const keys = new Set(eligible.flatMap((p) => p.bullets.map((b) => p.id + ":" + b.id)));
  return loadSummaries(root, track).filter((s) => s.backedBy.every((k) => keys.has(k)));
}

function loadLibraryFrom(raw: string): LibraryProject[] {
  const parsed = ProjectsFile.parse(yaml.load(raw));
  return parsed.projects.map((p) => ({
    id: p.id,
    name: p.name,
    stack: p.stack,
    context: p.context,
    overview: p.overview,
    impactOrder: p.impact_order,
    bullets: p.bullets.map((b) => ({ id: b.id, text: b.text, retired: b.retired })),
  }));
}

/**
 * Find the tracked application whose `job.md` records the given posting URL.
 * Reads front-matter, not the CSV — one source of truth for the lookup.
 * A recycled URL (rolling intakes) matches every term's folder; folders
 * sort newest-first, so the current application wins.
 *
 * @returns repo-relative folder, or `null` when the URL was never captured
 */
export function findByUrl(root: string, url: string): string | null {
  const want = canonicalPostingUrl(url.trim());
  if (!want) return null;
  let entries: string[];
  try {
    entries = readdirSync(path.join(root, "applications"));
  } catch {
    return null;
  }
  entries = entries
    .filter((e) => !e.startsWith("."))
    .sort()
    .reverse();
  for (const e of entries) {
    try {
      const job = readFileSync(path.join(root, "applications", e, "job.md"), "utf8");
      const m = /^url:\s*"([^"]*)"/m.exec(job);
      if (m && canonicalPostingUrl(m[1]) === want) return `applications/${e}`;
    } catch {
      continue;
    }
  }
  return null;
}

/**
 * Saved job.md body (posting text after the front-matter block) for a
 * tracked folder. `null` when the file is missing or unparsable — the
 * caller then treats the posting as changed, which keeps the form.
 */
export function readSavedDescription(root: string, folder: string): string | null {
  try {
    const job = readFileSync(path.join(root, folder, "job.md"), "utf8");
    const lines = job.split("\n");
    if (lines[0] !== "---") return job.trim() || null;
    const end = lines.indexOf("---", 1);
    if (end === -1) return null;
    const body = lines
      .slice(end + 1)
      .join("\n")
      .trim();
    return body || null;
  } catch {
    return null;
  }
}
