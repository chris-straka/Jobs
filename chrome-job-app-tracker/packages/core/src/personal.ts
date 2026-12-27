import { readFileSync } from "node:fs";
import path from "node:path";
import yaml from "js-yaml";
import { z } from "zod";
import { defaultRunner } from "./build.js";

const Profile = z.object({
  name: z.string().min(1),
  email: z.string().min(1),
  phone: z.string().min(1),
  locations: z.record(z.string(), z.string()),
  work_auth: z.record(z.string(), z.string().nullable()),
});

type Profile = z.infer<typeof Profile>;

const squash = (s: string) => s.toLowerCase().replace(/\s+/g, " ");

/**
 * Why a shared resume must not leave this machine, or `null` when it is clean.
 * Looks at the finished PDF (text, metadata, links) for anything from the
 * profile and for any email, phone number, or web address. A PDF that can't
 * be read counts as not clean.
 */
export function personalDetail(root: string, pdf: string): string | null {
  let profile: Profile;
  try {
    profile = Profile.parse(
      yaml.load(readFileSync(path.join(root, "content", "profile.yml"), "utf8")),
    );
  } catch {
    return "could not read content/profile.yml to check it";
  }
  let found = "";
  for (const [tool, args] of [
    ["pdftotext", ["-q", pdf, "-"]],
    ["pdfinfo", [pdf]],
    ["pdfinfo", ["-url", pdf]],
  ] as const) {
    const r = defaultRunner(tool, [...args]);
    if (r.status !== 0) return `could not check it with ${tool} (brew install poppler)`;
    found += `\n${r.output.replaceAll(pdf, "")}`;
  }
  return detailIn(found, profile);
}

/** The first personal detail in the text, as a reason, or `null`. */
export function detailIn(raw: string, profile: Profile): string | null {
  const text = squash(raw);
  const words = new Set(text.split(/[^\p{L}\p{N}]+/u));
  if (
    squash(profile.name)
      .split(" ")
      .some((w) => words.has(w))
  )
    return "it has your name";
  if (/[^\s@]+@[^\s@]+\.[a-z]/.test(text) || text.includes(squash(profile.email)))
    return "it has an email address";
  const phone = profile.phone.replace(/\D/g, "").slice(-10);
  if (
    /\(?\b\d{3}\)?[ .-]\d{3}[ .-]\d{4}\b/.test(text) ||
    (phone && text.replace(/[\s().+-]/g, "").includes(phone))
  )
    return "it has a phone number";
  if (Object.values(profile.locations).some((l) => text.includes(squash(l))))
    return "it has your location";
  if (Object.values(profile.work_auth).some((l) => l && text.includes(squash(l))))
    return "it has your work authorization";
  if (/https?:\/\/|www\.|\b(github|linkedin)\.com|\.github\.io/.test(text))
    return "it has a web address";
  return null;
}
