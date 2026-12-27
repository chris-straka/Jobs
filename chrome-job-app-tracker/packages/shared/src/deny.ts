/**
 * Which pages the extension's bar stays off. Dependency-free on purpose:
 * the content script bundles this file on its own (`@jat/shared/deny`).
 */

/** Sites that never host a job posting, whatever their pages talk about. */
export const NEVER_JOB_SITES: readonly string[] = [
  // Forums and reference
  "*.reddit.com",
  "news.ycombinator.com",
  "*.stackoverflow.com",
  "*.stackexchange.com",
  "*.quora.com",
  "*.wikipedia.org",
  "*.youtube.com",
  // Mail and chat, where a pasted posting is not the posting
  "mail.google.com",
  "outlook.live.com",
  "outlook.office.com",
  "outlook.office365.com",
  "outlook.cloud.microsoft",
  "chatgpt.com",
  "claude.ai",
  "gemini.google.com",
  // Search results
  "google.com/search",
  "google.ca/search",
  "google.co.uk/search",
  "bing.com/search",
  "duckduckgo.com",
  "search.brave.com",
  // Aggregators that only link out
  "*.hiring.cafe",
  "*.hiringcafe.com",
];

/** `*.com` and `*.co.uk` would mute half the web, so neither is an entry. */
function tooBroad(base: string): boolean {
  const labels = base.split(".");
  if (labels.length < 2 || labels.some((l) => l === "")) return true;
  return labels.length === 2 && /^(co|com|org|net|gov|ac|edu)$/.test(labels[0]);
}

/**
 * One false-positive entry, always lowercase, with no scheme, port, query,
 * hash, or trailing slash:
 *
 * - `example.com` covers that host (`www.` or not)
 * - `*.example.com` covers the host and every subdomain
 * - either form plus `/dashboard` covers only that path and its children
 *   (`/dashboard`, `/dashboard/x`, never `/dashboard-jobs`); `/dashboard/*`
 *   means the same
 *
 * @param raw host, host+path, wildcard, or full URL
 * @returns normalized entry, or `null` when no usable host can be read
 */
export function normalizeFalsePositiveEntry(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  let t = raw.trim();
  if (!t || /\s/.test(t)) return null;
  // Strip a scheme when present; only http(s) entries carry paths.
  const scheme = t.match(/^([a-zA-Z][a-zA-Z0-9+.-]*):\/\/(.*)$/);
  if (scheme) {
    if (!/^https?$/i.test(scheme[1])) return null;
    t = scheme[2];
  }
  // Host ends at the first /, ? (schemeless `host?x` form), or #.
  const hostEnd = t.search(/[/?#]/);
  let host = (hostEnd === -1 ? t : t.slice(0, hostEnd)).toLowerCase().replace(/\.$/, "");
  // A port identifies the visit, never the scope — drop it.
  const colon = host.indexOf(":");
  if (colon !== -1) host = host.slice(0, colon);
  const wild = host.startsWith("*.");
  const base = wild ? host.slice(2) : host;
  if (!base || !/^[a-z0-9.-]+$/.test(base)) return null;
  if (wild && tooBroad(base)) return null;
  let path = hostEnd === -1 ? "" : t.slice(hostEnd);
  // Query and hash never scope a mute.
  const pathEnd = path.search(/[?#]/);
  if (pathEnd !== -1) path = path.slice(0, pathEnd);
  path = path.toLowerCase().replace(/\/\*$/, "").replace(/\/+$/, "");
  // A star anywhere else would look like a wildcard and match nothing.
  if (path.includes("*")) return null;
  return `${host}${path}`;
}

/**
 * Lowercased, deduped, sorted entries — stable on disk for clean diffs.
 * Garbage inputs drop out; legacy bare hosts pass through untouched.
 */
export function normalizeFalsePositiveEntries(list: unknown): string[] {
  if (!Array.isArray(list)) return [];
  return [
    ...new Set(list.map(normalizeFalsePositiveEntry).filter((e): e is string => e !== null)),
  ].sort();
}

const bareHost = (host: string): string => host.replace(/^www\./, "");

/** Whether one entry covers this host+path (path match stops at a `/`). */
function entryCovers(host: string, path: string, rawEntry: string): boolean {
  const entry = normalizeFalsePositiveEntry(rawEntry);
  if (!entry) return false;
  const slash = entry.indexOf("/");
  const eHost = slash === -1 ? entry : entry.slice(0, slash);
  const ePath = slash === -1 ? null : entry.slice(slash);
  if (eHost.startsWith("*.")) {
    const base = bareHost(eHost.slice(2));
    if (host !== base && !host.endsWith(`.${base}`)) return false;
  } else if (bareHost(host) !== bareHost(eHost)) return false;
  return ePath === null || path === ePath || path.startsWith(`${ePath}/`);
}

/**
 * @param host hostname, e.g. `location.hostname` (case-insensitive)
 * @param denyList the user's entries; {@link NEVER_JOB_SITES} always applies
 * @param path current pathname — defaults to `/`, which only whole-host
 * entries cover
 * @returns true when the bar must stay hidden here
 */
export function isDenied(host: string, denyList: readonly string[], path = "/"): boolean {
  const h = host.toLowerCase().replace(/\.$/, "");
  const p = path.toLowerCase().replace(/\/+$/, "") || "/";
  return [...NEVER_JOB_SITES, ...denyList].some((entry) => entryCovers(h, p, entry));
}

/**
 * URL form of {@link isDenied}. Unparseable and non-http(s) URLs are never
 * denied.
 */
export function isDeniedUrl(rawUrl: string, denyList: readonly string[]): boolean {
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
 * The entry that mutes the whole site a page is on. It starts at the page's
 * own host, not the registered domain: `acme.github.io` must not take every
 * other `github.io` site with it.
 */
export function siteEntry(hostname: string): string | null {
  const host = bareHost(hostname.toLowerCase());
  const single = !host.includes(".") || /^[\d.]+$/.test(host);
  return normalizeFalsePositiveEntry(single ? host : `*.${host}`);
}
