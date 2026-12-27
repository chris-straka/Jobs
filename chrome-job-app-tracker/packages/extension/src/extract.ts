export interface PageCandidate {
  source: string;
  text: string;
}

export interface PostingSignals {
  hasApplyButton: boolean;
  descriptionLength: number;
  title: string;
}

export interface SignalResult {
  isPosting: boolean;
  reasons: string[];
}

/** Collapse whitespace — posting text arrives with layout noise. */
export function cleanText(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

const CODE_REMNANT = /\$\(|jQuery|<!\[CDATA|\]\]>/;
const BOILERPLATE_LINE =
  /^(opens? in a new (tab|window)\.?|skip to main content|loading\.{3}|apply now\s*»?|view all jobs|find similar jobs:?\s*|create alerts?|show more options|share( this (job|posting))?|save( this)? job|print|home|back to .*|×)$/i;
const CHROME_SUBSTRING =
  /©|all rights reserved|^search by keyword|select how often|receive an? (job )?alerts?/i;
// Account/nav vocabulary shared by every ATS header (Taleo, Workday,
// Phenom all render language + login + profile links). One hit proves
// nothing — "Users sign in with SSO" is real prose — so a line dies on
// two distinct signals, never one.
const NAV_WORDS = [
  /view profile/i,
  /employee login/i,
  /\bsign in\b/i,
  /\blog ?in\b/i,
  /\blanguage\b/i,
  /join (our |the |your )?talent/i,
  /create (your |an )?account/i,
];
const COOKIE_WORD = /cookies?/i;
// Banner language, not posting language: a consent-tooling role can say
// "cookie consent" on one line, so a third notice-word is required.
const CONSENT_WORD = /accept|consent|preferen|opt.?out|privacy|banner|polic/i;
const NOTICE_WORD =
  /we use|this (site|website)|your (browser|experience|privacy|choices)|all cookies|manage/i;

/** True when a raw text line is scraper junk, not posting content. */
export function isJunkLine(line: string): boolean {
  const t = line.trim();
  if (!t) return true;
  if (CODE_REMNANT.test(t) || BOILERPLATE_LINE.test(t) || CHROME_SUBSTRING.test(t)) return true;
  if (NAV_WORDS.filter((re) => re.test(t)).length >= 2) return true;
  return COOKIE_WORD.test(t) && CONSENT_WORD.test(t) && NOTICE_WORD.test(t);
}

/**
 * Drop junk lines and collapse consecutive repeats ("Opens in a new
 * tab." × 4), so boilerplate can't inflate a candidate past the substance
 * threshold. Lines are kept, with one blank line between paragraphs.
 */
export function dropJunkLines(text: string): string {
  const out: string[] = [];
  let gap = false;
  for (const line of text.split("\n")) {
    const t = cleanText(line);
    if (!t) gap = true;
    // A bullet is judged by its words: "- Share" is a share button.
    if (isJunkLine(t.replace(/^- /, ""))) continue;
    if (out.length > 0 && out[out.length - 1] === t) continue;
    if (gap && out.length > 0) out.push("");
    gap = false;
    out.push(t);
  }
  return out.join("\n");
}

/**
 * Matches clickable apply controls: "Apply now", "Easy Apply", "Submit
 * application". The verb must stand alone — bare-noun labels like a docs
 * sidebar's "Application" or "macOS Application Bundle" link are navigation,
 * not a call to action, and must not count.
 */
export const APPLY_TEXT = /\bapply\b|submit.*application/i;

/**
 * Heuristic page classifier. Each signal is weak alone (your old extension
 * proved that) — a page counts as a posting on an apply button plus
 * substance, or on any two signals agreeing.
 *
 * @param s observable page signals
 * @returns verdict plus the reasons, so false positives stay debuggable
 */
export function postingSignals(s: PostingSignals): SignalResult {
  const reasons: string[] = [];
  if (s.hasApplyButton) reasons.push("apply button");
  if (s.descriptionLength >= 800) reasons.push("long description");
  if (/job|career|hiring|posting|engineer|analyst|developer/i.test(s.title))
    reasons.push("posting-like title");
  const isPosting = (s.hasApplyButton && s.descriptionLength >= 200) || reasons.length >= 2;
  return { isPosting, reasons };
}

/** Aggregators never get the pill — hiring.cafe links out, it isn't a posting. */
const BUILT_IN_DENIED = /(hiring\.cafe|hiringcafe\.com)$/;

/**
 * Mirror of `normalizeFalsePositiveEntry` in `@jat/shared` (`urls.ts` is
 * the canonical copy): this file stays shared-free so the content bundle
 * stays tiny. Keep the two in sync — a bare host mutes the whole host,
 * `host/path` mutes only that path and its children.
 */
export function normalizeFalsePositiveEntry(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  let t = raw.trim();
  if (!t || /\s/.test(t)) return null;
  const scheme = t.match(/^([a-zA-Z][a-zA-Z0-9+.-]*):\/\/(.*)$/);
  if (scheme) {
    if (!/^https?$/i.test(scheme[1])) return null;
    t = scheme[2];
  }
  const hostEnd = t.search(/[/?#]/);
  let host = (hostEnd === -1 ? t : t.slice(0, hostEnd)).toLowerCase().replace(/\.$/, "");
  const colon = host.indexOf(":");
  if (colon !== -1) host = host.slice(0, colon);
  if (!host || /[%/:]/.test(host) || !/^[a-z0-9.-]+$/.test(host)) return null;
  let entryPath = hostEnd === -1 ? "" : t.slice(hostEnd);
  const pathEnd = entryPath.search(/[?#]/);
  if (pathEnd !== -1) entryPath = entryPath.slice(0, pathEnd);
  entryPath = entryPath.toLowerCase().replace(/\/+$/, "");
  if (!entryPath) return host;
  if (!entryPath.startsWith("/")) entryPath = `/${entryPath}`;
  return `${host}${entryPath}`;
}

function splitEntry(entry: string): { host: string; path: string | null } {
  const slash = entry.indexOf("/");
  if (slash === -1) return { host: entry, path: null };
  return { host: entry.slice(0, slash), path: entry.slice(slash) };
}

function normalizePath(p: string): string {
  const clean = p.toLowerCase().replace(/\/+$/, "");
  return clean.startsWith("/") ? clean || "/" : `/${clean}`;
}

/** Whether one entry covers this host+path (segment-boundary prefix). */
function entryCovers(host: string, path: string, rawEntry: string): boolean {
  const entry = normalizeFalsePositiveEntry(rawEntry);
  if (!entry) return false;
  const { host: eHost, path: ePath } = splitEntry(entry);
  if (host !== eHost) return false;
  if (ePath === null) return true;
  return path === ePath || path.startsWith(`${ePath}/`);
}

/**
 * @param host hostname, e.g. from `new URL(url).hostname` (case-insensitive)
 * @param denyList entries the user flagged via "False positive" (bare
 * hosts mute the whole host, `host/path` entries only that subtree)
 * @param path current pathname — defaults to `/`, which only bare-host
 * entries cover
 * @returns true when the pill must stay hidden here
 */
export function isDenied(host: string, denyList: string[], path = "/"): boolean {
  const h = host.toLowerCase();
  if (BUILT_IN_DENIED.test(h)) return true;
  const p = normalizePath(path);
  return denyList.some((d) => entryCovers(h, p, d));
}

/**
 * URL form of {@link isDenied}: parses the page URL, then matches entries.
 * Unparseable and non-http(s) URLs are never denied.
 */
export function isDeniedUrl(rawUrl: string, denyList: string[]): boolean {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return false;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return false;
  return isDenied(url.hostname, denyList, url.pathname);
}

/**
 * The entry a "False positive" report stores for this page: host+path, so
 * muting `…/dashboard/` never mutes `…/jobs/…` on the same host. Root
 * pages collapse to the bare host (whole-host mute, as before).
 */
export function entryForFalsePositive(rawUrl: string, fallbackHost: string): string | null {
  return normalizeFalsePositiveEntry(rawUrl) ?? normalizeFalsePositiveEntry(fallbackHost);
}

/**
 * Pure pick: longest substantial candidate wins, title as fallback.
 *
 * @param title `document.title`, used when no candidate is substantial
 * @param candidates raw text grabs with their source selector
 * @returns posting text, one line per paragraph or bullet (or the title)
 */
export function pickDescription(title: string, candidates: PageCandidate[]): string {
  const texts = candidates
    .map((c) => dropJunkLines(c.text))
    .filter((t) => t.length >= 200)
    .sort((a, b) => b.length - a.length);
  return texts[0] ?? cleanText(title);
}

const ROLE_WORDS =
  /engineer|developer|analyst|designer|manager|intern|student|scientist|specialist|consultant|architect|administrator|coordinator|assistant|devops/i;

/**
 * Pure title clean: a trailing " | Site" / " - Site" suffix goes only when
 * another segment names the role, so both "Role | Company" and
 * "Company - Role" resolve to the role.
 */
export function cleanTitle(raw: string): string {
  const t = cleanText(raw);
  const segs = t
    .split(/\s+[|\-–—]\s+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
  if (segs.length < 2) return t;
  return segs.find((s) => ROLE_WORDS.test(s)) ?? segs[0];
}

/** Pure title pick: first h1 wins, then og:title, then document.title. */
export function pickTitle(h1: string, og: string, docTitle: string): string {
  const raw = [h1, og, docTitle].map(cleanText).find((t) => t.length > 0) ?? "";
  return cleanTitle(raw);
}

/**
 * Track from the posting itself: analyst work is CSA, everything else SWE.
 * A prefill guess, not a verdict — the field stays editable in resume.typ.
 */
/**
 * Same posting, or a recycled URL? Compares the live extraction against the
 * saved job.md body, ignoring whitespace and bullet marks: postings saved
 * before line breaks were kept ran their paragraphs together. Strict on
 * purpose: a
 * false "changed" just shows the form, while a false "same" would hide it.
 */
export function samePostingText(live: string, saved: string | null): boolean {
  if (!saved) return false;
  const norm = (s: string): string => s.replace(/^\s*- /gm, "").replace(/\s+/g, "");
  const a = norm(live);
  return a !== "" && a === norm(saved);
}

export function detectTrack(title: string, description: string): "swe" | "csa" {
  return /analyst/i.test(`${title} ${description}`) ? "csa" : "swe";
}

const REGION_SIGNALS: { region: "us" | "ca" | "uk"; patterns: RegExp[] }[] = [
  {
    region: "ca",
    patterns: [
      /canada|canadian/i,
      /\btoronto\b|\bvancouver\b|\bcalgary\b|\bedmonton\b|\bottawa\b|\bmontreal\b|\bwinnipeg\b|\bhalifax\b/i,
      /\bontario\b|\bquebec\b|\balberta\b|british columbia|\bmanitoba\b|\bsaskatchewan\b|nova scotia|new brunswick/i,
    ],
  },
  {
    region: "us",
    patterns: [
      /united states|\bu\.?s\.?a\.?\b/i,
      /\bcalifornia\b|\btexas\b|\bflorida\b|\billinois\b|\bcolorado\b|\bmassachusetts\b/i,
      /\bnew york\b|\bseattle\b|\baustin\b|\bboston\b|\bchicago\b|\bdenver\b|\batlanta\b/i,
    ],
  },
  {
    region: "uk",
    patterns: [
      /united kingdom|\bbritain\b|\bengland\b|\bscotland\b|\bwales\b/i,
      /\blondon\b|\bmanchester\b|\bedinburgh\b|\bbirmingham\b|\bleeds\b|\bglasgow\b/i,
    ],
  },
];

/**
 * Region prefill from URL suffix (.ca/.uk fast path) then posting-text
 * scoring. Bare "us" never matches — it's a pronoun. Ties and silence
 * return "" and the caller falls back to the default.
 */
export function guessRegion(rawUrl: string, text: string): "us" | "ca" | "uk" | "" {
  let host = "";
  try {
    host = new URL(rawUrl).hostname.toLowerCase();
  } catch {
    // unparseable — score the text only
  }
  if (/\.ca$/.test(host)) return "ca";
  if (/\.co\.uk$|\.uk$/.test(host)) return "uk";
  const scores = { us: 0, ca: 0, uk: 0 };
  for (const { region, patterns } of REGION_SIGNALS) {
    for (const p of patterns) if (p.test(text)) scores[region]++;
  }
  const ranked = (Object.keys(scores) as ("us" | "ca" | "uk")[]).sort(
    (a, b) => scores[b] - scores[a],
  );
  if (scores[ranked[0]] === 0 || scores[ranked[0]] === scores[ranked[1]]) return "";
  return ranked[0];
}

/** Names end up in job.md's quoted header, so no quotes, and never a novel. */
function cleanName(raw: unknown): string {
  return typeof raw === "string" ? cleanText(raw.replace(/["\\]/g, "")).slice(0, 80) : "";
}

/** The first JobPosting's employer anywhere in a parsed JSON-LD tree. */
function hiringOrg(node: unknown): string {
  if (Array.isArray(node)) {
    for (const n of node) {
      const name = hiringOrg(n);
      if (name) return name;
    }
    return "";
  }
  if (typeof node !== "object" || node === null) return "";
  const o = node as Record<string, unknown>;
  if ([o["@type"]].flat().includes("JobPosting")) {
    const org = o.hiringOrganization;
    return cleanName(
      typeof org === "object" && org !== null ? (org as Record<string, unknown>).name : org,
    );
  }
  return hiringOrg(o["@graph"]);
}

/**
 * The employer as the page itself names it: the JobPosting data job boards
 * read, else LinkedIn's "Role | Company | LinkedIn" tab title. "" when the
 * page doesn't say.
 */
export function companyFromPage(jsonLd: string[], docTitle: string, url: string): string {
  for (const raw of jsonLd) {
    try {
      const name = hiringOrg(JSON.parse(raw));
      if (name) return name;
    } catch {
      // malformed block — try the next
    }
  }
  if (/^https:\/\/([a-z]+\.)?linkedin\.com\/jobs\/view\//i.test(url)) {
    const segs = docTitle.split(" | ").map(cleanName);
    if (segs.length >= 3 && /^linkedin$/i.test(segs[segs.length - 1])) {
      return segs[segs.length - 2];
    }
  }
  return "";
}

/**
 * A URL only gives "anovaexploration"; the page spells it "Anova Exploration".
 * Takes the shortest page name that starts with the guess, else the guess.
 */
export function respellCompany(guess: string, names: string[]): string {
  const squash = (s: string): string => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
  const g = squash(guess);
  if (!g) return "";
  const hit = names
    .map((n) => cleanName(n).replace(/\s+(careers|jobs)$/i, ""))
    .filter((n) => squash(n).startsWith(g))
    .sort((a, b) => a.length - b.length)[0];
  return hit ?? guess[0].toUpperCase() + guess.slice(1);
}
