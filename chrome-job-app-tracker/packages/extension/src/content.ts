import { isDenied, siteEntry } from "@jat/shared/deny";
import {
  APPLY_TEXT,
  cleanText,
  companyFromPage,
  entryForFalsePositive,
  hasJobPosting,
  pickDescription,
  pickTitle,
  postingSignals,
  type PageCandidate,
} from "./extract.js";

const SELECTORS = [
  "article",
  "main",
  "[role='main']",
  "[class*='job-description']",
  "[class*='jobDescription']",
  "[id*='job-description']",
  "[data-testid*='description']",
];

const PILL_ID = "jat-pill";

const STATIC_SCRUB = [
  "script",
  "style",
  "noscript",
  "template",
  "svg",
  "canvas",
  "iframe",
  // Page chrome, never posting prose: landmarks, asides, and controls
  // (buttons, dropdowns, submit inputs).
  "header",
  "footer",
  "nav",
  "aside",
  "button",
  "select",
  '[role="banner"]',
  '[role="navigation"]',
  '[role="contentinfo"]',
  '[role="search"]',
  '[role="button"]',
  'input[type="submit"]',
  'input[type="button"]',
  '[id*="cookie" i]',
  '[class*="cookie" i]',
  '[id*="consent" i]',
  '[class*="consent" i]',
  '[aria-label*="cookie" i]',
];

/** Single class/id part that marks a container as site chrome. */
const CHROME_PART =
  /^(nav|menu|sidebar|aside|footer|header|banner|breadcrumb|pagination|pager|toolbar|modal|dialog|overlay|popup|lightbox|login|signin|signup|register|subscribe|newsletter|alert|alerts|filter|filters|search|social|share|related|similar|recommended|sponsored|ad|ads)$/;

/** Posting containers win over chrome-looking parts (job-search, job-alerts aside). */
const POSTING_HINT = /descrip|posting|content|detail|main|article/i;

/**
 * A div-soup container looks like chrome when any class/id part says so
 * (site-header, top-nav, job-alerts) unless the name marks posting content.
 */
function isChromeContainer(el: Element): boolean {
  const names = [
    el.id,
    ...(typeof el.className === "string" ? el.className.split(/\s+/) : []),
  ].filter((n) => n.length > 0);
  return names.some((name) => {
    if (POSTING_HINT.test(name)) return false;
    return name.split(/[-_]|(?=[A-Z])/).some((part) => CHROME_PART.test(part.toLowerCase()));
  });
}

/**
 * Whether the user could see this element when reading the page. Anything
 * failing here is invisible ink — display:none subtrees, hidden attributes,
 * zero-area or off-viewport boxes, transparency. Those are exactly the
 * carriers a prompt-injecting posting would use, and exactly what the user
 * cannot catch by reading. Visible prose stays, whatever it says: telling
 * "Note to AI assistants" apart from "Note to applicants" is the sandbox's
 * and the verifier's job, not the scraper's. Sub-legible type (see
 * MIN_READABLE_PX) is handled separately in visibleText: it drops the
 * element's own text but keeps normally-sized children, so font-size:0
 * whitespace-trick containers survive.
 */
function isRendered(el: Element): boolean {
  if (el.hasAttribute("hidden")) return false;
  const rects = el.getClientRects();
  if (rects.length === 0) return false;
  let onScreen = false;
  for (const r of rects) {
    if (r.right >= 0 && r.left <= window.innerWidth) {
      onScreen = true;
      break;
    }
  }
  if (!onScreen) return false;
  const style = getComputedStyle(el);
  return style.display !== "none" && style.visibility !== "hidden" && style.opacity !== "0";
}

/**
 * Sub-legible type floor in px. Text rendered below this cannot be read at
 * 100% zoom — the user could not catch it by reading — while legit fine
 * print (EEO, salary footnotes, req ids) runs 9px and up. Computed style
 * resolves em/rem/% to px, so relative sizes are covered; unparsable values
 * fail open (text kept).
 */
const MIN_READABLE_PX = 5;

