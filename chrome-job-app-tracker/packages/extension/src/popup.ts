import {
  CaptureRequest,
  CaptureResponse,
  JobReadResponse,
  EditResponse,
  PrepResponse,
  RewordResponse,
  SavedResponse,
  type Track,
  PENDING_POSTING_KEY,
  PENDING_POSTING_TTL_MS,
  PendingPosting,
  ResolveResponse,
  StatusResponse,
} from "@jat/shared";
import { guessCompany } from "@jat/shared";
import { FORM_KEY, windowSlot, type FormMessage } from "./form-frame.js";
import { detectTrack, guessRegion, isOwnSite, respellCompany, samePostingText } from "./extract.js";
import {
  LINKEDIN_CLEAN_GROUPS,
  LINKEDIN_CLEAN_KEY,
  isLinkedInHost,
  parseLinkedInCleanSettings,
  type LinkedInCleanSettings,
} from "./linkedin-clean.js";
import { createWorkbench } from "./workbench.js";

const DEFAULT_SERVER = "http://127.0.0.1:8765";

function el<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`missing #${id}`);
  return node as T;
}

function show(text: string): void {
  el("status").textContent = text;
}

/** Which resume fits: never asked, only worked out. */
let track: Track = "swe";

function pickedCountry(): string {
  return document.querySelector<HTMLInputElement>("#region :checked")?.value ?? "";
}

/** The country's flag; all three, to pick from, when it isn't known. */
function setCountry(code: string): void {
  for (const flag of document.querySelectorAll<HTMLInputElement>("#region input")) {
    flag.checked = flag.value === code;
  }
  el("region").classList.toggle("open", !code);
}

/** Set by the user, or stated in the page's own data: no guess replaces it. */
const settled = { role: false, company: false, country: false };
let siteNames: string[] = [];
/** The model's reading while it runs; Save waits for it. */
let reading: Promise<void> | null = null;
let readings = 0;
/** The model has read this text, which beats what the rules make of it. */
let modelRead = false;

/**
 * Have the model say what job this is. The rules have already filled the form
 * in, so this only corrects them.
 */
function readPosting(): void {
  if ((el("description") as HTMLTextAreaElement).value.trim() === "") return;
  const turn = ++readings;
  reading = fillFromModel(() => turn === readings).finally(() => {
    if (turn === readings) reading = null;
  });
}

/** @param current false once newer text is being read instead */
async function fillFromModel(current: () => boolean): Promise<void> {
  const role = el("role") as HTMLTextAreaElement;
  const company = el("company") as HTMLInputElement;
  let job: JobReadResponse;
  try {
    const res = await fetch(`${serverBase()}/api/read`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        url: prefilledTabUrl,
        title: role.value,
        names: siteNames,
        description: (el("description") as HTMLTextAreaElement).value,
      }),
      signal: AbortSignal.timeout(10000),
    });
    job = JobReadResponse.parse(await res.json());
  } catch {
    return; // model or server unavailable — the rules' answers stand
  }
  if (!current()) return;
  if (job.title && !settled.role) role.value = job.title;
  if (job.company && !settled.company) company.value = job.company;
  updateTile();
  if (job.track) track = job.track;
  // Neither resume header fits another country, so that one is asked.
  if (job.country && !settled.country) setCountry(job.country === "other" ? "" : job.country);
  modelRead = job.track !== null;
}

/** Read both off the posting, and again as its text is edited. */
function detectChoices(): void {
  const role = (el("role") as HTMLTextAreaElement).value;
  const text = (el("description") as HTMLTextAreaElement).value;
  if (modelRead) return;
  track = detectTrack(role, text);
  if (!settled.country) setCountry(guessRegion(prefilledTabUrl, `${role} ${text}`));
}

/** Framed in the posting's page, rather than Chrome's own popup window. */
const framed = window.parent !== window;
const windowKey = !framed ? new URLSearchParams(location.search).get("window") : null;

/** The way out sits beside the view's other buttons, and says what it does. */
function placeClose(row: "save-row" | "result-actions" | "empty-state"): void {
  const close = el("close");
  const label = row === "save-row" ? "Cancel" : "Close";
  close.querySelector("span")!.textContent = label;
  close.title = row === "empty-state" ? "" : label;
  close.hidden = !framed && !windowKey;
  el(row).append(close);
}

/** The page's icon, once it has loaded. */
let siteIcon: HTMLImageElement | null = null;

function loadIcon(src: string): void {
  siteIcon = null;
  if (!src) return;
  const img = new Image();
  img.alt = "";
  img.src = src;
  img.decode().then(
    () => {
      siteIcon = img;
      updateTile();
    },
    () => {}, // no such icon — the initial stays
  );
}

/** The company's icon on its own site, else its initial on a colour of its own. */
function updateTile(): void {
  const name = (el("company") as HTMLInputElement).value.trim();
  // Teal to violet: every one of them sits well beside the amber.
  let hash = 0;
  for (const c of name.toLowerCase()) hash = (hash * 31 + (c.codePointAt(0) ?? 0)) % 997;
  const hue = 175 + (hash % 90);
  const tile = el("tile");
  const icon = isOwnSite(prefilledTabUrl, name) ? siteIcon : null;
  tile.classList.toggle("icon", icon !== null);
  tile.replaceChildren(icon ?? [...name][0]?.toUpperCase() ?? "?");
  tile.style.setProperty("--hue", String(hue));
}

let serverBaseUrl = DEFAULT_SERVER;

/**
 * Tab URL behind the current form: the stash the pill handed over, or the
 * live tab prefill read. Save and Mark applied reuse it so they keep
 * working where the live tab query sees nothing (programmatic openPopup
 * grants no activeTab).
 */
