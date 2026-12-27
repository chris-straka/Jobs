import { normalizeFalsePositiveEntry } from "@jat/shared/deny";

export interface PageCandidate {
  source: string;
  text: string;
}

export interface PostingSignals {
  /** The page carries JobPosting data, the kind search engines read. */
  hasJobData: boolean;
  /** Labels of the page's buttons and links. */
  labels: string[];
  url: string;
  title: string;
  description: string;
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
 * Labels that apply for a job. Narrower than {@link APPLY_TEXT}, which only
 * watches clicks on postings already saved: here "Apply filters", "Apply
 * coupon" and "How to apply" must not count.
 */
const APPLY_LABEL =
  /^(easy |quick |1-click )?apply( (now|here|today|online|directly|externally|manually|(for|to) (this|the|our) .*|(with|on|via|at|through) .*))?\W*$|^(submit|start|begin|continue) (your |an |my |the )?(job )?application\W*$|^i'?m interested\W*$/i;

/**
 * The apply button of a job you apply for on LinkedIn or Indeed itself. The
 * rest say "Apply" or "Apply on company site". LinkedIn's search filter has
 * the same words, but calls itself a filter.
 */
export function isEasyApply(label: string, ariaLabel: string): boolean {
  return /^(easy apply|apply with indeed)$/i.test(cleanText(label)) && !/filter/i.test(ariaLabel);
}

/** Hosts that carry nothing but job postings and their application forms. */
const JOB_HOST =
  /^(jobs?|careers?|apply|recruiting|boards|job-boards)\.|\.?(greenhouse\.io|lever\.co|ashbyhq\.com|workable\.com|smartrecruiters\.com|jobvite\.com|pinpointhq\.com|myworkdayjobs\.com|breezy\.hr|recruitee\.com|teamtailor\.com|applytojob\.com|bamboohr\.com|icims\.com|paylocity\.com|taleo\.net)$/;
const JOB_PATH =
  /\/(jobs?|careers?|vacanc(y|ies)|openings?|positions?|postings?|viewjob|join-us|work-with-us|(job|career|vacancy)[-_]?(listing|posting|detail|opening|description|offer|view|ad)s?|careers?[-_][^/]+)(\/|\.|$)/;
/** Writing about jobs, filed under a jobs-like address. */
const ARTICLE_PATH =
  /\/(blog|news|articles?|stories|guides?|docs?|wiki|forums?|questions?|advice)\//;

const ROLE_TITLE =
  /\b(jobs?|careers?|hiring|vacancy|posting|intern(ship)?|co-?op|engineer|developer|programmer|analyst|designer|manager|scientist|specialist|consultant|architect|administrator|coordinator|technician|devops|sre)s?\b/i;

/** Things postings say and discussions of jobs mostly don't. */
const POSTING_PHRASES = [
  /\b(key |your |main )?responsibilities\b/i,
  /\b(minimum|preferred|required|basic) (qualifications|skills|experience)\b|\bqualifications\s*(:|\n)/i,
  /\brequirements\s*(:|\n)/i,
  /\bwhat (you'?ll|you will) (do|bring|need|be doing)\b/i,
  /\babout (the|this) (role|job|position|opportunity)\b/i,
  /\b(we'?re|we are|is|are) (currently )?(hiring|looking for|seeking|recruiting)\b/i,
  /\b(job|employment) type\b|\b(full|part)[- ]time (position|role|job|permanent|contract)\b/i,
  /\b(salary|pay|compensation) range\b|\bcompetitive salary\b/i,
  /\bequal[- ]opportunity employer\b|\breasonable accommodations?\b/i,
  /\b(send|email|submit) (us )?(your|a) (cv|resume|résumé|cover letter)\b/i,
  /\b(ideal|successful) candidate\b|\bonly (shortlisted|selected) (candidates|applicants)\b/i,
  /\b(reports?|reporting) to\b.{0,60}\b(manager|director|lead|head|vp|cto)\b/i,
];

/** Whether the address itself says "job posting". */
export function isJobUrl(rawUrl: string): boolean {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return false;
  }
  const path = url.pathname.toLowerCase();
  if (ARTICLE_PATH.test(path)) return false;
  return JOB_HOST.test(url.hostname.toLowerCase()) || JOB_PATH.test(path);
}

/**
 * Whether this page is a job posting. The page's own JobPosting data
 * settles it; otherwise two different signs have to agree, because each one
 * alone turns up elsewhere (a docs page titled "Developer guide", a filter
 * panel's Apply button). Length is not a sign: real postings can be three
 * lines long, and forum threads can go on forever.
 *
 * @returns verdict plus the reasons, so false positives stay debuggable
 */
export function postingSignals(s: PostingSignals): SignalResult {
  if (s.hasJobData) return { isPosting: true, reasons: ["job data"] };
  const reasons: string[] = [];
  if (s.labels.some((l) => APPLY_LABEL.test(cleanText(l)))) reasons.push("apply button");
  if (isJobUrl(s.url)) reasons.push("job address");
  if (ROLE_TITLE.test(s.title)) reasons.push("posting-like title");
  if (POSTING_PHRASES.filter((re) => re.test(s.description)).length >= 2)
    reasons.push("posting wording");
  return { isPosting: reasons.length >= 2, reasons };
}

/**
 * The entry a "This page" mute stores: host+path, so muting `…/dashboard/`
 * never mutes `…/jobs/…` on the same host. Root pages collapse to the bare
 * host.
 */
export function entryForFalsePositive(rawUrl: string, fallbackHost: string): string | null {
  return normalizeFalsePositiveEntry(rawUrl) ?? normalizeFalsePositiveEntry(fallbackHost);
}

/**
 * Pure pick: the longest candidate wins, title as fallback. A short one
 * still counts when it says more than the title does, because some real
 * postings are only a few lines.
 *
 * @param title `document.title`, used when no candidate is substantial
 * @param candidates raw text grabs with their source selector
 * @returns posting text, one line per paragraph or bullet (or the title)
 */
export function pickDescription(title: string, candidates: PageCandidate[]): string {
  const fallback = cleanText(title);
  const longest = candidates
    .map((c) => dropJunkLines(c.text))
    .sort((a, b) => b.length - a.length)[0];
  return longest !== undefined && longest.length > fallback.length + 40 ? longest : fallback;
}

/** LinkedIn ends a job's page with other jobs and its footer. */
export function withoutMoreJobs(text: string): string {
  return text.split(/^More jobs$/m)[0].trimEnd();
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

const ANALYST =
  /\b(?:analysts?|help ?desk|service desk|(?:it|technical|desktop|application) support|systems? administrators?)\b/gi;
const ENGINEER =
  /\b(?:(?:software|web|back-?end|front-?end|full[- ]?stack|data|ml|platform|cloud|devops|mobile) (?:engineer|developer)|developer|engineer|programmer|swe)s?\b/gi;

/**
 * Which resume fits: systems analyst (csa) or software engineer (swe). The
 * title decides, since plenty of engineering jobs "work with analysts". Only
 * a title that names neither, like "Graduate Programme", leaves it to which
 * the text mentions more.
 */
export function detectTrack(title: string, description: string): "swe" | "csa" {
  const count = (text: string, pattern: RegExp): number => text.match(pattern)?.length ?? 0;
  // "Programmer Analyst" is analyst work; "Software Engineer, Analyst Tools" isn't.
  if (/\bsoftware (?:engineer|developer)/i.test(title)) return "swe";
  if (count(title, ANALYST) > 0) return "csa";
  if (count(title, ENGINEER) > 0) return "swe";
  return count(description, ANALYST) > count(description, ENGINEER) ? "csa" : "swe";
}

export type RegionCode = "us" | "ca" | "uk";

const PROVINCE = "AB|BC|MB|NB|NL|NS|ON|PE|QC|SK";
/** Without IN, OR, ME, HI, OK and OH, which are also words in capitals. */
const STATE =
  "AL|AK|AZ|AR|CO|CT|DE|DC|FL|GA|ID|IL|IA|KS|KY|LA|MD|MA|MI|MN|MS|MO|MT|NE|NV|NH|NJ|NM|NY|NC|ND|PA|RI|SC|SD|TN|TX|UT|VT|VA|WA|WV|WI|WY";

const REGION_SIGNALS: { region: RegionCode; patterns: RegExp[] }[] = [
  {
    region: "ca",
    patterns: [
      /canada|canadian/i,
      /\btoronto\b|\bvancouver\b|\bcalgary\b|\bedmonton\b|\bottawa\b|\bmontr[eé]al\b|\bwinnipeg\b|\bhalifax\b|\bmississauga\b|\bsaskatoon\b/i,
      /\bontario\b|\bqu[eé]bec\b|\balberta\b|british columbia|\bmanitoba\b|\bsaskatchewan\b|nova scotia|new brunswick/i,
      new RegExp(`, ?(?:${PROVINCE})\\b`),
      /\bCAD\b/,
    ],
  },
  {
    region: "us",
    patterns: [
      /united states|\bu\.?s\.?a\.?\b|\bU\.S\.|\b(?:in|the|within|across) US\b/i,
      /\bcalifornia\b|\btexas\b|\bflorida\b|\billinois\b|\bcolorado\b|\bmassachusetts\b/i,
      /\bnew york\b|\bseattle\b|\baustin\b|\bboston\b|\bchicago\b|\bdenver\b|\batlanta\b|san francisco|los angeles/i,
      // ", CA" is California, unless it ends "Calgary, AB, CA".
      new RegExp(`, ?(?:${STATE})\\b|(?<!, ?(?:${PROVINCE})), ?CA\\b`),
      /\bUSD\b/,
    ],
  },
  {
    region: "uk",
    patterns: [
      /united kingdom|\bbritain\b|\bengland\b|\bscotland\b|\bwales\b/i,
      /\blondon\b(?!, ?on)|\bmanchester\b|\bedinburgh\b|\bbirmingham\b|\bleeds\b|\bglasgow\b|\bbristol\b|\bbelfast\b|\bcardiff\b/i,
      /\bUK\b|\bU\.K\./,
      /£|\bGBP\b/,
    ],
  },
];

/**
 * Country from the site's address (.ca, .uk), then the posting's own words.
 * A lowercase "us" never matches: it's a pronoun. Ties and silence return
 * "", and the form asks.
 */
export function guessRegion(rawUrl: string, text: string): RegionCode | "" {
  let host = "";
  try {
    host = new URL(rawUrl).hostname.toLowerCase();
  } catch {
    // unparseable — score the text only
  }
  if (/\.ca$/.test(host)) return "ca";
  if (/\.uk$/.test(host)) return "uk";
  const scores = { us: 0, ca: 0, uk: 0 };
  for (const { region, patterns } of REGION_SIGNALS) {
    for (const p of patterns) if (p.test(text)) scores[region]++;
  }
  const ranked = (Object.keys(scores) as RegionCode[]).sort((a, b) => scores[b] - scores[a]);
  if (scores[ranked[0]] > scores[ranked[1]]) return ranked[0];
  // Job boards' own country sites, like uk.indeed.com.
  return (/^(ca|uk)\./.exec(host)?.[1] as RegionCode | undefined) ?? "";
}

/** Names end up in job.md's quoted header, so no quotes, and never a novel. */
function cleanName(raw: unknown): string {
  return typeof raw === "string" ? cleanText(raw.replace(/["\\]/g, "")).slice(0, 80) : "";
}

/** Every JobPosting anywhere in a parsed JSON-LD tree. */
function jobPostings(node: unknown): Record<string, unknown>[] {
  if (Array.isArray(node)) return node.flatMap(jobPostings);
  if (typeof node !== "object" || node === null) return [];
  const o = node as Record<string, unknown>;
  return [o["@type"]].flat().includes("JobPosting") ? [o] : jobPostings(o["@graph"]);
}

function parseJobPostings(jsonLd: string[]): Record<string, unknown>[] {
  return jsonLd.flatMap((raw) => {
    try {
      return jobPostings(JSON.parse(raw));
    } catch {
      return []; // malformed block — the others may still be fine
    }
  });
}

export function hasJobPosting(jsonLd: string[]): boolean {
  return parseJobPostings(jsonLd).length > 0;
}

/**
 * The employer as the page itself names it: the JobPosting data job boards
 * read, else LinkedIn's "Role | Company | LinkedIn" tab title. "" when the
 * page doesn't say.
 */
export function companyFromPage(jsonLd: string[], docTitle: string, url: string): string {
  for (const { hiringOrganization: org } of parseJobPostings(jsonLd)) {
    const name = cleanName(
      typeof org === "object" && org !== null ? (org as Record<string, unknown>).name : org,
    );
    if (name) return name;
  }
  if (/^https:\/\/([a-z]+\.)?linkedin\.com\/jobs\/view\//i.test(url)) {
    const segs = docTitle.split(" | ").map(cleanName);
    if (segs.length >= 3 && /^linkedin$/i.test(segs[segs.length - 1])) {
      return segs[segs.length - 2];
    }
  }
  return "";
}

const COUNTRY_NAMES: [RegionCode, RegExp][] = [
  ["ca", /^(ca|can|canada)$/i],
  ["us", /^(us|usa|united states( of america)?)$/i],
  ["uk", /^(uk|gb|gbr|united kingdom|great britain|england|scotland|wales|northern ireland)$/i],
];

/** The country in the page's JobPosting data; "" for none, several or another. */
export function countryFromPage(jsonLd: string[]): RegionCode | "" {
  const field = (node: unknown, key: string): unknown =>
    typeof node === "object" && node !== null ? (node as Record<string, unknown>)[key] : undefined;
  const found = parseJobPostings(jsonLd).flatMap((job) =>
    [job.jobLocation, job.applicantLocationRequirements].flat().flatMap((place) => {
      const country = field(field(place, "address"), "addressCountry") ?? place;
      const name = typeof country === "string" ? country : field(country, "name");
      return typeof name === "string" ? [name.trim()] : [];
    }),
  );
  const codes = new Set(
    found.map((name) => COUNTRY_NAMES.find(([, pattern]) => pattern.test(name))?.[0] ?? ""),
  );
  return codes.size === 1 ? [...codes][0] : "";
}

/** Lowercase letters and digits only, so spellings of one name compare equal. */
function squash(s: string): string {
  return s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
}

/** Whether a posting sits on the employer's own site, not a job board's. */
export function isOwnSite(rawUrl: string, company: string): boolean {
  if (!URL.canParse(rawUrl)) return false;
  const labels = new URL(rawUrl).hostname.split(".").slice(0, -1);
  if (labels.length > 1 && /^(co|com|org|net|ac|gov)$/.test(labels.at(-1)!)) labels.pop();
  const site = squash(labels.at(-1) ?? "");
  const name = squash(company.replace(/^the /i, ""));
  if (!site || !name) return false;
  const [short, long] = site.length < name.length ? [site, name] : [name, site];
  return long.startsWith(short) || (short.length > 3 && long.includes(short));
}

/**
 * A URL only gives "anovaexploration"; the page spells it "Anova Exploration".
 * Takes the shortest page name that starts with the guess, else the guess.
 */
export function respellCompany(guess: string, names: string[]): string {
  const g = squash(guess);
  if (!g) return "";
  const hit = names
    .map((n) => cleanName(n).replace(/\s+(careers|jobs)$/i, ""))
    .filter((n) => squash(n).startsWith(g))
    .sort((a, b) => a.length - b.length)[0];
  return hit ?? guess[0].toUpperCase() + guess.slice(1);
}
