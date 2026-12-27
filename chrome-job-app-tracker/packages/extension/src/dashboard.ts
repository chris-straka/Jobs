import { NEVER_JOB_SITES, normalizeFalsePositiveEntry } from "@jat/shared";
import { LIST_KEYS, addToList, readList, removeFromList, syncList } from "./lists.js";

function el<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`missing #${id}`);
  return node as T;
}

/** How an entry reads: the site, the rest, and how far it reaches. */
function describe(entry: string): { site: string; rest: string; scope: string } {
  const slash = entry.indexOf("/");
  const host = slash === -1 ? entry : entry.slice(0, slash);
  return {
    site: host.replace(/^\*\./, "").replace(/^www\./, ""),
    rest: slash === -1 ? "" : entry.slice(slash),
    scope: slash !== -1 ? "Page" : host.startsWith("*.") ? "Site and subdomains" : "Whole site",
  };
}

function shown(entry: string): string {
  const { site, rest } = describe(entry);
  return site + rest;
}

const REMOVE_ICON = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>`;

function text(className: string, value: string): HTMLSpanElement {
  const span = document.createElement("span");
  span.className = className;
  span.textContent = value;
  return span;
}

function row(entry: string): HTMLLIElement {
  const { site, rest, scope } = describe(entry);
  const li = document.createElement("li");
  li.dataset.entry = entry;
  const name = document.createElement("span");
  name.className = "entry";
  name.title = entry;
  name.append(text("site", site), text("rest", rest));
  li.append(name, text("scope", scope));
  const remove = document.createElement("button");
  remove.type = "button";
  remove.className = "remove";
  remove.title = "Remove";
  remove.setAttribute("aria-label", `Remove ${entry}`);
  remove.innerHTML = REMOVE_ICON;
  remove.addEventListener("click", () => {
    void removeFromList(entry).then(refresh);
  });
  li.append(remove);
  return li;
}

/** Storage is the working copy: renders read it, never the file. */
async function render(): Promise<void> {
  const entries = (await readList()).sort((a, b) => shown(a).localeCompare(shown(b)));
  el("fp-count").textContent = String(entries.length);
  el("fp-list").replaceChildren(...entries.map(row));
  el("fp-list").hidden = entries.length === 0;
  el("fp-empty").hidden = entries.length > 0;
}

/** Show the change at once, then save it and show what the file added. */
async function refresh(): Promise<void> {
  await render();
  el("offline").hidden = await syncList();
  await render();
}

function showError(message: string): void {
  el("fp-error").textContent = message;
  el("fp-error").hidden = !message;
  el("fp-input").setAttribute("aria-invalid", String(message !== ""));
}

function add(): void {
  const input = el<HTMLInputElement>("fp-input");
  const entry = normalizeFalsePositiveEntry(input.value);
  if (!entry) {
    showError("That isn't an address. Try example.com, *.example.com or a page's link.");
    return;
  }
  showError("");
  // Cleared now: the steps below must never wipe what's typed next.
  input.value = "";
  void addToList(entry).then(refresh);
}

async function startServer(): Promise<void> {
  try {
    await chrome.runtime.sendMessage({ type: "JAT_ENSURE_SERVER" });
  } catch {
    // worker unreachable — the sync itself reports whether the server is up
  }
}

document.addEventListener("DOMContentLoaded", () => {
  el("builtin-count").textContent = String(NEVER_JOB_SITES.length);
  el("builtin-list").append(
    ...NEVER_JOB_SITES.map((entry) => {
      const li = document.createElement("li");
      li.textContent = shown(entry);
      return li;
    }),
  );
  el("fp-input").addEventListener("input", () => showError(""));
  el("fp-form").addEventListener("submit", (ev) => {
    ev.preventDefault();
    add();
  });
  void render();
  void startServer().then(refresh);
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "local" && LIST_KEYS.some((k) => k in changes)) void render();
  });
});