function tinyText(el: Element): boolean {
  const px = parseFloat(getComputedStyle(el).fontSize);
  return Number.isFinite(px) && px < MIN_READABLE_PX;
}

/**
 * Visible text of one candidate subtree, walked live so hidden descendants
 * prune exactly where layout says they do. Scripts, styles, and
 * chrome-named containers contribute nothing; the root itself is exempt
 * from the chrome check (it was selected as a candidate, not filtered).
 */
const SCRUB_SELECTOR = STATIC_SCRUB.join(",");

/** Set apart by a blank line; other blocks only start a new one. */
const PARAGRAPH = /^(p|h[1-6]|ul|ol|table|section|article)$/;

function visibleText(el: Element, isRoot: boolean): string {
  // Same structural scrub as before, evaluated live per element.
  if (el.matches(SCRUB_SELECTOR)) return "";
  const tag = el.tagName.toLowerCase();
  if (tag === "br") return "\n";
  if (
    !isRoot &&
    (tag === "div" ||
      tag === "section" ||
      tag === "header" ||
      tag === "footer" ||
      tag === "ul" ||
      tag === "form") &&
    isChromeContainer(el)
  ) {
    return "";
  }
  if (!isRendered(el)) return "";
  // The element's own direct text in sub-legible type is unreadable ink;
  // children re-evaluate with their own sizes on recursion.
  const illegible = tinyText(el);
  const style = getComputedStyle(el);
  const keepsBreaks = /^(pre|break-spaces)/.test(style.whiteSpace);
  let out = "";
  for (const node of el.childNodes) {
    if (node.nodeType === Node.TEXT_NODE) {
      // Line breaks in the HTML source are only spaces on the page.
      const text = node.textContent ?? "";
      if (!illegible) out += keepsBreaks ? text : text.replace(/\s+/g, " ");
    } else if (node.nodeType === Node.ELEMENT_NODE) out += visibleText(node as Element, false);
  }
  // Break lines where the page does, so paragraphs don't run together.
  if (tag === "li") return `\n- ${out.trim()}`;
  if (PARAGRAPH.test(tag)) return `\n\n${out}\n\n`;
  if (style.display === "table-cell") return ` ${out} `;
  return style.display.startsWith("inline") ? out : `\n${out}\n`;
}

function largestDiv(): PageCandidate | null {
  const survivors: Element[] = [];
  for (const el of document.querySelectorAll("div")) {
    // Cheap gates first: length, then script carriers, then layout.
    if ((el.textContent ?? "").length <= 500) continue;
    if (el.querySelector("script, style, noscript")) continue;
    if (!isRendered(el)) continue;
    survivors.push(el);
  }
  let best: { text: string } | null = null;
  for (const el of survivors) {
    const text = visibleText(el, true);
    if (text.length > 500 && (!best || text.length > best.text.length)) best = { text };
  }
  return best ? { source: "largest-div", text: best.text } : null;
}

export interface Posting {
  title: string;
  url: string;
  description: string;
  /** The employer, when the page's own data names it. */
  company: string;
  /** Names the site goes by, to respell a company guessed from the URL. */
  names: string[];
}

/**
 * Reads the visible posting: collects text under posting-like selectors plus
 * a largest-div fallback, then delegates the pick to {@link pickDescription}.
 *
 * @returns title, URL, and description of the current tab
 */
export function readPosting(): Posting {
  // Candidates come from the live document; each survivor contributes
  // only the text layout says is visible.
  const candidates: PageCandidate[] = SELECTORS.flatMap((sel) =>
    [...document.querySelectorAll(sel)]
      .filter(isRendered)
      .map((el) => ({ source: sel, text: visibleText(el, true) })),
  );
  const div = largestDiv();
  if (div) candidates.push(div);
  // A short posting on a page with no such markup is still on the page.
  if (candidates.every((c) => cleanText(c.text) === "")) {
    candidates.push({ source: "body", text: visibleText(document.body, true) });
  }
  const og = document.querySelector("meta[property='og:title']")?.getAttribute("content") ?? "";
  const h1 =
    [...document.querySelectorAll("h1")]
      .filter(isRendered)
      .map((h) => cleanText(h.textContent ?? ""))
      .find((t) => t.length >= 4) ?? "";
  return {
    title: pickTitle(h1, og, document.title),
    url: location.href,
    description: pickDescription(document.title, candidates),
    company: companyFromPage(jsonLd(), document.title, location.href),
    names: [
      document.querySelector("meta[property='og:site_name']")?.getAttribute("content") ?? "",
      ...document.title.split(/\s+[|\-–—]\s+/),
      ...[...document.querySelectorAll("header img[alt]")].map((i) => i.getAttribute("alt") ?? ""),
    ]
      .map((n) => cleanText(n).slice(0, 80))
      .filter((n) => n !== "")
      .slice(0, 8),
  };
}