let prefilledTabUrl = "";

/** Fixed loopback URL; tests override it via stored prefs (no UI for this). */
function serverBase(): string {
  return serverBaseUrl;
}

let serverOnline = false;

/**
 * Start the server if it is off. Best effort: when it stays down, the call
 * that follows fails and says so.
 */
async function ensureServer(): Promise<void> {
  try {
    await chrome.runtime.sendMessage({ type: "JAT_ENSURE_SERVER" });
  } catch {
    // Background unreachable — same as a server that would not start.
  }
}

/** The single copy button follows the server: stop cmd when up, start cmd when down. */
function refreshCopyButton(): void {
  (el("copy-srv") as HTMLButtonElement).textContent = serverOnline
    ? "Copy stop cmd"
    : "Copy start cmd";
}

function setHealth(state: "online" | "offline" | "pending", text: string): void {
  const pill = el("health");
  pill.classList.remove("online", "offline", "pending");
  pill.classList.add(state);
  el("health-text").textContent = text;
}

async function checkHealth(): Promise<void> {
  try {
    const res = await fetch(`${serverBase()}/health`, { signal: AbortSignal.timeout(5000) });
    if (res.ok) {
      setHealth("online", "Server on");
      serverOnline = true;
      const body = (await res.json().catch(() => null)) as { root?: unknown } | null;
      if (body && typeof body.root === "string") {
        serverRoot = body.root;
        await chrome.storage.local.set({ serverRoot: body.root });
      }
    } else {
      setHealth("offline", "Server error");
      serverOnline = false;
    }
  } catch {
    setHealth("offline", "Server off");
    serverOnline = false;
  }
  refreshCopyButton();
}

async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const ta = document.createElement("textarea");
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    let ok = false;
    try {
      ok = document.execCommand("copy");
    } catch {
      // clipboard unavailable — ok stays false
    }
    ta.remove();
    return ok;
  }
}

/** Jobs root for runnable commands: live health truth, else the export stamp. */
let serverRoot = "";

async function loadRepoRoot(): Promise<void> {
  try {
    const res = await fetch(chrome.runtime.getURL("repo-root.txt"));
    const text = (await res.text()).trim().replace(/\/$/, "");
    if (text) serverRoot = text;
  } catch {
    // export predates the stamp — health root or placeholder still works
  }
}

let toastTimer: ReturnType<typeof setTimeout> | undefined;

function showToast(text: string): void {
  const toast = el("toast");
  toast.textContent = text;
  toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    toast.hidden = true;
  }, 3500);
}

async function copyStart(): Promise<void> {
  const cmd = serverRoot
    ? `cd ${serverRoot}/chrome-job-app-tracker && bun run server`
    : "cd <jobs-checkout>/chrome-job-app-tracker && bun run server";
  showToast((await copyText(cmd)) ? `Copied:\n${cmd}` : "Copy failed — select and copy manually.");
}

async function copyStop(): Promise<void> {
  const cmd = `pkill -f "server/src/index.ts"`;
  showToast((await copyText(cmd)) ? `Copied:\n${cmd}` : "Copy failed — select and copy manually.");
}

/** One memorable command — it finds the extension id itself. */
function installHint(): string {
  return `One-click Start needs the native host. Run once in a terminal:\nja install-host`;
}

const NATIVE_HOST = "com.jobs.jat";

/** One-shot native call with a timeout; null when the host is missing. */
async function nativeCall(msg: Record<string, unknown>): Promise<unknown | null> {
  try {
    if (typeof chrome.runtime.sendNativeMessage !== "function") return null;
    return await Promise.race([
      chrome.runtime.sendNativeMessage(NATIVE_HOST, msg),
      new Promise((_, reject) =>
        window.setTimeout(() => reject(new Error("native timeout")), 2500),
      ),
    ]);
  } catch {
    return null;
  }
}

/**
 * Native Start/Stop lives on the status pill; the copy button appears only
 * when the host is missing or a native call fails.
 */
let nativeRunning = false;
let nativeWorks = false;

async function refreshNative(): Promise<void> {
  const status = (await nativeCall({ cmd: "status" })) as {
    ok?: boolean;
    running?: boolean;
  } | null;
  const works = status?.ok === true;
  nativeWorks = works;
  nativeRunning = works && status.running === true;
  const pill = el("health") as HTMLButtonElement;
  pill.disabled = !works;
  el("health-action").textContent = works ? (nativeRunning ? "Stop server?" : "Start server?") : "";
  el("copy-row").hidden = works;
  if (!works) {
    const hint = el("host-hint");
    hint.textContent = installHint();
    hint.hidden = false;
    return;
  }
  el("host-hint").hidden = true;
}

