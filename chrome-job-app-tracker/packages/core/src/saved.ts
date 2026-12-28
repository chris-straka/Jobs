import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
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