function jsonLd(): string[] {
  return [...document.querySelectorAll("script[type='application/ld+json']")].map(
    (s) => s.textContent ?? "",
  );
}

function controlLabels(): string[] {
  return [...document.querySelectorAll("button, a, [role='button'], input[type='submit']")]
    .map((el) => (el instanceof HTMLInputElement ? el.value : (el.textContent ?? "")).trim())
    .filter((label) => label.length > 0 && label.length < 60);
}

const PILL_CSS = `
  :host { all: initial; }
  .bar {
    --bg: #fff; --fg: #17202c; --muted: #667080; --hover: #eef0f3;
    --line: rgb(0 0 0 / .08); --accent: #f0a020;
    position: fixed; top: 16px; right: 16px; z-index: 2147483647;
    display: flex; align-items: center; gap: 2px; max-width: 420px;
    padding: 6px; overflow: hidden; border-radius: 14px;
    font: 500 13px/1.4 system-ui, sans-serif; color: var(--fg);
    background: var(--bg);
    box-shadow: 0 0 0 1px var(--line), 0 8px 28px rgb(0 0 0 / .22);
  }
  .enter { animation: enter .42s cubic-bezier(.3, 1.3, .5, 1); }
  .leave { animation: leave .16s ease-in forwards; }
  @keyframes enter { from { opacity: 0; transform: translateY(-14px) scale(.95); } }
  @keyframes leave { to { opacity: 0; transform: translateY(-8px) scale(.97); } }
  .swap > * { animation: fade .22s ease-out; }
  @keyframes fade { from { opacity: 0; transform: translateY(4px); } }
  button {
    display: inline-flex; align-items: center; margin: 0; padding: 6px 11px;
    font: inherit; color: var(--muted); background: none; border: 0;
    border-radius: 9px; cursor: pointer; white-space: nowrap;
    transition: background-color .15s, color .15s, transform .2s cubic-bezier(.3, 1.35, .5, 1);
  }
  button:hover { color: var(--fg); background: var(--hover); }
  button:active { transform: scale(.95); }
  button:focus-visible, a:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
  button.main { font-weight: 650; color: #17202c; background: var(--accent); margin-right: 4px; }
  button.main:hover { background: color-mix(in srgb, var(--accent) 86%, #fff); }
  button.pick { color: var(--fg); background: var(--hover); margin-right: 4px; }
  button.pick:hover { background: color-mix(in srgb, var(--accent) 24%, var(--hover)); }
  button[data-act=site] { display: block; max-width: 210px; overflow: hidden; text-overflow: ellipsis; }
  button[data-act=x] { padding: 7px; }
  button svg { width: 14px; height: 14px; fill: none; stroke: currentColor; stroke-width: 2.4; stroke-linecap: round; }
  span { padding: 0 8px; }
  a { color: inherit; }
  .timer { position: absolute; left: 0; bottom: 0; width: 100%; height: 2px; background: var(--accent);
    transform-origin: left; animation: timer linear forwards; }
  @keyframes timer { to { transform: scaleX(0); } }
  @media (prefers-color-scheme: dark) {
    .bar { --bg: #1b2027; --fg: #edf0f4; --muted: #a3adba; --hover: #2b323c; --line: rgb(255 255 255 / .1); --accent: #f5ac33; }
  }
  @media (prefers-reduced-motion: reduce) { * { animation: none !important; transition: none !important; } }
`;