/** The list of pages and sites that are not job postings. */
async function openDashboard(): Promise<void> {
  try {
    await chrome.tabs.create({ url: chrome.runtime.getURL("dashboard.html") });
  } catch {
    showToast("Couldn't open the dashboard tab.");
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

async function nativeStart(): Promise<void> {
  // Pending until health confirms: the host reports the process alive,
  // not the port answering, so green waits for a real /health 200.
  setHealth("pending", "Starting server…");
  const r = (await nativeCall({ cmd: "start" })) as { ok?: boolean; reason?: string } | null;
  if (r?.ok !== true) {
    el("copy-row").hidden = false;
    show(`Start failed (${r?.reason ?? "no host"}) — copy buttons below as fallback.`);
    await checkHealth();
    await refreshNative();
    return;
  }
  show("Server starting…");
  // Poll until the server answers (slow boots) instead of trusting the
  // first check. Green clears the line; while still down it stays — a
  // slow boot may yet answer, and the 5s poll keeps watching.
  for (let i = 0; i < 8; i++) {
    await checkHealth();
    if (serverOnline) break;
    await sleep(400);
  }
  if (serverOnline) show("");
  await refreshNative();
}

async function nativeStop(): Promise<void> {
  const r = (await nativeCall({ cmd: "stop" })) as { ok?: boolean; reason?: string } | null;
  if (r?.ok !== true) {
    el("copy-row").hidden = false;
    show(`Stop failed (${r?.reason ?? "no host"}) — copy buttons below as fallback.`);
  } else {
    show("Server stopped.");
  }
  await checkHealth();
  await refreshNative();
}

async function currentTab(): Promise<chrome.tabs.Tab> {
  const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
  const tab = tabs[0];
  if (!tab?.id || !tab.url) throw new Error("no active tab");
  return tab;
}

/**
 * Resolve this tab's URL: the tracked folder plus the saved posting text,
 * so the popup can tell a repost (same text) from a recycled URL.
 * `null` when untracked, offline, or there is no tab URL.
 */
async function resolvePosting(
  tabUrl: string,
): Promise<{ folder: string; description: string | null; applied: boolean } | null> {
  if (!tabUrl) return null;
  try {
    const res = await fetch(`${serverBase()}/api/resolve?url=${encodeURIComponent(tabUrl)}`);
    const parsed = ResolveResponse.safeParse(await res.json());
    if (parsed.success && parsed.data.folder) {
      const { folder, description, status } = parsed.data;
      const applied = !!status && status !== "draft";
      return { folder, description: description ?? null, applied };
    }
    return null;
  } catch {
    // Offline — plain form; mark-applied waits for the save.
    return null;
  }
}

/** Restores stored prefs and, when the tab allows it, prefills the posting. */
async function prefill(): Promise<void> {
  el("result").hidden = true;
  document.documentElement.classList.remove("wide");
  const stored = await chrome.storage.local.get(["server", "serverRoot"]);
  serverBaseUrl =
    typeof stored.server === "string" ? stored.server.replace(/\/$/, "") : DEFAULT_SERVER;
  await loadRepoRoot();
  if (!serverRoot && typeof stored.serverRoot === "string") {
    serverRoot = stored.serverRoot;
  }

  // Pill-Open handoff: the exact posting the pill verdict used. The live
  // tab query is not always permitted to see the tab (programmatic
  // openPopup grants no activeTab), so the stash wins whenever the tab is
  // hidden or agrees with it; a visible, different tab means stale stash.
  let stash: PendingPosting | null = null;
  const slot = windowKey ? windowSlot(windowKey) : PENDING_POSTING_KEY;
  try {
    const s = await chrome.storage.session.get([slot]);
    const parsed = PendingPosting.safeParse(s[slot]);
    if (parsed.success && Date.now() - parsed.data.at < PENDING_POSTING_TTL_MS) {
      stash = parsed.data;
    }
  } catch {
    // session storage unavailable — live tab read only
  }

  let tabUrl = "";
  let tabId: number | undefined;
  if (windowKey && !stash) {
    document.body.textContent = "This preview has expired. Open it again from the posting.";
    return;
  }
  try {
    if (!windowKey) {
      const tab = await currentTab();
      tabUrl = tab.url ?? "";
      tabId = tab.id;
    }
  } catch {
    // no tab access (e.g. chrome://) — stash or manual paste mode
  }

  let title = "";
  let description = "";
  let company = "";
  let names: string[] = [];
  let country = "";
  let icon = "";
  if (stash && (!tabUrl || tabUrl === stash.url)) {
    tabUrl = stash.url;
    title = stash.title;
    description = stash.description;
    company = stash.company ?? "";
    names = stash.names ?? [];
    country = stash.country ?? "";
    icon = stash.icon ?? "";
    try {
      await chrome.storage.session.remove([slot]);
    } catch {
      // stays until TTL expiry — harmless, the URL check guards reuse
    }
  } else if (tabId !== undefined) {
    try {
      const res = (await chrome.tabs.sendMessage(tabId, { type: "JAT_GET_POSTING" })) as {
        ok?: boolean;
        posting?: {
          title?: string;
          description?: string;
          company?: string;
          names?: string[];
          country?: string;
          icon?: string;
        };
      };
      if (res?.ok && res.posting) {
        title = res.posting.title ?? "";
        description = res.posting.description ?? "";
        company = res.posting.company ?? "";
        names = res.posting.names ?? [];
        country = res.posting.country ?? "";
        icon = res.posting.icon ?? "";
      }
    } catch {
      // content script not on this page — user pastes manually
    }
  }
  prefilledTabUrl = tabUrl;
  (el("company") as HTMLInputElement).value =
    company || respellCompany(guessCompany(tabUrl), names);
  loadIcon(icon);
  updateTile();
  el("li-clean").hidden = !URL.canParse(tabUrl) || !isLinkedInHost(new URL(tabUrl).hostname);
  (el("role") as HTMLInputElement).value = title;
  (el("description") as HTMLTextAreaElement).value = description;
  settled.company = company !== "";
  siteNames = names;
  // The page is right there to read; the box is only for pasting a text in.
  el("description").hidden = description.trim() !== "";
  if (country) {
    // The page's own data beats any guess from its words.
    settled.country = true;
    setCountry(country);
  }
  detectChoices();
  const detected = title.trim() !== "" || description.trim() !== "";
  el("capture-form").hidden = !detected;
  el("empty-state").hidden = detected;
  placeClose(detected ? "save-row" : "empty-state");
  // Tracked URL + unchanged text: the posting is already saved, so the
  // form gives way to the saved state. Changed text means the URL was
  // recycled for a new posting — keep the form, with a notice.
  await ensureServer();
  const known = await resolvePosting(tabUrl);
  const mark = el("mark-applied") as HTMLButtonElement;
  if (detected && known && samePostingText(description, known.description)) {
    await showSavedState(known.folder, true, known.applied);
  } else {
    mark.disabled = true;
    mark.title = "Save this posting first";
    const note = el("recycled-note");
    if (known) {
      const see = document.createElement("button");
      see.type = "button";
      see.textContent = "Show it";
      see.addEventListener("click", () => void showSavedState(known.folder, true, known.applied));
      note.replaceChildren(
        known.description === null
          ? "You saved a job at this address before."
          : "You saved a job at this address before, but the text has changed since.",
        see,
      );
      note.hidden = false;
    } else {
      note.hidden = true;
    }
    readPosting();
  }
}

/** @throws with the server's reason when the change can't be made */
async function changeResume(
  folder: string,
  change: { part: string; to?: string; text?: string },
): Promise<void> {
  el("result-body").classList.add("busy");
  try {
    const res = await fetch(`${serverBase()}/api/change`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ folder, ...change }),
      signal: AbortSignal.timeout(30000),
    });
    if (!res.ok)
      throw new Error(((await res.json()) as { error?: string }).error ?? "That didn't work.");
    await loadSaved(folder);
  } finally {
    el("result-body").classList.remove("busy");
  }
}

