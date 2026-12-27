import {
  PENDING_POSTING_KEY,
  PendingPosting,
  FalsePositives,
  IneligibleList,
  canonicalPostingUrl,
  normalizeFalsePositiveEntries,
  normalizeFalsePositiveEntry,
  normalizeIneligibleUrls,
  OpenResponse,
  ResolveResponse,
  StatusResponse,
} from "@jat/shared";

/** Retired split keys: read for migration, never written. */
const LEGACY_LIST_KEYS = ["fpReported", "fpHosts"];

const DEFAULT_SERVER = "http://127.0.0.1:8765";

async function serverBase(): Promise<string> {
  const stored = await chrome.storage.local.get(["server"]);
  return typeof stored.server === "string" ? stored.server : DEFAULT_SERVER;
}

const NATIVE_HOST = "com.jobs.jat";
/** A cold start takes about 0.3 s; past this the host or server is broken. */
const START_WAIT_MS = 3000;
/** The host answers within about 2 s even when a start fails. */
const HOST_WAIT_MS = 4000;
const START_POLL_MS = 100;

async function serverUp(base: string): Promise<boolean> {
  try {
    return (await fetch(`${base}/health`, { signal: AbortSignal.timeout(1000) })).ok;
  } catch {
    return false;
  }
}

async function startServer(): Promise<boolean> {
  const base = await serverBase();
  if (await serverUp(base)) return true;
  // The native host only knows the default server, not an overridden one.
  if (base !== DEFAULT_SERVER) return false;
  try {
    // Bounded: a hung host must not hold up the pill or the popup.
    const r = (await Promise.race([
      chrome.runtime.sendNativeMessage(NATIVE_HOST, { cmd: "start" }),
      new Promise((resolve) => setTimeout(() => resolve(null), HOST_WAIT_MS)),
    ])) as { ok?: boolean } | null;
    if (r?.ok !== true) return false;
  } catch {
    return false; // host not installed — the popup shows how
  }
  for (const until = Date.now() + START_WAIT_MS; Date.now() < until;) {
    if (await serverUp(base)) return true;
    await new Promise((resolve) => setTimeout(resolve, START_POLL_MS));
  }
  return false;
}

let starting: Promise<boolean> | null = null;

/**
 * Bring the local server up if it is off. Tabs and the popup share one
 * attempt, so several postings opened at once cannot start several servers.
 * False means still offline; callers carry on and report it their own way.
 */
function ensureServer(): Promise<boolean> {
  starting ??= startServer().finally(() => {
    starting = null;
  });
  return starting;
}

/** Stamped by scripts/build.mjs; undefined under test and `bun run dev`. */
declare const __JAT_BUILD_ID__: string | undefined;
const RELOADED_KEY = "reloadedForBuild";

/**
 * Reload the extension when a newer build is on disk, so nobody has to do it
 * by hand after a rebuild. Files of an unpacked extension are read live, so
 * dist/build-id.txt names the build on disk. Never while the popup or
 * dashboard is open, and once per build, so a bad stamp cannot loop.
 */
async function reloadIfRebuilt(running: string | undefined): Promise<boolean> {
  if (!running) return false;
  try {
    const res = await fetch(chrome.runtime.getURL("dist/build-id.txt"), { cache: "no-store" });
    const onDisk = (await res.text()).trim();
    if (!res.ok || !onDisk || onDisk === running) return false;
    const stored = await chrome.storage.local.get([RELOADED_KEY]);
    if (stored[RELOADED_KEY] === onDisk) return false;
    const open = await chrome.runtime.getContexts({
      contextTypes: ["POPUP", "TAB"] as chrome.runtime.ContextType[],
    });
    if (open.length > 0) return false;
    await chrome.storage.local.set({ [RELOADED_KEY]: onDisk });
    // After the reply, so the page that asked knows to refresh.
    setTimeout(() => chrome.runtime.reload(), 200);
    return true;
  } catch {
    return false;
  }
}

interface MarkResult {
  ok: boolean;
  folder?: string;
  reason?: string;
}

/** Pill confirm ("Just applied?") → resolve URL → mark applied. */
async function markApplied(url: string): Promise<MarkResult> {
  await ensureServer();
  const base = await serverBase();
  let resolveRes: Response;
  try {
    resolveRes = await fetch(`${base}/api/resolve?url=${encodeURIComponent(url)}`);
  } catch {
    return { ok: false, reason: "server offline" };
  }
  const resolved = ResolveResponse.safeParse(await resolveRes.json());
  if (!resolved.success || !resolved.data.folder) return { ok: false, reason: "not tracked yet" };
  const statusRes = await fetch(`${base}/api/status`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ folder: resolved.data.folder, status: "applied" }),
  });
  const changed = StatusResponse.safeParse(await statusRes.json());
  if (!statusRes.ok || !changed.success) return { ok: false, reason: "status update failed" };
  return { ok: true, folder: changed.data.folder };
}