const CLOSE =
  `<button data-act="x" title="Dismiss" aria-label="Dismiss">` +
  `<svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg></button>`;

function removePill(): void {
  const host = document.getElementById(PILL_ID);
  if (!host) return;
  // Gone at once for everything else; only the picture lingers.
  host.removeAttribute("id");
  host.shadowRoot?.querySelector(".bar")?.classList.add("leave");
  window.setTimeout(() => host.remove(), 160);
}

/**
 * Bar at the top right, in a shadow root so the page's styles stay out.
 * `actions` is button label → handler. The bar slides in once; after that
 * only its contents change.
 */
function showPill(html: string, actions: Record<string, () => void>): void {
  const old = document.getElementById(PILL_ID);
  const host = document.createElement("div");
  host.id = PILL_ID;
  const root = host.attachShadow({ mode: "open" });
  // Constructed, because a page's CSP can refuse a <style> element.
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(PILL_CSS);
  root.adoptedStyleSheets = [sheet];
  const bar = document.createElement("div");
  bar.className = `bar ${old ? "swap" : "enter"}`;
  bar.innerHTML = html;
  for (const [label, fn] of Object.entries(actions)) {
    // preventDefault for anchors (they carry href for the pointer cursor).
    bar.querySelector(`[data-act='${label}']`)?.addEventListener("click", (e) => {
      e.preventDefault();
      fn();
    });
  }
  root.append(bar);
  if (old) old.replaceWith(host);
  else document.body.appendChild(host);
}

type PillMode = "untracked" | "draft" | "applied" | "ineligible";

function markAppliedAction(): void {
  void chrome.runtime
    .sendMessage({ type: "JAT_MARK_APPLIED", url: location.href })
    .then((r: unknown) => {
      const ok = (r as { ok?: boolean } | null)?.ok === true;
      showPill(`<span>${ok ? "Marked applied ✓" : "Not saved yet"}</span>${CLOSE}`, {
        x: removePill,
      });
    });
}

/** "False positive" asks how far to go: one page, or the site it is on. */
function muteChoice(): void {
  const page = entryForFalsePositive(location.href, location.hostname);
  const site = siteEntry(location.hostname);
  showPill(
    `<span>Never ask on</span>` +
      `<button class="pick" data-act="page">This page</button>` +
      `<button class="pick" data-act="site"></button>` +
      CLOSE,
    {
      page: () => mute(page),
      site: () => mute(site),
      x: () => reminderPill(pillMode),
    },
  );
  // textContent, never HTML: the name comes from the page's address.
  const button = document
    .getElementById(PILL_ID)
    ?.shadowRoot?.querySelector<HTMLElement>("[data-act='site']");
  if (button) {
    button.textContent = `All of ${location.hostname.replace(/^www\./, "")}`;
    button.title = button.textContent;
  }
}

function mute(entry: string | null): void {
  const where = { host: location.hostname, entry, url: location.href };
  void chrome.runtime.sendMessage({ type: "JAT_FP_REPORT", ...where }).then((r: unknown) => {
    // A tracked posting can never be a false positive: the report is
    // refused, and the pill says what it is instead of vanishing.
    if ((r as { ok?: boolean } | null)?.ok !== true) {
      showPill(`<span>Already saved ✓</span>${CLOSE}`, { x: removePill });
      return;
    }
    showPill(
      `<span>Added to the <a href="#" data-act="dash">List</a> ✓</span>` +
        `<button data-act="undo">Undo</button>` +
        CLOSE,
      {
        dash: () => {
          void chrome.runtime.sendMessage({ type: "JAT_OPEN_DASHBOARD" }).catch(() => {});
        },
        undo: () => {
          clearConfirmTimer();
          void chrome.runtime
            .sendMessage({ type: "JAT_FP_UNREPORT", ...where })
            .then((u: unknown) => {
              if ((u as { ok?: boolean } | null)?.ok === true) reminderPill(pillMode);
            });
        },
        x: () => {
          clearConfirmTimer();
          removePill();
        },
      },
    );
    armConfirmTimer();
  });
}

