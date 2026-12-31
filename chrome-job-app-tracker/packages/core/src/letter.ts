import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, renameSync, rmSync } from "node:fs";
import path from "node:path";
import { Region, type LetterResponse } from "@jat/shared";
import { z } from "zod";
import { compileOnePage, defaultRunner } from "./build.js";
import { readApplicationStatus } from "./status.js";
import { writeFileSafely } from "./write.js";

/** The file that gets sent. */
export const LETTER_PDF = "chris-straka-cover-letter.pdf";
const LETTER_TYP = "cover-letter.typ";
const LETTER_DATA = "cover-letter.json";

const TYP = `#import "../../templates/letter.typ": letter

#letter(json("${LETTER_DATA}"))
`;

const LetterFile = z.object({ to: z.string(), body: z.string() });

/** A field of job.md's front matter. */
export function jobField(root: string, folder: string, name: string): string {
  const head = readFileSync(path.join(root, folder, "job.md"), "utf8").split("\n---\n")[0];
  return new RegExp(`^${name}:\\s*"?(.*?)"?\\s*$`, "m").exec(head)?.[1].replace(/\\"/g, '"') ?? "";
}

export function letterPdfPath(root: string, folder: string): string | null {
  const pdf = path.join(root, folder, LETTER_PDF);
  return existsSync(pdf) ? pdf : null;
}

export function readLetter(root: string, folder: string): LetterResponse {
  const dir = path.join(root, folder);
  const data = path.join(dir, LETTER_DATA);
  const ours = existsSync(data);
  const { to, body } = ours
    ? LetterFile.parse(JSON.parse(readFileSync(data, "utf8")))
    : { to: "Hiring Team", body: "" };
  // One written by hand has layout and words this app can't take apart.
  const locked =
    readApplicationStatus(root, folder) !== "draft"
      ? "Already applied, so this letter stays as it was sent."
      : !ours && existsSync(path.join(dir, LETTER_TYP))
        ? "This letter was written by hand, so edit its file instead."
        : undefined;
  return { to, body, locked, pdf: letterPdfPath(root, folder) !== null };
}

/**
 * Saves the words, then makes the PDF. Words are never lost to a failed build,
 * but no PDF is left behind that says something else or runs past one page.
 *
 * @throws when this letter can't be changed here
 */
export function saveLetter(
  root: string,
  folder: string,
  words: { to: string; body: string },
): LetterResponse {
  const { locked } = readLetter(root, folder);
  if (locked) throw new Error(locked);
  const dir = path.join(root, folder);
  const to = words.to.replace(/\s+/g, " ").trim() || "Hiring Team";
  const region = Region.parse(jobField(root, folder, "region"));
  const date = new Date().toLocaleDateString(region === "uk" ? "en-GB" : "en-US", {
    dateStyle: "long",
  });
  const data = { to, body: words.body, company: jobField(root, folder, "company"), region, date };
  writeFileSafely(path.join(dir, LETTER_DATA), `${JSON.stringify(data, null, 2)}\n`);
  const typ = path.join(dir, LETTER_TYP);
  writeFileSafely(typ, TYP);

  const out = path.join(dir, LETTER_PDF);
  const saved = { to, body: words.body };
  if (!words.body.trim()) {
    rmSync(out, { force: true });
    return { ...saved, pdf: false };
  }
  const candidate = path.join(dir, `.letter-${randomUUID()}.pdf`);
  try {
    const failed = compileOnePage(defaultRunner, root, typ, candidate, LETTER_TYP);
    if (!failed) {
      renameSync(candidate, out);
      return { ...saved, pdf: true };
    }
    rmSync(out, { force: true });
    const problem = /^\s*\d+ PAGES /.test(failed[0])
      ? "Longer than one page. There is no PDF until it fits."
      : failed.join(" ").trim().slice(0, 200);
    return { ...saved, pdf: false, problem };
  } finally {
    rmSync(candidate, { force: true });
  }
}
