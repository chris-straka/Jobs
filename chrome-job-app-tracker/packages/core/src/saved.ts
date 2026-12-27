import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { RESUME_PDF, withToolPath } from "./build.js";

/** The finished resume in an application folder, or null before a build. */
export function resumePdfPath(root: string, folder: string): string | null {
  const pdf = path.join(root, folder, RESUME_PDF);
  return existsSync(pdf) ? pdf : null;
}

/**
 * A picture of the finished PDF itself, not of its source, so what is shown
 * is what would be sent.
 *
 * @throws when typst is missing or can't read the PDF
 */
export function resumePicture(pdf: string): Buffer {
  const page =
    "#set page(width: auto, height: auto, margin: 0pt)\n" +
    `#image("/${path.basename(pdf)}", alt: "resume")`;
  const r = spawnSync(
    "typst",
    ["compile", "--root", path.dirname(pdf), "--ppi", "170", "--format", "png", "-", "-"],
    { input: page, env: withToolPath(), maxBuffer: 32 * 1024 * 1024 },
  );
  if (r.status !== 0) throw new Error(`no picture of the resume: ${r.stderr?.toString() ?? ""}`);
  return r.stdout;
}

const POINTS_TITLE = "## From the posting";

/** What the posting asks for, kept in notes.md; the applicant's own notes stay out. */
export function readPoints(root: string, folder: string): string[] {
  const file = path.join(root, folder, "notes.md");
  if (!existsSync(file)) return [];
  const [, part = ""] = readFileSync(file, "utf8").split(`${POINTS_TITLE}\n`);
  return part
    .split(/^## /m)[0]
    .split("\n")
    .filter((l) => l.startsWith("- "))
    .map((l) => l.slice(2).trim());
}

export function savePoints(root: string, folder: string, points: string[]): void {
  if (points.length === 0) return;
  const text = points.map((p) => `- ${p}`).join("\n");
  appendFileSync(path.join(root, folder, "notes.md"), `\n${POINTS_TITLE}\n${text}\n`);
}