let savedFolder = "";
const workbench = createWorkbench({
  base: serverBase,
  changeResume: (change) => changeResume(savedFolder, change),
  closeEditor,
});

/** Makes the summary and each bullet on the resume's picture clickable. */
async function showSpots(folder: string): Promise<void> {
  const page = el("page");
  page.querySelectorAll(".spot").forEach((s) => s.remove());
  closeEditor();
  workbench.setParts(new Map());
  let edit: EditResponse;
  try {
    const res = await fetch(`${serverBase()}/api/saved/edit?folder=${encodeURIComponent(folder)}`, {
      signal: AbortSignal.timeout(10000),
    });
    if (!res.ok) return; // sent already, or changed by hand: just the picture
    edit = EditResponse.parse(await res.json());
  } catch {
    return;
  }
  workbench.setParts(new Map(edit.spots.map((s) => [s.part, s.text])));
  for (const spot of edit.spots) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "spot";
    const why = spot.quote
      ? `“${spot.quote}”`
      : spot.proof
        ? "Backs up your summary"
        : "No matching quote saved";
    button.setAttribute("aria-label", `Change: ${spot.text} (${why})`);
    const tell = (): void => {
      if (!el("editor").hidden) return;
      el("why").textContent = why;
      el("why").hidden = false;
      putBeside(el("why"), spot, edit.side, 0.1);
    };
    const hush = (): void => void (el("why").hidden = true);
    button.addEventListener("mouseenter", tell);
    button.addEventListener("focus", tell);
    button.addEventListener("mouseleave", hush);
    button.addEventListener("blur", hush);
    const share = (n: number): string => `${(n * 100).toFixed(3)}%`;
    button.style.top = share(spot.top);
    button.style.height = share(spot.bottom - spot.top);
    button.style.left = share(edit.side);
    button.style.width = share(1 - 2 * edit.side);
    button.addEventListener("click", () => {
      hush();
      if (button.classList.contains("on")) closeEditor();
      else openEditor(folder, spot, edit, button);
    });
    page.append(button);
  }
}

/** Under a part of the resume, or above it when `need` of the page isn't left below. */
function putBeside(
  box: HTMLElement,
  spot: EditResponse["spots"][number],
  side: number,
  need: number,
): void {
  const share = (n: number): string => `${(n * 100).toFixed(3)}%`;
  const below = 1 - spot.bottom >= need;
  box.style.left = share(side);
  box.style.maxWidth = share(1 - 2 * side);
  box.style.top = below ? `calc(${share(spot.bottom)} + 8px)` : "auto";
  box.style.bottom = below ? "auto" : `calc(${share(1 - spot.top)} + 8px)`;
  box.style.maxHeight = `calc(${share(below ? 1 - spot.bottom : spot.top)} - 20px)`;
}

let rewording: AbortController | undefined;

function closeEditor(): void {
  rewording?.abort();
  document.querySelector(".spot.on")?.classList.remove("on");
  el("editor").hidden = true;
  el("why").hidden = true;
}