interface FpResult {
  ok: boolean;
  reason?: string;
}

function cleanStoredList(value: unknown): string[] {
  return Array.isArray(value)
    ? [...new Set(value.filter((h): h is string => typeof h === "string"))]
    : [];
}

/**
 * The live list, unioned with any retired split keys still sitting in
 * storage from before the merge.
 */
async function readFalsePositives(): Promise<string[]> {
  const stored = await chrome.storage.local.get(["falsePositives", ...LEGACY_LIST_KEYS]);
  const all = ["falsePositives", ...LEGACY_LIST_KEYS].flatMap((k) => cleanStoredList(stored[k]));
  return [...new Set(all)].sort();
}

/**
 * Single writer: entries normalize (bare host or `host/path`), the merged
 * list goes under one key, and the retired keys are dropped, so a removal
 * can never resurrect from a stale split list.
 */
async function writeFalsePositives(hosts: string[]): Promise<void> {
  await chrome.storage.local.set({ falsePositives: normalizeFalsePositiveEntries(hosts) });
  await chrome.storage.local.remove([...LEGACY_LIST_KEYS]);
}

/** Server payload, current or retired shape — anything else is ignored. */
function parseListPayload(body: unknown): string[] | null {
  const strict = FalsePositives.safeParse(body);
  if (strict.success) return [...new Set(strict.data.falsePositives)].sort();
  if (typeof body === "object" && body !== null) {
    const o = body as Record<string, unknown>;
    if ("fpReported" in o || "fpHosts" in o) {
      return [
        ...new Set([...cleanStoredList(o["fpReported"]), ...cleanStoredList(o["fpHosts"])]),
      ].sort();
    }
  }
  return null;
}

/**
 * Push the storage list to disk after a local mutation (no union: the
 * caller just set storage, so it wins). Silent offline — storage stays live.
 */
async function pushIgnoreLists(): Promise<void> {
  try {
    const base = await serverBase();
    const falsePositives = await readFalsePositives();
    await fetch(`${base}/api/ignore`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ falsePositives }),
    });
  } catch {
    // Offline — the file heals on the next online write.
  }
}

/**
 * Pull the on-disk list into storage (union). Heals fresh profiles and
 * hand-edited files; a removal made while offline may reappear once and
 * needs a second, online removal.
 */
async function pullIgnoreLists(): Promise<void> {
  try {
    const base = await serverBase();
    const stored = await readFalsePositives();
    const res = await fetch(`${base}/api/ignore`);
    const pulled = parseListPayload(await res.json());
    if (!pulled) return;
    const merged = [...new Set([...stored, ...pulled])].sort();
    await writeFalsePositives(merged);
    await fetch(`${base}/api/ignore`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ falsePositives: merged }),
    });
  } catch {
    // Offline — storage is the live store; nothing to converge.
  }
}

/**
 * Every mute lives in the one false-positives list, however it got there
 * — pill report or dashboard add. Reports are path-scoped (`host/path`
 * covers only that subtree; a bare host covers the whole host), so muting
 * `…/dashboard/` never mutes `…/jobs/…` on the same host. A tracked URL is
 * never a false positive: the report is refused so a saved posting can
 * never be muted out of the pill.
 */
async function reportFalsePositive(
  host: string,
  url: string,
  rawEntry?: unknown,
): Promise<FpResult> {
  if (url) {
    const base = await serverBase();
    try {
      const res = await fetch(`${base}/api/resolve?url=${encodeURIComponent(url)}`);
      const parsed = ResolveResponse.safeParse(await res.json());
      if (parsed.success && parsed.data.folder) return { ok: false, reason: "tracked" };
    } catch {
      // Server offline — nothing tracked that we know of; record the report.
    }
  }
  const entry =
    normalizeFalsePositiveEntry(rawEntry) ??
    normalizeFalsePositiveEntry(url) ??
    normalizeFalsePositiveEntry(host);
  if (!entry) return { ok: false, reason: "unreadable" };
  const stored = await readFalsePositives();
  if (!stored.includes(entry)) {
    await writeFalsePositives([...stored, entry]);
  }
  await pushIgnoreLists();
  return { ok: true };
}

/** Pill Undo: un-mute the reported entry and push the on-disk list. */
async function unreportFalsePositive(
  host: string,
  rawEntry?: unknown,
  url?: string,
): Promise<FpResult> {
  const entry =
    normalizeFalsePositiveEntry(rawEntry) ??
    (url ? normalizeFalsePositiveEntry(url) : null) ??
    normalizeFalsePositiveEntry(host);
  const stored = await readFalsePositives();
  await writeFalsePositives(entry ? stored.filter((h) => h !== entry) : stored);
  await pushIgnoreLists();
  return { ok: true };
}