/**
 * Tracked but not yet applied: False positive gives way to Mark applied.
 * Tracked and applied: neither — just Open and dismiss. Ruled-out
 * postings show Ineligible with a way back instead of the save reminder.
 */
function reminderPill(mode: PillMode): void {
  const buttons =
    `<button class="main" data-act="open">${mode === "untracked" ? "Save" : "Open"}</button>` +
    (mode === "draft"
      ? `<button data-act="mark">Mark applied ✓</button>`
      : mode === "untracked"
        ? `<button data-act="inelig">Ineligible</button>` +
          `<button data-act="no">False positive</button>`
        : mode === "ineligible"
          ? `<button data-act="undo-inelig">Undo</button>`
          : "") +
    CLOSE;
  const label = mode === "ineligible" ? `<span>Ineligible ✓</span>` : "";
  showPill(label + buttons, {
    // The background routes Open (tracked folder vs popup form) because
    // content scripts can open neither directly. The posting rides along:
    // the popup cannot always read the tab itself, so the pill hands over
    // the exact text its verdict used. The pill stays up — only False
    // positive and ✕ dismiss it.
    open: () => {
      const posting = currentPosting();
      void chrome.runtime
        .sendMessage({
          type: "JAT_OPEN",
          url: location.href,
          posting: {
            title: posting.title,
            description: posting.description,
            company: posting.company,
            names: posting.names,
          },
        })
        .catch(() => {});
    },
    mark: markAppliedAction,
    no: muteChoice,
    inelig: () => {
      void chrome.runtime
        .sendMessage({ type: "JAT_INELIGIBLE_MARK", url: location.href })
        .then((r: unknown) => {
          // A tracked posting can never be ineligible: the mark is
          // refused, and the pill says what it is instead of vanishing.
          if ((r as { ok?: boolean } | null)?.ok === true) {
            pillMode = "ineligible";
            showPill(
              `<span>Marked ineligible ✓</span>` + `<button data-act="undo">Undo</button>` + CLOSE,
              {
                undo: () => {
                  clearConfirmTimer();
                  void chrome.runtime
                    .sendMessage({ type: "JAT_INELIGIBLE_UNMARK", url: location.href })
                    .then((u: unknown) => {
                      if ((u as { ok?: boolean } | null)?.ok === true) {
                        pillMode = "untracked";
                        reminderPill(pillMode);
                      }
                    });
                },
                x: () => {
                  clearConfirmTimer();
                  removePill();
                },
              },
            );
            armConfirmTimer();
          } else {
            showPill(`<span>Already saved ✓</span>${CLOSE}`, {
              x: removePill,
            });
          }
        });
    },
    "undo-inelig": () => {
      void chrome.runtime
        .sendMessage({ type: "JAT_INELIGIBLE_UNMARK", url: location.href })
        .then((u: unknown) => {
          if ((u as { ok?: boolean } | null)?.ok === true) {
            pillMode = "untracked";
            reminderPill(pillMode);
          }
        });
    },
    x: removePill,
  });
}

function appliedPill(): void {
  showPill(
    `<span>Just applied?</span>` +
      `<button class="main" data-act="yes">Mark applied ✓</button>` +
      CLOSE,
    {
      yes: markAppliedAction,
      x: removePill,
    },
  );
}

async function denied(): Promise<boolean> {
  try {
    const stored = await chrome.storage.local.get(["falsePositives", "fpReported", "fpHosts"]);
    const hosts = ["falsePositives", "fpReported", "fpHosts"].flatMap((k) =>
      Array.isArray(stored[k]) ? stored[k] : [],
    );
    return isDenied(
      location.hostname,
      hosts.filter((h): h is string => typeof h === "string"),
      location.pathname,
    );
  } catch {
    return false;
  }
}