/** Opens beside the part: reword it, or swap in approved wording. */
function openEditor(
  folder: string,
  spot: EditResponse["spots"][number],
  edit: EditResponse,
  button: HTMLElement,
): void {
  closeEditor();
  button.classList.add("on");
  const make = <K extends keyof HTMLElementTagNameMap>(
    tag: K,
    className: string,
    text = "",
  ): HTMLElementTagNameMap[K] => {
    const node = document.createElement(tag);
    node.className = className;
    node.textContent = text;
    return node;
  };
  const isSummary = spot.part === "summary";
  const box = make("textarea", "wording");
  box.value = spot.text;
  box.setAttribute("aria-label", isSummary ? "Summary" : "Bullet");
  const save = make("button", "primary", "Save");
  save.type = "button";
  const hint = make("p", "hint");
  const problem = make("p", "problem");
  problem.setAttribute("role", "alert");
  const changed = (): void => {
    const now = box.value.trim();
    save.hidden = hint.hidden = now === spot.text || now.length < 10;
  };
  hint.textContent = isSummary ? "Only on this resume." : "Future resumes get this wording too.";
  box.addEventListener("input", changed);
  changed();

  const post = (path: string, body: object, signal?: AbortSignal): Promise<Response> =>
    fetch(`${serverBase()}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ folder, part: spot.part, ...body }),
      signal,
    });
  const change = async (body: { to?: string; text?: string }): Promise<void> => {
    problem.textContent = "";
    try {
      await changeResume(folder, { part: spot.part, ...body });
    } catch (err) {
      problem.textContent =
        err instanceof TypeError || (err instanceof Error && err.name === "TimeoutError")
          ? "The server didn't answer. Try again."
          : String(err instanceof Error ? err.message : err);
    }
  };
  save.addEventListener("click", () => void change({ text: box.value }));

  const choice = (text: string, name: string, pick: () => void): HTMLElement => {
    const item = make("button", "choice");
    item.type = "button";
    item.title = text;
    if (name) item.append(make("b", "", name));
    item.append(make("span", "", text));
    item.addEventListener("click", pick);
    return item;
  };

  // Nothing is offered until asked for: the wording there is usually right.
  const list = make("div", "choices");
  const asks = make("div", "asks");
  const ask = (label: string, run: (button: HTMLButtonElement) => void): void => {
    const button = make("button", "", label);
    button.type = "button";
    button.setAttribute("aria-pressed", "false");
    button.addEventListener("click", () => {
      rewording?.abort();
      for (const b of asks.children) b.setAttribute("aria-pressed", String(b === button));
      run(button);
    });
    asks.append(button);
  };
  ask("Reword", () => {
    list.replaceChildren(make("p", "hint", "Thinking…"));
    const run = (rewording = new AbortController());
    post("/api/reword", {}, run.signal)
      .then(async (res) => (res.ok ? RewordResponse.parse(await res.json()).options : []))
      .catch(() => [])
      .then((texts) => {
        if (run.signal.aborted) return;
        if (texts.length === 0) {
          list.replaceChildren(make("p", "hint", "No better wording found."));
          return;
        }
        // Into the box first, so nothing new reaches the resume unread.
        list.replaceChildren(
          ...texts.map((t) =>
            choice(t, "", () => {
              box.value = t;
              changed();
              el("editor").scrollTop = 0;
              save.focus();
            }),
          ),
        );
      });
  });
  const options = isSummary
    ? edit.summaries.map((s) => ({ ...s, name: "" }))
    : edit.bullets.slice(0, 5);
  if (options.length > 0 && !spot.proof) {
    ask("Swap", () => {
      list.replaceChildren(
        ...options.map((o) => choice(o.text, o.name, () => void change({ to: o.to }))),
      );
    });
  }

  const editor = el("editor");
  editor.replaceChildren(box, save, hint, problem, asks, list);
  if (spot.proof) hint.before(make("p", "hint", "Your summary relies on this one."));
  editor.hidden = false;
  editor.scrollTop = 0;
  putBeside(editor, spot, edit.side, 0.5);
}

async function loadSaved(folder: string): Promise<boolean> {
  const query = `?folder=${encodeURIComponent(folder)}`;
  const get = (path: string): Promise<Response> =>
    fetch(`${serverBase()}/api/saved${path}${query}`, { signal: AbortSignal.timeout(5000) });
  try {
    const saved = SavedResponse.parse(await (await get("")).json());
    if (!saved.resume) return false;
    const picture = await get("/resume.png");
    if (!picture.ok) return false;
    const img = new Image();
    img.alt = "Your resume for this job";
    img.src = URL.createObjectURL(await picture.blob());
    try {
      await img.decode();
    } finally {
      URL.revokeObjectURL(img.src);
    }
    const link = el("resume") as HTMLAnchorElement;
    link.href = `${serverBase()}/api/saved/resume.pdf${query}`;
    link.replaceChildren(img);
    await showSpots(folder);
    return true;
  } catch {
    return false; // older or stopped server: the saved line alone still stands
  }
}

/** Only the small set of blocks written by ja. Posting text never becomes HTML. */
async function openPrep(folder: string): Promise<void> {
  const dialog = el("prep") as HTMLDialogElement;
  const article = el("prep-body");
  article.textContent = "Loading interview prep…";
  dialog.showModal();
  const run = new AbortController();
  dialog.onclose = () => run.abort();
  el("prep-close").onclick = () => dialog.close();
  try {
    const res = await fetch(`${serverBase()}/api/saved/prep?folder=${encodeURIComponent(folder)}`, {
      signal: AbortSignal.any([run.signal, AbortSignal.timeout(5000)]),
    });
    if (!res.ok) throw new Error();
    const { guide } = PrepResponse.parse(await res.json());
    if (run.signal.aborted) return;
    const blocks = document.createDocumentFragment();
    for (const line of guide.split("\n")) {
      if (!line.trim()) continue;
      const prefix = /^(#{1,3}|>) /.exec(line)?.[1];
      const node = document.createElement(
        !prefix ? "p" : prefix === ">" ? "blockquote" : "h" + prefix.length,
      );
      const text = prefix ? line.slice(prefix.length + 1) : line;
      node.textContent = text.replace(/\\(.)/g, "$1");
      if (text.startsWith("**Practice** ")) {
        node.className = "practice";
        const label = document.createElement("strong");
        label.textContent = "Practice";
        node.replaceChildren(label, " " + node.textContent!.slice("**Practice** ".length));
      }
      blocks.append(node);
    }
    article.replaceChildren(blocks);
    article.scrollTop = 0;
  } catch {
    if (!run.signal.aborted)
      article.textContent =
        "The guide is unavailable. Your résumé is still saved. Rebuilding it will refresh the guide.";
  }
}

/** Swap the form for what was saved: the resume. */
async function showSaved(
  folder: string,
  view: { title: string; mark: boolean; markHint: string; applied?: boolean; buildError?: string },
): Promise<void> {
  const failed = view.buildError !== undefined;
  const loaded = !failed && (await loadSaved(folder));
  if (loaded) {
    savedFolder = folder;
    void workbench.open(folder, view.applied === true);
  }
  el("tabs").hidden = !loaded;
  el("tuck").hidden = !loaded || !framed;
  el("capture-form").hidden = true;
  el("empty-state").hidden = true;
  el("result-title").textContent = view.title;
  el("result").classList.toggle("fail", failed);
  el("result").classList.toggle("applied", view.applied === true);
  el("build-line").hidden = loaded;
  el("build-line").textContent = failed ? "Build failed" : "The résumé preview couldn’t load.";
  const retry = el("retry-preview") as HTMLButtonElement;
  retry.hidden = failed || loaded;
  retry.onclick = async () => {
    retry.disabled = true;
    try {
      await ensureServer();
      await showSaved(folder, view);
    } finally {
      retry.disabled = false;
    }
  };
  el("prep-open").hidden = !loaded;
  el("prep-open").onclick = () => void openPrep(folder);
  el("build-output").hidden = !failed;
  el("build-output").textContent = (view.buildError ?? "").split("\n").slice(0, 8).join("\n");
  el("result-body").hidden = !loaded;
  document.documentElement.classList.toggle("wide", loaded);
  placeClose("result-actions");
  const mark = el("mark-applied") as HTMLButtonElement;
  mark.hidden = view.applied === true;
  mark.disabled = !view.mark;
  mark.title = view.mark ? "" : view.markHint;
  el("result").hidden = false;
  // The saved view replaces the status box — never both.
  show("");
  // The wide view fills whatever frame it is in, so no resize tells the page.
  if (framed) sendSize();
}

/**
 * Tracked URL, unchanged text: already saved, so there is no form. The save
 * collision path passes markEnabled=false when the form text does not
 * match the folder, so a same-slug different posting is never one click
 * away from being marked applied.
 */
function showSavedState(folder: string, markEnabled = true, applied = false): Promise<void> {
  return showSaved(folder, {
    title: applied ? "Applied" : "Already saved",
    mark: markEnabled && !applied,
    applied,
    markHint: "Saved posting differs — check the folder first",
  });
}

let saving = false;

/**
 * Mark gating for a save collision: enable Mark applied only when the
 * conflicting folder is what the form shows — the same folder the tab URL
 * resolves to, with matching posting text.
 */
async function conflictMatches(
  tabUrl: string,
  description: string,
  folder: string,
): Promise<boolean> {
  const known = await resolvePosting(tabUrl);
  return !!known && known.folder === folder && samePostingText(description, known.description);
}

/** The server's capture stages, in the order they run. */
const STAGES = ["scaffold", "build", "model"];

/** Fills the bar to this stage; it never empties again mid-save. */
function setProgress(stage: string): void {
  const i = STAGES.indexOf(stage);
  if (i === -1) return;
  el("progress").style.setProperty(
    "--done",
    `${Math.round(((i + 1) / (STAGES.length + 1)) * 100)}%`,
  );
}

/** Human labels for the server's capture stages. Unknown stages keep quiet. */
function stageLabel(stage: string): string | null {
  switch (stage) {
    case "scaffold":
      return "Saving posting…";
    case "build":
      return "Building default resume…";
    case "model":
      return "Tailoring to this posting…";
    default:
      return null;
  }
}

/**
 * Polls the server's live capture stage while the POST is in flight.
 * Never overwrites the final result: the caller stops the loop first.
 */
function pollProgress(server: string, clientId: string): () => void {
  let stopped = false;
  const tick = async (): Promise<void> => {
    if (stopped) return;
    try {
      const res = await fetch(`${server}/api/progress?client=${encodeURIComponent(clientId)}`, {
        signal: AbortSignal.timeout(5000),
      });
      if (res.ok) {
        const body = (await res.json()) as { stage?: unknown };
        const label = typeof body.stage === "string" ? stageLabel(body.stage) : null;
        if (label && !stopped) {
          show(label);
          setProgress(String(body.stage));
        }
      }
    } catch {
      // Server busy or gone — the capture POST is the source of truth.
    }
    if (!stopped) {
      window.setTimeout(() => void tick(), 700);
    }
  };
  void tick();
  return () => {
    stopped = true;
  };
}

/**
 * The form while a capture is in flight: fields locked, the bar running,
 * and Cancel in place of Save. Every save() exit restores it — including the result states,
 * which move mark-applied elsewhere but never touch Cancel.
 */
function setSavingUI(savingNow: boolean): void {
  (el("save") as HTMLButtonElement).disabled = savingNow;
  el("capture-form").classList.toggle("saving", savingNow);
  // Not the whole form: the stop button sits among the fields.
  for (const id of ["details", "description"]) el(id).inert = savingNow;
  el("progress").hidden = !savingNow;
  if (savingNow) el("progress").style.setProperty("--done", "4%");
  const cancel = el("cancel-save") as HTMLButtonElement;
  cancel.hidden = !savingNow;
  if (!savingNow) cancel.disabled = false;
}

/**
 * Validates the form client-side, POSTs to the capture server, and renders
 * the folder and build state.
 */
async function save(): Promise<void> {
  if (reading) {
    const button = el("save") as HTMLButtonElement;
    button.disabled = true;
    show("Reading the posting…");
    await reading;
    button.disabled = false;
    show("");
  }
  const server = serverBase();
  const region = pickedCountry();
  if (!region) {
    show("Pick the country first: the posting doesn't say.");
    return;
  }

  let tabUrl = prefilledTabUrl;
  if (!tabUrl) {
    try {
      tabUrl = (await currentTab()).url ?? "";
    } catch {
      show("No tab URL — paste the posting URL into the description first line? Aborted.");
      return;
    }
  }
  const role = (el("role") as HTMLInputElement).value.trim();
  const description = (el("description") as HTMLTextAreaElement).value;
  const parsed = CaptureRequest.safeParse({
    url: tabUrl,
    company: (el("company") as HTMLInputElement).value.trim(),
    role,
    track,
    region,
    description,
  });
  if (!parsed.success) {
    show(
      `Fix the form:\n${parsed.error.issues.map((i) => `- ${i.path.join(".")}: ${i.message}`).join("\n")}`,
    );
    return;
  }
  if (saving) return;
  saving = true;
  setSavingUI(true);
  const clientId =
    typeof crypto !== "undefined" && "randomUUID" in crypto
      ? crypto.randomUUID()
      : String(Date.now());
  show("Saving…");
  await ensureServer();
  const stopProgress = pollProgress(server, clientId);
  // Manual abort (Cancel button) replaces the fire-and-forget timeout so
  // giving up locally also stops waiting. The 10-minute timeout stays: an
  // unanswered run still releases the form.
  const manual = new AbortController();
  const manualTimeout = window.setTimeout(() => manual.abort(), 600000);
  const cancelBtn = el("cancel-save") as HTMLButtonElement;
  let cancelled = false;
  cancelBtn.onclick = () =>
    void (async () => {
      cancelBtn.disabled = true;
      show("Cancelling…");
      let killed = false;
      try {
        const r = await fetch(`${server}/api/cancel`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ clientId }),
          signal: AbortSignal.timeout(5000),
        });
        killed = r.ok;
      } catch {
        // Server gone — killed stays false.
      }
      if (!killed) {
        // Unknown capture: already finished or server gone. Keep waiting —
        // the save itself will report.
        cancelBtn.disabled = false;
        show("Cancel didn't land — still saving…");
        return;
      }
      cancelled = true;
      manual.abort();
      stopProgress();
      window.clearTimeout(manualTimeout);
      setSavingUI(false);
      saving = false;
      show("Cancelled — nothing saved.");
    })();
  let res: Response;
  try {
    res = await fetch(`${server}/api/capture`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ...parsed.data, clientId }),
      signal: manual.signal,
    });
  } catch (err) {
    stopProgress();
    window.clearTimeout(manualTimeout);
    setSavingUI(false);
    saving = false;
    // A confirmed cancel already reported the truth above; anything else
    // is a timeout or a dead server.
    if (!cancelled) {
      show(
        err instanceof Error && err.name === "AbortError"
          ? "Capture timed out — the model may still be working; check the repo."
          : `Cannot reach ${server} — is the capture server running?`,
      );
    }
    return;
  }
  stopProgress();
  window.clearTimeout(manualTimeout);
  const body = (await res.json()) as unknown;
  if (!res.ok) {
    // Lost the race (stale form, double save): the folder is the truth
    // now, so show its saved state instead of the raw collision error.
    // No form, no save button — and Mark applied only when the form text
    // provably matches the folder's posting.
    if (res.status === 409) {
      const conflict = body as { folder?: unknown };
      if (typeof conflict?.folder === "string" && conflict.folder) {
        const markEnabled = await conflictMatches(tabUrl, description, conflict.folder);
        await showSavedState(conflict.folder, markEnabled);
        saving = false;
        setSavingUI(false);
        return;
      }
    }
    const refused = body as { error?: unknown };
    show(
      typeof refused?.error === "string"
        ? refused.error
        : `Server refused it:\n${JSON.stringify(body).slice(0, 1000)}`,
    );
    saving = false;
    setSavingUI(false);
    return;
  }
  const out = CaptureResponse.safeParse(body);
  if (!out.success) {
    show("Server replied with something unexpected — check the server log.");
    saving = false;
    setSavingUI(false);
    return;
  }
  const { folder, buildOk, buildOutput } = out.data;
  // Failed builds stay unmarked: nothing is ready to send.
  await showSaved(folder, {
    title: buildOk ? "Resume ready" : "Saved",
    mark: buildOk,
    markHint: "Fix the failed build first",
    buildError: buildOk ? undefined : buildOutput,
  });
  saving = false;
  setSavingUI(false);
}

async function markApplied(): Promise<void> {
  let tabUrl = prefilledTabUrl;
  if (!tabUrl) {
    try {
      tabUrl = (await currentTab()).url ?? "";
    } catch {
      show("No tab URL — nothing to mark.");
      return;
    }
  }
  show("Marking applied…");
  await ensureServer();
  // The letter's last words, before it is locked.
  await workbench.flush();
  let res: Response;
  try {
    res = await fetch(`${serverBase()}/api/resolve?url=${encodeURIComponent(tabUrl)}`);
  } catch {
    show("Server offline, and it would not start.");
    return;
  }
  const resolved = ResolveResponse.safeParse(await res.json());
  if (!resolved.success || !resolved.data.folder) {
    show("This page isn't tracked yet — save it first.");
    return;
  }
  const changed = await fetch(`${serverBase()}/api/status`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ folder: resolved.data.folder, status: "applied" }),
  });
  const out = StatusResponse.safeParse(await changed.json());
  if (!changed.ok || !out.success) {
    show("Status update failed — see the server log.");
    return;
  }
  show("");
  const mark = el("mark-applied") as HTMLButtonElement;
  mark.textContent = "Marked applied ✓";
  mark.disabled = true;
  // Sent, so it stays as it is.
  workbench.lock();
  closeEditor();
  document.querySelectorAll(".spot").forEach((s) => s.remove());
}

/**
 * LinkedIn declutter checkboxes. Checked means hidden; every change writes
 * storage, and the content script's storage listener applies it live on
 * open LinkedIn tabs — no reload, no server.
 */
async function initLinkedInClean(): Promise<void> {
  let current: LinkedInCleanSettings;
  try {
    const stored = await chrome.storage.local.get([LINKEDIN_CLEAN_KEY]);
    current = parseLinkedInCleanSettings(stored[LINKEDIN_CLEAN_KEY]);
  } catch {
    return;
  }
  for (const { id } of LINKEDIN_CLEAN_GROUPS) {
    const box = el(`li-${id}`) as HTMLInputElement;
    box.checked = current[id];
    box.addEventListener("change", () => {
      current = { ...current, [id]: box.checked };
      void chrome.storage.local.set({ [LINKEDIN_CLEAN_KEY]: current }).catch(() => {
        showToast("Couldn't save the LinkedIn setting.");
      });
    });
  }
}

function tellPage(msg: FormMessage): void {
  window.parent.postMessage(msg, "*");
}

/** Only the bar's own frame knows the key; anyone else's shows nothing. */
async function keyFits(): Promise<boolean> {
  const key = new URLSearchParams(location.search).get("key");
  const stored = await chrome.storage.session.get([FORM_KEY]);
  if (!key || stored[FORM_KEY] !== key) return false;
  await chrome.storage.session.remove([FORM_KEY]);
  return true;
}

function initFrame(): void {
  document.documentElement.classList.add("framed");
  if (windowKey) document.documentElement.classList.add("standalone");
  const dismiss = async (): Promise<void> => {
    await workbench.flush();
    if (windowKey) window.close();
    else tellPage({ jat: "close" });
  };
  el("close").addEventListener("click", () => void dismiss());
  el("tuck").addEventListener("click", () => tellPage({ jat: "tuck" }));
  document.addEventListener("keydown", (ev) => {
    // Mid-save, Escape would hide a run that can't be seen again.
    if (ev.key !== "Escape" || saving || (el("prep") as HTMLDialogElement).open) return;
    // Leaving a box of words is not leaving the job.
    const focus = document.activeElement;
    if (focus instanceof HTMLElement && focus.closest("#letter, #chat")) focus.blur();
    else if (el("editor").hidden) void dismiss();
    else closeEditor();
  });
}

/** Tell the page how much room this takes, from now on. */
function reportSize(): void {
  new ResizeObserver(sendSize).observe(document.querySelector("main") as HTMLElement);
}

function sendSize(): void {
  const main = document.querySelector("main") as HTMLElement;
  tellPage({
    jat: "size",
    height: Math.ceil(main.getBoundingClientRect().height),
    wide: document.documentElement.classList.contains("wide"),
  });
}

document.addEventListener("DOMContentLoaded", () => {
  void (async () => {
    if (framed && !(await keyFits())) {
      document.body.replaceChildren();
      return;
    }
    init();
  })();
});

function init(): void {
  if (framed || windowKey) initFrame();
  workbench.init();
  let pasteTimer: number | undefined;
  el("description").addEventListener("input", () => {
    modelRead = false;
    detectChoices();
    // Pasted or typed in: read it once it has settled.
    window.clearTimeout(pasteTimer);
    pasteTimer = window.setTimeout(readPosting, 800);
  });
  for (const flag of document.querySelectorAll("#region input")) {
    flag.addEventListener("click", () => {
      // The first click on the one flag shows the others; the next one picks.
      if (el("region").classList.toggle("open")) return;
      settled.country = true;
      show("");
    });
  }
  el("company").addEventListener("input", () => {
    settled.company = true;
    updateTile();
  });
  // A textarea only so long titles wrap: a role is one line.
  el("role").addEventListener("input", () => {
    settled.role = true;
    const role = el("role") as HTMLTextAreaElement;
    if (role.value.includes("\n")) role.value = role.value.replace(/\s*\n\s*/g, " ");
    detectChoices();
  });
  el("manual-entry").addEventListener("click", () => {
    el("empty-state").hidden = true;
    el("capture-form").hidden = false;
    placeClose("save-row");
    (el("company") as HTMLInputElement).focus();
  });
  el("save").addEventListener("click", () => void save());
  el("mark-applied").addEventListener("click", () => void markApplied());
  // The paper opens the PDF, except to put away an open editor.
  el("resume").addEventListener("click", (ev) => {
    if (el("editor").hidden) return;
    ev.preventDefault();
    closeEditor();
  });
  el("copy-srv").addEventListener("click", () => void (serverOnline ? copyStop() : copyStart()));
  el("health").addEventListener("click", () => {
    if (!nativeWorks) return;
    void (nativeRunning ? nativeStop() : nativeStart());
  });
  el("open-dashboard").addEventListener("click", () => void openDashboard());
  void (async () => {
    // Wait a moment for which view it is, so a saved job doesn't open as the form.
    const ready = prefill();
    if (framed) void Promise.race([ready, new Promise((r) => setTimeout(r, 700))]).then(reportSize);
    await ready;
    await checkHealth();
    await refreshNative();
    await initLinkedInClean();
  })();
  // The popup is short-lived, but while it's open keep the state honest.
  let polling = false;
  window.setInterval(() => {
    if (polling) return;
    polling = true;
    void Promise.all([checkHealth(), refreshNative()]).finally(() => {
      polling = false;
    });
  }, 5000);
}