const INELIGIBLE_KEY = "ineligibleUrls";

/** Storage is the live store; only canonical http(s) URLs survive. */
async function readIneligible(): Promise<string[]> {
  try {
    const stored = await chrome.storage.local.get([INELIGIBLE_KEY]);
    const raw = stored[INELIGIBLE_KEY];
    return Array.isArray(raw) ? normalizeIneligibleUrls(raw) : [];
  } catch {
    return [];
  }
}

async function writeIneligible(urls: string[]): Promise<void> {
  await chrome.storage.local.set({ [INELIGIBLE_KEY]: normalizeIneligibleUrls(urls) });
}

/** Server payload, strict shape — anything else is ignored. */
function parseIneligiblePayload(body: unknown): string[] | null {
  const strict = IneligibleList.safeParse(body);
  if (!strict.success) return null;
  return normalizeIneligibleUrls(strict.data.ineligible);
}

/** Push storage to disk after a local mutation. Silent offline. */
async function pushIneligible(): Promise<void> {
  try {
    const base = await serverBase();
    await fetch(`${base}/api/ineligible`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ineligible: await readIneligible() }),
    });
  } catch {
    // Offline — the file heals on the next online write.
  }
}

/** Pull the on-disk list into storage (union). Silent offline. */
async function pullIneligible(): Promise<void> {
  try {
    const base = await serverBase();
    const stored = await readIneligible();
    const res = await fetch(`${base}/api/ineligible`);
    const pulled = parseIneligiblePayload(await res.json());
    if (!pulled) return;
    const merged = [...new Set([...stored, ...pulled])].sort();
    await writeIneligible(merged);
    await fetch(`${base}/api/ineligible`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ineligible: merged }),
    });
  } catch {
    // Offline — storage is the live store; nothing to converge.
  }
}

/**
 * A ruled-out posting is never a tracked one: marking refuses saved URLs
 * so an application can never be buried under Ineligible.
 */
async function markIneligible(url: string): Promise<FpResult> {
  const canonical = canonicalPostingUrl(url);
  let parsed: URL;
  try {
    parsed = new URL(canonical);
  } catch {
    return { ok: false, reason: "unreadable" };
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return { ok: false, reason: "unreadable" };
  }
  const base = await serverBase();
  try {
    const res = await fetch(`${base}/api/resolve?url=${encodeURIComponent(url)}`);
    const tracked = ResolveResponse.safeParse(await res.json());
    if (tracked.success && tracked.data.folder) return { ok: false, reason: "tracked" };
  } catch {
    // Server offline — nothing tracked that we know of; record the mark.
  }
  const stored = await readIneligible();
  if (!stored.includes(canonical)) {
    await writeIneligible([...stored, canonical]);
  }
  await pushIneligible();
  return { ok: true };
}

/** Pill Undo: unmark the posting and push the on-disk list. */
async function unmarkIneligible(url: string): Promise<FpResult> {
  const canonical = canonicalPostingUrl(url);
  const stored = await readIneligible();
  await writeIneligible(stored.filter((u) => u !== canonical));
  await pushIneligible();
  return { ok: true };
}

/** Whether this URL sits on the ineligible list (canonical compare). */
async function isIneligible(url: string): Promise<boolean> {
  const stored = await readIneligible();
  return stored.includes(canonicalPostingUrl(url));
}

interface PillState {
  tracked: boolean;
  applied: boolean;
  ineligible: boolean;
}

/** Content-script pill: which buttons make sense for this URL. */
async function pillState(url: string): Promise<PillState> {
  const untracked = { tracked: false, applied: false, ineligible: await isIneligible(url) };
  const base = await serverBase();
  try {
    const res = await fetch(`${base}/api/resolve?url=${encodeURIComponent(url)}`);
    const parsed = ResolveResponse.safeParse(await res.json());
    if (!parsed.success || !parsed.data.folder) return untracked;
    // Unknown status keeps the Mark applied path (the click re-resolves).
    // Tracked always wins: a saved application shows its real state.
    const applied = !!parsed.data.status && parsed.data.status !== "draft";
    return { tracked: true, applied, ineligible: false };
  } catch {
    // Server offline — plain pill; Open falls back to the popup.
    return untracked;
  }
}

/** Best effort: opening the popup requires user activation, which does not always survive the hop from content script to worker. */
async function openPopup(): Promise<OpenResult> {
  try {
    await chrome.action.openPopup();
    return { ok: true, via: "popup" };
  } catch {
    return { ok: false };
  }
}

interface OpenResult {
  ok: boolean;
  via?: string;
}

/** Pill "List" link: content scripts cannot open tabs themselves. */
async function openDashboard(): Promise<{ ok: boolean }> {
  try {
    await chrome.tabs.create({ url: chrome.runtime.getURL("dashboard.html") });
    return { ok: true };
  } catch {
    return { ok: false };
  }
}