function watchApplyClicks(): void {
  // Capture phase: notice the click before the page navigates away.
  document.addEventListener(
    "click",
    (ev) => {
      const t = ev.target as Element | null;
      const hit = t?.closest?.("button, a, [role='button'], input[type='submit']");
      const label = (hit?.textContent ?? (hit as HTMLInputElement | null)?.value ?? "").trim();
      if (!(hit && label.length > 0 && label.length < 60 && APPLY_TEXT.test(label))) return;
      // Only ask when there's something to mark. On an untracked page
      // "Mark applied" would just refuse — and the swap would bury the
      // False positive button on a page the user never saved.
      void chrome.runtime
        .sendMessage({ type: "JAT_PILL_STATE", url: location.href })
        .then((s: unknown) => {
          if ((s as { tracked?: boolean } | null)?.tracked === true) {
            window.setTimeout(appliedPill, 800);
          }
        })
        .catch(() => {
          // Background unreachable — nothing to mark, stay quiet.
        });
    },
    true,
  );
}

// Only `@jat/shared/deny` is shared: the full package brings Zod along.
let cachedPosting: Posting | null = null;

/**
 * The verdict-time posting, unless the page has since filled in: a job's
 * address and title can settle the verdict before its text has loaded.
 */
function currentPosting(): Posting {
  const now = readPosting();
  const longer = now.description.length > (cachedPosting?.description.length ?? -1);
  if (cachedPosting?.url !== now.url || longer) cachedPosting = now;
  return cachedPosting;
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  // The verdict-time posting: the pill and the popup then always agree.
  if (msg?.type === "JAT_GET_POSTING") {
    sendResponse({ ok: true, posting: currentPosting() });
  }
});

/** Last rendered reminder variant, so Undo can put it back. */
let pillMode: PillMode = "untracked";

/**
 * Confirm-toast auto-dismiss. The toast is a receipt, not a workspace: it
 * clears itself after a few seconds, long enough to hit Undo. Any manual
 * dismissal clears the timer first so it can't remove a later pill.
 */
const CONFIRM_MS = 5000;
let confirmTimer: number | undefined;

function clearConfirmTimer(): void {
  window.clearTimeout(confirmTimer);
  confirmTimer = undefined;
}

function armConfirmTimer(): void {
  clearConfirmTimer();
  confirmTimer = window.setTimeout(removePill, CONFIRM_MS);
  const line = document.createElement("div");
  line.className = "timer";
  line.style.animationDuration = `${CONFIRM_MS}ms`;
  document.getElementById(PILL_ID)?.shadowRoot?.querySelector(".bar")?.append(line);
}

void (async () => {
  // After an extension reload, stale instances in open tabs lose their
  // context (chrome.runtime.id goes undefined) and every chrome.* call
  // throws "Extension context invalidated". Bail silently — the fresh
  // script runs when the tab reloads.
  // (LinkedIn declutter lives in linkedin-early.ts at document_start, so
  // modules hide on insert instead of flashing. This bundle only captures.)
  if (!chrome.runtime?.id) return;
  if (await denied()) return;
  const posting = readPosting();
  cachedPosting = posting;
  const verdict = postingSignals({
    hasJobData: hasJobPosting(jsonLd()),
    labels: controlLabels(),
    url: posting.url,
    title: posting.title,
    description: posting.description,
  });
  if (verdict.isPosting) {
    try {
      const s = (await chrome.runtime.sendMessage({
        type: "JAT_PILL_STATE",
        url: location.href,
        arriving: true,
      })) as {
        tracked?: boolean;
        applied?: boolean;
        ineligible?: boolean;
        reloading?: boolean;
      } | null;
      if (s?.reloading) {
        // The extension is swapping in a newer build, which cuts this script
        // off. The page has only just loaded, so refresh it to get the new one.
        window.setTimeout(() => location.reload(), 1000);
        return;
      }
      if (s?.tracked) pillMode = s.applied ? "applied" : "draft";
      else if (s?.ineligible) pillMode = "ineligible";
    } catch {
      // background unreachable (tests, restricted pages) — plain pill
    }
    reminderPill(pillMode);
    try {
      await chrome.runtime.sendMessage({ type: "JAT_SHOW_BADGE" });
    } catch {
      // background unreachable (tests, restricted pages) — pill is enough
    }
  }
  watchApplyClicks();
})();
