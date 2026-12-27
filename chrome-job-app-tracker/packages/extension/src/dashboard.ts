import { NEVER_JOB_SITES, normalizeFalsePositiveEntry, normalizeIneligibleUrls } from "@jat/shared";
import {
  FALSE_POSITIVES,
  INELIGIBLE,
  addToList,
  listKeys,
  readList,
  removeFromList,
  syncList,
  type ListSpec,
} from "./lists.js";

function el<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`missing #${id}`);
  return node as T;
}

interface Section {
  /** Id prefix of the section's elements: `fp-list`, `fp-count`, … */
  id: string;
  spec: ListSpec;
  /** Typed text to a list entry, null when it can't be read. */
  parse: (raw: string) => string | null;
  error: string;
  /** How an entry reads: the site, the rest, and a label for its reach. */
  describe: (entry: string) => { site: string; rest: string; scope?: string };
}

function splitEntry(entry: string): { site: string; rest: string } {
  const slash = entry.indexOf("/");
  const host = slash === -1 ? entry : entry.slice(0, slash);
  return {
    site: host.replace(/^\*\./, "").replace(/^www\./, ""),
    rest: slash === -1 ? "" : entry.slice(slash),
  };
}

const SECTIONS: Section[] = [
  {
    id: "fp",
    spec: FALSE_POSITIVES,
    parse: normalizeFalsePositiveEntry,
    error: "That isn't an address. Try example.com, *.example.com or a page's link.",
    describe: (entry) => {
      const parts = splitEntry(entry);
      const scope = parts.rest
        ? "Page"
        : entry.startsWith("*.")
          ? "Site and subdomains"
          : "Whole site";
      return { ...parts, scope };
    },
  },
  {
    id: "in",
    spec: INELIGIBLE,
    parse: (raw) => normalizeIneligibleUrls([raw])[0] ?? null,
    error: "That isn't a link. Paste the posting's full address, starting with https://.",
    describe: (entry) => splitEntry(entry.replace(/^https?:\/\//, "")),
  },
];

const REMOVE_ICON = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>`;

function text(className: string, value: string): HTMLSpanElement {
  const span = document.createElement("span");
  span.className = className;
  span.textContent = value;
  return span;
}

function row(section: Section, entry: string): HTMLLIElement {
  const { site, rest, scope } = section.describe(entry);
  const li = document.createElement("li");
  li.dataset.entry = entry;
  const name = document.createElement("span");
  name.className = "entry";
  name.title = entry;
  name.append(text("site", site), text("rest", rest));
  li.append(name);
  if (scope) li.append(text("scope", scope));
  const remove = document.createElement("button");
  remove.type = "button";
  remove.className = "remove";
  remove.title = "Remove";
  remove.setAttribute("aria-label", `Remove ${entry}`);
  remove.innerHTML = REMOVE_ICON;
  remove.addEventListener("click", () => {
    void removeFromList(section.spec, entry).then(() => refresh(section));
  });
  li.append(remove);
  return li;
}

/** Storage is the working copy: renders read it, never the file. */
async function render(section: Section): Promise<void> {
  const shown = (entry: string): string => {
    const { site, rest } = section.describe(entry);
    return site + rest;
  };
  const entries = (await readList(section.spec)).sort((a, b) => shown(a).localeCompare(shown(b)));
  el(`${section.id}-count`).textContent = String(entries.length);
  el(`${section.id}-list`).replaceChildren(...entries.map((e) => row(section, e)));
  el(`${section.id}-list`).hidden = entries.length === 0;
  el(`${section.id}-empty`).hidden = entries.length > 0;
}

/** Show the change at once, then save it and show what the file added. */
async function refresh(section: Section): Promise<void> {
  await render(section);
  const saved = await syncList(section.spec);
  el("offline").hidden = saved;
  await render(section);
}

function wire(section: Section): void {
  const input = el<HTMLInputElement>(`${section.id}-input`);
  const error = el(`${section.id}-error`);
  const showError = (message: string): void => {
    error.textContent = message;
    error.hidden = !message;
    input.setAttribute("aria-invalid", String(message !== ""));
  };
  input.addEventListener("input", () => showError(""));
  el(`${section.id}-form`).addEventListener("submit", (ev) => {
    ev.preventDefault();
    const entry = section.parse(input.value);
    if (!entry) {
      showError(section.error);
      return;
    }
    showError("");
    // Cleared now: the steps below must never wipe what's typed next.
    input.value = "";
    void addToList(section.spec, [entry]).then(() => refresh(section));
  });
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
      const { site, rest } = splitEntry(entry);
      const li = document.createElement("li");
      li.textContent = site + rest;
      return li;
    }),
  );
  for (const section of SECTIONS) {
    wire(section);
    void render(section);
  }
  void startServer().then(() => Promise.all(SECTIONS.map(refresh)));
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local") return;
    for (const section of SECTIONS) {
      if (listKeys(section.spec).some((k) => k in changes)) void render(section);
    }
  });
});