/**
 * Stash the pill's verdict-time posting for the popup that is about to
 * open: the popup cannot always read the tab itself (programmatic
 * openPopup grants no activeTab), so this handoff is what prefills it.
 */
async function stashPendingPosting(url: string, posting: unknown): Promise<void> {
  const p = (posting ?? {}) as {
    title?: unknown;
    description?: unknown;
    company?: unknown;
    names?: unknown;
  };
  const title = typeof p.title === "string" ? p.title : "";
  const description = typeof p.description === "string" ? p.description : "";
  // Nothing to hand over — leave any live tab read (or older stash) alone.
  if (!url || (title === "" && description === "")) return;
  const parsed = PendingPosting.safeParse({
    url,
    title,
    description,
    company: typeof p.company === "string" ? p.company : undefined,
    names: Array.isArray(p.names) ? p.names.filter((n) => typeof n === "string") : undefined,
    at: Date.now(),
  });
  if (!parsed.success) return;
  try {
    await chrome.storage.session.set({ [PENDING_POSTING_KEY]: parsed.data });
  } catch {
    // Session storage unavailable — the popup falls back to reading the tab.
  }
}

/**
 * Pill Open: tracked URLs open in VS Code (or Finder without the `code`
 * CLI) via the server; everything else gets the popup form. A failed
 * folder-open falls through to the popup, whose saved state carries the
 * opener links.
 */
async function openPosting(url: string, posting: unknown): Promise<OpenResult> {
  await stashPendingPosting(url, posting);
  await ensureServer();
  const base = await serverBase();
  try {
    const resolveRes = await fetch(`${base}/api/resolve?url=${encodeURIComponent(url)}`);
    const resolved = ResolveResponse.safeParse(await resolveRes.json());
    if (resolved.success && resolved.data.folder) {
      const openRes = await fetch(`${base}/api/open`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ folder: resolved.data.folder }),
      });
      const opened = OpenResponse.safeParse(await openRes.json());
      if (openRes.ok && opened.success) return { ok: true, via: opened.data.via };
    }
  } catch {
    // Server offline — the popup is the only move.
  }
  return openPopup();
}

// Message hub for content scripts (which cannot reach the local server
// directly). Popup pages call the server themselves, but start it from here.
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg?.type === "JAT_MARK_APPLIED") {
    void markApplied(String(msg.url ?? "")).then(sendResponse);
    return true;
  }
  if (msg?.type === "JAT_PILL_STATE") {
    void (async () => {
      const running = typeof __JAT_BUILD_ID__ === "string" ? __JAT_BUILD_ID__ : undefined;
      if (msg.arriving === true && (await reloadIfRebuilt(running))) {
        sendResponse({ reloading: true });
        return;
      }
      // Without the server a saved posting looks new, so start it first.
      await ensureServer();
      // Converge the on-disk lists into storage (unawaited): the next
      // page's denied() check then sees file entries too.
      void pullIgnoreLists();
      void pullIneligible();
      sendResponse(await pillState(String(msg.url ?? "")));
    })();
    return true;
  }
  if (msg?.type === "JAT_ENSURE_SERVER") {
    void ensureServer().then((ok) => sendResponse({ ok }));
    return true;
  }
  if (msg?.type === "JAT_OPEN") {
    void openPosting(String(msg.url ?? ""), msg.posting).then(sendResponse);
    return true;
  }
  if (msg?.type === "JAT_FP_REPORT") {
    void reportFalsePositive(
      String(msg.host ?? "").toLowerCase(),
      String(msg.url ?? ""),
      msg.entry,
    ).then(sendResponse);
    return true;
  }
  if (msg?.type === "JAT_FP_UNREPORT") {
    void unreportFalsePositive(
      String(msg.host ?? "").toLowerCase(),
      msg.entry,
      typeof msg.url === "string" ? msg.url : undefined,
    ).then(sendResponse);
    return true;
  }
  if (msg?.type === "JAT_INELIGIBLE_MARK") {
    void markIneligible(String(msg.url ?? "")).then(sendResponse);
    return true;
  }
  if (msg?.type === "JAT_INELIGIBLE_UNMARK") {
    void unmarkIneligible(String(msg.url ?? "")).then(sendResponse);
    return true;
  }
  if (msg?.type === "JAT_OPEN_DASHBOARD") {
    void openDashboard().then(sendResponse);
    return true;
  }
  if (msg?.type === "JAT_SHOW_BADGE") {
    if (sender.tab?.id !== undefined) {
      void chrome.action
        .setBadgeText({ tabId: sender.tab.id, text: "•" })
        .then(() => chrome.action.setBadgeBackgroundColor({ color: "#1a73e8" }))
        .then(() => sendResponse({ ok: true }));
      return true;
    }
    sendResponse({ ok: false });
  }
});
