import {
  CaptureRequest,
  CaptureResponse,
  JobReadResponse,
  type NoteSection,
  EditResponse,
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
import { FORM_KEY, type FormMessage } from "./form-frame.js";
import { detectTrack, guessRegion, isOwnSite, respellCompany, samePostingText } from "./extract.js";
import {
  LINKEDIN_CLEAN_GROUPS,
  LINKEDIN_CLEAN_KEY,
  isLinkedInHost,
  parseLinkedInCleanSettings,
  type LinkedInCleanSettings,
} from "./linkedin-clean.js";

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

/** The way out sits beside the view's other buttons, and says what it does. */
function placeClose(row: "save-row" | "result-actions" | "empty-state"): void {
  const close = el("close");
  const label = row === "save-row" ? "Cancel" : "Close";
  close.querySelector("span")!.textContent = label;
  close.title = row === "empty-state" ? "" : label;
  close.hidden = !framed;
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
  try {
    const s = await chrome.storage.session.get([PENDING_POSTING_KEY]);
    const parsed = PendingPosting.safeParse(s[PENDING_POSTING_KEY]);
    if (parsed.success && Date.now() - parsed.data.at < PENDING_POSTING_TTL_MS) {
      stash = parsed.data;
    }
  } catch {
    // session storage unavailable — live tab read only
  }

  let tabUrl = "";
  let tabId: number | undefined;
  try {
    const tab = await currentTab();
    tabUrl = tab.url ?? "";
    tabId = tab.id;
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
      await chrome.storage.session.remove([PENDING_POSTING_KEY]);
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

/** Opener link for a saved folder, shared by the result and saved states. */
/** Notes are the model's markdown: lists and bold, put in as text only. */
function renderNotes(sections: NoteSection[]): void {
  const inline = (to: HTMLElement, text: string): HTMLElement => {
    text.split(/\*\*(.+?)\*\*/).forEach((part, i) => {
      const bold = i % 2 === 1;
      const node = bold ? document.createElement("strong") : document.createTextNode("");
      node.textContent = part.replace(/[*`]/g, "");
      to.append(node);
    });
    return to;
  };
  const tabs = document.createElement("div");
  tabs.className = "tabs";
  tabs.setAttribute("role", "tablist");
  const panel = document.createElement("div");
  panel.id = "notes-panel";
  panel.setAttribute("role", "tabpanel");
  const pick = (chosen: HTMLElement, text: string): void => {
    for (const tab of tabs.children) tab.setAttribute("aria-selected", String(tab === chosen));
    panel.replaceChildren(...points(text));
  };
  const points = (text: string): HTMLElement[] => {
    const out: HTMLElement[] = [];
    for (const line of text.split("\n").filter((l) => l.trim())) {
      const point = /^\s*(?:[-*]|\d+\.)\s+(.*)/.exec(line);
      if (!point) {
        out.push(inline(document.createElement("p"), line));
        continue;
      }
      let list = out.at(-1);
      if (list?.tagName !== "UL") out.push((list = document.createElement("ul")));
      list.append(inline(document.createElement("li"), point[1]));
    }
    return out;
  };
  for (const { title, text } of sections) {
    const tab = document.createElement("button");
    tab.type = "button";
    tab.textContent = title;
    tab.title = title;
    tab.setAttribute("role", "tab");
    tab.setAttribute("aria-controls", panel.id);
    tab.addEventListener("click", () => pick(tab, text));
    tabs.append(tab);
  }
  el("notes").replaceChildren(...(sections.length > 0 ? [tabs, panel] : []));
  if (sections.length > 0) pick(tabs.children[0] as HTMLElement, sections[0].text);
}

/**
 * The finished resume and its notes, loaded before anything is shown so the
 * view opens once at its full size.
 *
 * @returns false when there is nothing to show
 */
const NOTES_POLL_MS = 2000;
let notesTimer: number | undefined;

/** Shows the notes there are, and fills in the rest when they are written. */
function showNotes(folder: string, saved: SavedResponse): void {
  renderNotes(saved.notes);
  if (!saved.writing) return;
  const wait = document.createElement("p");
  wait.textContent = "Writing notes…";
  el("notes").append(wait);
  notesTimer = window.setTimeout(() => {
    fetch(`${serverBase()}/api/saved?folder=${encodeURIComponent(folder)}`, {
      signal: AbortSignal.timeout(5000),
    })
      .then(async (res) => showNotes(folder, SavedResponse.parse(await res.json())))
      .catch(() => wait.remove()); // server gone: the resume still stands
  }, NOTES_POLL_MS);
}

/** Makes the summary and each bullet on the resume's picture clickable. */
async function showSpots(folder: string): Promise<void> {
  const page = el("page");
  page.querySelectorAll(".spot").forEach((s) => s.remove());
  closeEditor();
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
  for (const spot of edit.spots) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "spot";
    button.title = "Change this";
    button.setAttribute("aria-label", `Change: ${spot.text}`);
    const share = (n: number): string => `${(n * 100).toFixed(3)}%`;
    button.style.top = share(spot.top);
    button.style.height = share(spot.bottom - spot.top);
    button.style.left = share(edit.side);
    button.style.width = share(1 - 2 * edit.side);
    button.addEventListener("click", () => openEditor(folder, spot, edit, button));
    page.append(button);
  }
}

let rewording: AbortController | undefined;

function closeEditor(): void {
  rewording?.abort();
  document.querySelector(".spot.on")?.classList.remove("on");
  el("editor").hidden = true;
  el("notes").hidden = false;
}

/** Shown in place of the notes: reword the part, or swap in approved wording. */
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
  const back = make("button", "back", "‹ Notes");
  back.type = "button";
  back.addEventListener("click", closeEditor);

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
  const change = async (body: object): Promise<void> => {
    problem.textContent = "";
    el("result-body").classList.add("busy");
    try {
      const res = await post("/api/change", body, AbortSignal.timeout(30000));
      if (!res.ok) {
        problem.textContent =
          ((await res.json()) as { error?: string }).error ?? "That didn't work.";
        return;
      }
      await loadSaved(folder);
    } catch {
      problem.textContent = "The server didn't answer. Try again.";
    } finally {
      el("result-body").classList.remove("busy");
    }
  };
  save.addEventListener("click", () => void change({ text: box.value }));

  const choices = (title: string): { section: HTMLElement; list: HTMLElement } => {
    const section = make("section", "");
    const list = make("div", "choices");
    section.append(make("h2", "", title), list);
    return { section, list };
  };
  const choice = (text: string, name: string, pick: () => void): HTMLElement => {
    const item = make("button", "choice");
    item.type = "button";
    item.title = text;
    if (name) item.append(make("b", "", name));
    item.append(make("span", "", text));
    item.addEventListener("click", pick);
    return item;
  };

  const reword = choices("Reword");
  reword.list.append(make("p", "hint", "Thinking…"));
  const swap = choices("Swap");
  const options = isSummary
    ? edit.summaries.map((s) => ({ ...s, name: "" }))
    : edit.bullets.slice(0, 5);
  swap.list.append(...options.map((o) => choice(o.text, o.name, () => void change({ to: o.to }))));
  swap.section.hidden = options.length === 0;

  const editor = el("editor");
  editor.replaceChildren(back, box, save, hint, problem, reword.section, swap.section);
  if (spot.proof) hint.before(make("p", "hint", "Your summary relies on this one."));
  el("notes").hidden = true;
  editor.hidden = false;
  editor.scrollTop = 0;

  const run = (rewording = new AbortController());
  post("/api/reword", {}, run.signal)
    .then(async (res) => (res.ok ? RewordResponse.parse(await res.json()).options : []))
    .catch(() => [])
    .then((texts) => {
      if (run.signal.aborted) return;
      reword.section.hidden = texts.length === 0;
      // Into the box first, so nothing new reaches the resume unread.
      reword.list.replaceChildren(
        ...texts.map((t) =>
          choice(t, "", () => {
            box.value = t;
            changed();
            editor.scrollTop = 0;
            save.focus();
          }),
        ),
      );
    });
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
    await img.decode();
    const link = el("resume") as HTMLAnchorElement;
    link.href = `${serverBase()}/api/saved/resume.pdf${query}`;
    link.replaceChildren(img);
    window.clearTimeout(notesTimer);
    showNotes(folder, saved);
    void showSpots(folder);
    return true;
  } catch {
    return false; // older or stopped server: the saved line alone still stands
  }
}

/** Swap the form for what was saved: the resume beside its notes. */
async function showSaved(
  folder: string,
  view: { title: string; mark: boolean; markHint: string; applied?: boolean; buildError?: string },
): Promise<void> {
  const failed = view.buildError !== undefined;
  const loaded = !failed && (await loadSaved(folder));
  el("capture-form").hidden = true;
  el("empty-state").hidden = true;
  el("result-title").textContent = view.title;
  el("result").classList.toggle("fail", failed);
  el("build-line").hidden = !failed;
  el("build-line").textContent = "Build failed";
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
  el("close").addEventListener("click", () => tellPage({ jat: "close" }));
  document.addEventListener("keydown", (ev) => {
    // Mid-save, Escape would hide a run that can't be seen again.
    if (ev.key === "Escape" && !saving) tellPage({ jat: "close" });
  });
}

/** Tell the page how much room this takes, from now on. */
function reportSize(): void {
  const main = document.querySelector("main") as HTMLElement;
  new ResizeObserver(() => {
    tellPage({
      jat: "size",
      height: Math.ceil(main.getBoundingClientRect().height),
      wide: document.documentElement.classList.contains("wide"),
    });
  }).observe(main);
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
  if (framed) initFrame();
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
