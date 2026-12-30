import {
  PENDING_POSTING_KEY,
  PendingPosting,
  normalizeFalsePositiveEntry,
  ResolveResponse,
  StatusResponse,
} from "@jat/shared";
import { DEFAULT_SERVER, addToList, removeFromList, serverBase, syncList } from "./lists.js";
import { boardJobUrl } from "@jat/shared/urls";
import { FORM_KEY, windowSlot } from "./form-frame.js";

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

/**
 * Bring the list level with its file, starting the server if need be.
 * Runs at install and browser start too, so a reinstalled extension has its
 * list back before the first page loads.
 */
async function startAndSync(): Promise<void> {
  await ensureServer();
  await syncList();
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
  await ensureServer();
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
  await addToList(entry);
  await syncList();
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
  if (entry) await removeFromList(entry);
  await syncList();
  return { ok: true };
}

interface PillState {
  tracked: boolean;
  applied: boolean;
}

/** Content-script pill: which buttons make sense for this URL. */
async function pillState(url: string): Promise<PillState> {
  const untracked = { tracked: false, applied: false };
  const base = await serverBase();
  try {
    const res = await fetch(`${base}/api/resolve?url=${encodeURIComponent(url)}`);
    const parsed = ResolveResponse.safeParse(await res.json());
    if (!parsed.success || !parsed.data.folder) return untracked;
    // Unknown status keeps the Mark applied path (the click re-resolves).
    // Tracked always wins: a saved application shows its real state.
    const applied = !!parsed.data.status && parsed.data.status !== "draft";
    return { tracked: true, applied };
  } catch {
    // Server offline — plain pill; Open falls back to the popup.
    return untracked;
  }
}

/** Pages that refuse the frame still get a full page centered over the posting. */
async function openPopup(
  tab: chrome.tabs.Tab | undefined,
  url: string,
  posting: unknown,
): Promise<OpenResult> {
  try {
    if (!tab || !url) return { ok: false };
    const parent = await chrome.windows.get(tab.windowId);
    const w = parent.width ?? 1100,
      h = parent.height ?? 960;
    const height = Math.min(1100, h - 40);
    const width = Math.min(w - 32, Math.max(490, Math.round(((height - 40) * 8.5) / 11)));
    const key = crypto.randomUUID();
    await stashPendingPosting(url, posting, windowSlot(key));
    await chrome.windows.create({
      type: "popup",
      focused: true,
      url: chrome.runtime.getURL(`popup.html?window=${key}`),
      width,
      height,
      left: Math.round((parent.left ?? 0) + (w - width) / 2),
      top: Math.round((parent.top ?? 0) + (h - height) / 2),
    });
    return { ok: true, via: "window" };
  } catch {
    try {
      await chrome.action.openPopup();
      return { ok: true, via: "popup" };
    } catch {
      return { ok: false };
    }
  }
}

interface OpenResult {
  ok: boolean;
  via?: string;
  /** Lets the page's copy of the form load; see {@link issueFormKey}. */
  key?: string;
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
async function stashPendingPosting(
  url: string,
  posting: unknown,
  slot: string = PENDING_POSTING_KEY,
): Promise<void> {
  const p = (posting ?? {}) as {
    title?: unknown;
    description?: unknown;
    company?: unknown;
    names?: unknown;
    country?: unknown;
    icon?: unknown;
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
    country: p.country,
    icon: typeof p.icon === "string" ? p.icon : undefined,
    at: Date.now(),
  });
  if (!parsed.success) return;
  try {
    await chrome.storage.session.set({ [slot]: parsed.data });
  } catch {
    // Session storage unavailable — the popup falls back to reading the tab.
  }
}

/**
 * The save form opens inside the posting's own page, so any site could try
 * to frame it. The form stays blank without this one-time key, which only
 * the content script is given.
 */
async function issueFormKey(): Promise<string> {
  const key = crypto.randomUUID();
  await chrome.storage.session.set({ [FORM_KEY]: key });
  return key;
}

/** The form opens on the page; for a saved posting it shows the resume and notes. */
async function openPosting(url: string, posting: unknown): Promise<OpenResult> {
  await stashPendingPosting(url, posting);
  await ensureServer();
  return { ok: true, via: "form", key: await issueFormKey() };
}

/** The tab opened to save a job picked from a list; its form opens by itself. */
const SAVE_TAB = "saveTab";

/** Lists mix many jobs, so a save from one happens on the job's own page. */
async function openJob(url: string, from: chrome.tabs.Tab | undefined): Promise<void> {
  const job = boardJobUrl(url);
  if (!job) return;
  const tab = await chrome.tabs.create({
    url: job,
    ...(from && { index: from.index + 1, openerTabId: from.id }),
  });
  await chrome.storage.session.set({ [SAVE_TAB]: tab.id });
}

/** Whether this is that tab, once. */
async function takeSaveTab(id: number | undefined): Promise<boolean> {
  const stored = await chrome.storage.session.get([SAVE_TAB]);
  if (id === undefined || stored[SAVE_TAB] !== id) return false;
  await chrome.storage.session.remove(SAVE_TAB);
  return true;
}

chrome.runtime.onInstalled.addListener(() => void startAndSync());
chrome.runtime.onStartup.addListener(() => void startAndSync());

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
      // Unawaited: the next page's check then sees the file's entries too.
      void startAndSync();
      const open = msg.arriving === true && (await takeSaveTab(sender.tab?.id));
      sendResponse({ ...(await pillState(String(msg.url ?? ""))), open });
    })();
    return true;
  }
  if (msg?.type === "JAT_ENSURE_SERVER") {
    void ensureServer().then((ok) => sendResponse({ ok }));
    return true;
  }
  if (msg?.type === "JAT_OPEN_JOB") {
    void openJob(String(msg.url ?? ""), sender.tab);
    return false;
  }
  if (msg?.type === "JAT_OPEN") {
    void openPosting(String(msg.url ?? ""), msg.posting).then(sendResponse);
    return true;
  }
  // The page refused the frame. Give the window its own copy of this posting.
  if (msg?.type === "JAT_OPEN_POPUP") {
    void openPopup(sender.tab, String(msg.url ?? ""), msg.posting).then(sendResponse);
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
