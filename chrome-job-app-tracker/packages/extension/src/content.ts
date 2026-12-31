import { isDenied, siteEntry } from "@jat/shared/deny";
import { boardJobUrl, isBoard } from "@jat/shared/urls";
import type { FormMessage } from "./form-frame.js";
import {
  APPLY_TEXT,
  cleanText,
  companyFromPage,
  countryFromPage,
  entryForFalsePositive,
  hasJobPosting,
  isEasyApply,
  pickDescription,
  pickTitle,
  postingSignals,
  withoutMoreJobs,
  type PageCandidate,
  type RegionCode,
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
  /** Where the job is, when the page's own data says. */
  country: RegionCode | "";
  /** The site's own icon. */
  icon: string;
}

/** The sharpest icon the page offers, else the address browsers try. */
function siteIcon(): string {
  const size = (link: HTMLLinkElement): number => {
    if (/svg/.test(link.type) || /\.svg(\?|$)/.test(link.href)) return 1000;
    const stated = Number.parseInt(link.getAttribute("sizes") ?? "", 10);
    return stated || (link.rel.includes("apple") ? 180 : 16);
  };
  // The tile behind it is white, which an icon meant for dark tabs may be too.
  const best = [
    ...document.querySelectorAll<HTMLLinkElement>(
      'link[rel~="icon" i][href], link[rel="apple-touch-icon" i][href]',
    ),
  ]
    .filter((link) => !link.media.includes("dark"))
    .sort((a, b) => size(b) - size(a))[0];
  return best?.href || new URL("/favicon.ico", location.href).href;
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
  const text = pickDescription(document.title, candidates);
  return {
    title: pickTitle(h1, og, document.title),
    url: location.href,
    description: location.hostname.endsWith("linkedin.com") ? withoutMoreJobs(text) : text,
    company: companyFromPage(jsonLd(), document.title, location.href),
    country: countryFromPage(jsonLd()),
    icon: siteIcon(),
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

/** Space between the bar and the bottom of the window. */
const BAR_GAP = 24;

const PILL_CSS = `
  :host { all: initial; }
  .bar {
    --bg: #fff; --fg: #17202c; --muted: #667080; --hover: #eef0f3;
    --line: rgb(0 0 0 / .08); --accent: #f0a020;
    position: fixed; bottom: ${BAR_GAP}px; left: 50%; translate: -50%; z-index: 2147483647;
    display: flex; align-items: center; gap: 2px; width: max-content; max-width: calc(100vw - 32px);
    padding: 6px; overflow: hidden; border-radius: 14px;
    font: 500 13px/1.4 system-ui, sans-serif; color: var(--fg);
    background: var(--bg);
    box-shadow: 0 0 0 1px var(--line), 0 8px 28px rgb(0 0 0 / .22);
  }
  .enter { animation: enter .42s cubic-bezier(.3, 1.3, .5, 1); }
  .leave { animation: leave .16s ease-in forwards; }
  @keyframes enter { from { opacity: 0; transform: translateY(14px) scale(.95); } }
  @keyframes leave { to { opacity: 0; transform: translateY(8px) scale(.97); } }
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
  /* Save by itself is the whole bar: no box around it. */
  .bar:has(> .main:only-child) { padding: 0; background: none; border-radius: 12px;
    box-shadow: 0 1px 2px rgb(0 0 0 / .16), 0 6px 18px rgb(0 0 0 / .2); }
  .main:only-child { margin: 0; padding: 10px 24px; border-radius: 12px; font-size: 14px; }
  .main:only-child:focus-visible { outline-offset: -4px; outline-color: #17202c; }
  button.pick { color: var(--fg); background: var(--hover); margin-right: 4px; }
  button.pick:hover { background: color-mix(in srgb, var(--accent) 24%, var(--hover)); }
  button[data-act=site] { display: block; max-width: 210px; overflow: hidden; text-overflow: ellipsis; }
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

function removePill(): void {
  const host = document.getElementById(PILL_ID);
  if (!host) return;
  // Gone at once for everything else; only the picture lingers.
  host.removeAttribute("id");
  host.shadowRoot?.querySelector(".bar")?.classList.add("leave");
  window.setTimeout(() => host.remove(), 160);
}

/**
 * Bar at the bottom centre, in a shadow root so the page's styles stay out.
 * `actions` is button label → handler. The bar slides in once; after that
 * only its contents change.
 */
function showPill(html: string, actions: Record<string, () => void>): void {
  // An older receipt's timer must not take this bar down.
  clearReceiptTimer();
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
      // The page can reach these buttons too; only a person may press them.
      if (e.isTrusted) fn();
    });
  }
  root.append(bar);
  if (old) old.replaceWith(host);
  else document.body.appendChild(host);
  clearPageFooter();
}

/**
 * The bar has no close button, so it must never sit on something the page
 * pins to the bottom, like its own Apply or Next: lift it above that.
 */
function clearPageFooter(): void {
  const bar = document.getElementById(PILL_ID)?.shadowRoot?.querySelector<HTMLElement>(".bar");
  if (!bar) return;
  const spot = bar.getBoundingClientRect();
  const y = window.innerHeight - BAR_GAP - spot.height / 2;
  let top = window.innerHeight;
  for (const x of [spot.left, spot.left + spot.width / 2, spot.right]) {
    for (const hit of document.elementsFromPoint(x, y)) {
      if (hit.id === PILL_ID) continue;
      const box = hit.getBoundingClientRect();
      const pinned = /^(fixed|sticky)$/.test(getComputedStyle(hit).position);
      // Taller than this is a dialog or the page's own frame, not a footer.
      if (pinned && box.height < window.innerHeight / 3) top = Math.min(top, box.top);
    }
  }
  bar.style.bottom = `${window.innerHeight - top + BAR_GAP}px`;
}

const FORM_ID = "jat-form";
/** Local file, so slower than this means the page refused to frame it. */
const FORM_WAIT_MS = 2500;

/** Narrower windows can't fit the posting and the resume side by side. */
const DOCK_MIN = 1000;

const FORM_CSS = `
  :host { all: initial; }
  iframe {
    position: fixed; bottom: 24px; left: 50%; translate: -50%; z-index: 2147483647;
    width: min(460px, calc(100vw - 32px)); height: 0; max-height: calc(100vh - 48px);
    border: 0; border-radius: 18px; color-scheme: light dark; opacity: 0;
    transform: translateY(16px) scale(.97); transform-origin: bottom;
    box-shadow: 0 0 0 1px rgb(127 127 127 / .22), 0 18px 60px rgb(0 0 0 / .38);
    transition: height .22s cubic-bezier(.2, .8, .2, 1), opacity .18s, transform .3s cubic-bezier(.3, 1.3, .5, 1);
  }
  /* As tall as the window allows, and as wide as a letter page that tall. */
  iframe.wide {
    height: calc(100vh - 48px) !important;
    width: min(max(560px, (100vh - 48px) * 8.5 / 11), calc(100vw - 32px));
  }
  /* Beside the posting, where there is room for both. */
  @media (min-width: ${DOCK_MIN}px) {
    iframe.wide {
      left: auto; right: 16px; translate: none;
      width: clamp(480px, (100vh - 48px) * 8.5 / 11, 50vw);
    }
  }
  iframe.tucked { visibility: hidden; }
  button {
    position: fixed; right: 0; top: 40%; z-index: 2147483647; padding: 14px 10px;
    font: 600 13px system-ui, sans-serif; writing-mode: vertical-rl; cursor: pointer;
    color: #17202c; background: #f0a020; border: 0; border-radius: 12px 0 0 12px;
    box-shadow: 0 6px 24px rgb(0 0 0 / .3);
  }
  button[hidden] { display: none; }
  iframe.ready { opacity: 1; transform: none; }
  @media (prefers-reduced-motion: reduce) { iframe { transition: none; } }
`;

/**
 * The save form, in place of the bar, over the posting it is about. The
 * shadow root is closed: the frame's address holds the key.
 */
function openForm(key: string): void {
  document.getElementById(FORM_ID)?.remove();
  const host = document.createElement("div");
  host.id = FORM_ID;
  const root = host.attachShadow({ mode: "closed" });
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(FORM_CSS);
  root.adoptedStyleSheets = [sheet];
  const frame = document.createElement("iframe");
  frame.title = "Save this job";
  frame.allow = "clipboard-write";

  const back = document.createElement("button");
  back.type = "button";
  back.hidden = true;
  back.textContent = "Résumé and letter";
  const tuck = (away: boolean): void => {
    frame.classList.toggle("tucked", away);
    back.hidden = !away;
    makeRoom();
    if (!away) frame.focus();
  };
  back.addEventListener("click", () => tuck(false));

  // The page gives up the width the panel takes, so nothing is hidden under it.
  const page = document.documentElement;
  const margin = page.style.getPropertyValue("margin-right");
  const priority = page.style.getPropertyPriority("margin-right");
  const giveBack = (): void => {
    if (margin) page.style.setProperty("margin-right", margin, priority);
    else page.style.removeProperty("margin-right");
  };
  const makeRoom = (): void => {
    const docked =
      frame.classList.contains("wide") &&
      !frame.classList.contains("tucked") &&
      window.innerWidth >= DOCK_MIN;
    if (docked) page.style.setProperty("margin-right", `${frame.offsetWidth + 32}px`, "important");
    else giveBack();
  };
  window.addEventListener("resize", makeRoom);

  const close = (): void => {
    window.clearTimeout(timer);
    window.removeEventListener("resize", makeRoom);
    giveBack();
    window.removeEventListener("message", onMessage);
    host.remove();
  };
  const onMessage = (ev: MessageEvent): void => {
    if (ev.source !== frame.contentWindow) return;
    const msg = ev.data as FormMessage | null;
    if (msg?.jat === "size") {
      if (!frame.classList.contains("ready")) {
        window.clearTimeout(timer);
        frame.classList.add("ready");
        frame.focus();
        removePill();
      }
      frame.classList.toggle("wide", msg.wide);
      frame.style.height = `${msg.height}px`;
      makeRoom();
    } else if (msg?.jat === "tuck") {
      tuck(true);
    } else if (msg?.jat === "close") {
      close();
      void showCurrentPill();
    }
  };
  const timer = window.setTimeout(() => {
    close();
    void chrome.runtime
      .sendMessage({ type: "JAT_OPEN_POPUP", url: location.href, posting: currentPosting() })
      .catch(() => {});
  }, FORM_WAIT_MS);
  window.addEventListener("message", onMessage);
  document.body.append(host);
  frame.src = `${chrome.runtime.getURL("popup.html")}?key=${key}`;
  root.append(frame, back);
}

type PillMode = "untracked" | "draft" | "applied";

/** A line that says what happened and clears itself. */
function receipt(html: string, actions: Record<string, () => void> = {}): void {
  showPill(html, actions);
  armReceiptTimer();
}

function markAppliedAction(): void {
  void chrome.runtime
    .sendMessage({ type: "JAT_MARK_APPLIED", url: location.href })
    .then((r: unknown) => {
      const ok = (r as { ok?: boolean } | null)?.ok === true;
      if (ok) pillMode = "applied";
      receipt(`<span>${ok ? "Marked applied ✓" : "Not saved yet"}</span>`);
    });
}

/** "Not a job" asks how far to go: one page, or the site it is on. */
function muteChoice(): void {
  const page = entryForFalsePositive(location.href, location.hostname);
  const site = siteEntry(location.hostname);
  showPill(
    `<span>Never ask on</span>` +
      `<button class="pick" data-act="page">This page</button>` +
      `<button class="pick" data-act="site"></button>` +
      `<button data-act="back">Cancel</button>`,
    {
      page: () => mute(page),
      site: () => mute(site),
      back: () => reminderPill(pillMode),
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
    // A saved posting is a job: the report is refused, and the bar says
    // what the page is instead of vanishing.
    if ((r as { ok?: boolean } | null)?.ok !== true) {
      receipt(`<span>Already saved ✓</span>`);
      return;
    }
    receipt(
      `<span>Added to <a href="#" data-act="dash">Not job postings</a> ✓</span>` +
        `<button data-act="undo">Undo</button>`,
      {
        dash: () => {
          void chrome.runtime.sendMessage({ type: "JAT_OPEN_DASHBOARD" }).catch(() => {});
        },
        undo: () => {
          void chrome.runtime
            .sendMessage({ type: "JAT_FP_UNREPORT", ...where })
            .then((u: unknown) => {
              if ((u as { ok?: boolean } | null)?.ok === true) reminderPill(pillMode);
            });
        },
      },
    );
  });
}

/** Opens the form here, or on the job's own page when this one is a list. */
function openPosting(): void {
  const job = boardJobUrl(location.href);
  if (job && !/^\/(jobs\/view\/|viewjob$)/.test(location.pathname)) {
    void chrome.runtime.sendMessage({ type: "JAT_OPEN_JOB", url: job }).catch(() => {});
    return;
  }
  // The posting rides along: the form cannot read the page itself, so the
  // bar hands over the exact text its verdict used.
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
        country: posting.country,
        icon: posting.icon,
      },
    })
    .then((r: unknown) => {
      const { via, key } = (r ?? {}) as { via?: string; key?: string };
      if (via === "form" && key) openForm(key);
    })
    .catch(() => {});
}

/** New: Save, or say it's not a job. Saved: open it, and mark it applied. */
function reminderPill(mode: PillMode): void {
  const buttons = {
    untracked:
      `<button class="main" data-act="open">Save</button>` +
      // Boards only get the bar for real jobs, and muting one would mute lists.
      (isBoard(location.hostname) ? "" : `<button data-act="no">Not a job</button>`),
    draft:
      `<button class="main" data-act="open">Open</button>` +
      `<button data-act="mark">Mark applied</button>`,
    applied: `<span>Applied ✓</span><button class="pick" data-act="open">Open</button>`,
  };
  showPill(buttons[mode], {
    open: openPosting,
    mark: markAppliedAction,
    no: muteChoice,
  });
}

function appliedPill(): void {
  showPill(
    `<span>Did you apply?</span>` +
      `<button class="main" data-act="yes">Mark applied</button>` +
      `<button data-act="later">Not yet</button>`,
    { yes: markAppliedAction, later: () => reminderPill(pillMode) },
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
      // "Mark applied" would just refuse — and the swap would bury
      // "Not a job" on a page the user never saved.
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

// Only the parts of `@jat/shared` without Zod are shared: the full package brings Zod along.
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
/** This tab was opened to save its job. */
let openOnArrival = false;

/** Long enough to read a receipt and hit its Undo. */
const RECEIPT_MS = 5000;
let receiptTimer: number | undefined;

function clearReceiptTimer(): void {
  window.clearTimeout(receiptTimer);
  receiptTimer = undefined;
}

function armReceiptTimer(): void {
  receiptTimer = window.setTimeout(removePill, RECEIPT_MS);
  const line = document.createElement("div");
  line.className = "timer";
  line.style.animationDuration = `${RECEIPT_MS}ms`;
  document.getElementById(PILL_ID)?.shadowRoot?.querySelector(".bar")?.append(line);
}

/**
 * Ask the background what this page is by now.
 *
 * @returns true when the extension is about to reload itself
 */
async function refreshPillMode(arriving: boolean): Promise<boolean> {
  try {
    const s = (await chrome.runtime.sendMessage({
      type: "JAT_PILL_STATE",
      url: location.href,
      arriving,
    })) as {
      tracked?: boolean;
      applied?: boolean;
      reloading?: boolean;
      open?: boolean;
    } | null;
    if (s?.reloading) return true;
    if (s?.open) openOnArrival = true;
    pillMode = s?.tracked ? (s.applied ? "applied" : "draft") : "untracked";
  } catch {
    // background unreachable (tests, restricted pages) — keep what we know
  }
  return false;
}

/**
 * LinkedIn and Indeed swap jobs in place, so look again every second. The bar
 * shows for jobs you apply for on the board itself; the others are saved on
 * the company's page, where applying happens. A saved job always shows.
 */
function watchBoard(): void {
  let seen: string | undefined;
  const look = async (): Promise<void> => {
    // A newer build replaced this script; the page needs a refresh to use it.
    if (!chrome.runtime?.id) window.clearInterval(timer);
    if (!chrome.runtime?.id || document.hidden) return;
    const job = boardJobUrl(location.href);
    const easy =
      job !== null &&
      [...document.querySelectorAll("button, a, [role='button']")].some((el) =>
        isEasyApply(el.textContent ?? "", el.getAttribute("aria-label") ?? ""),
      );
    const now = `${job} ${easy}`;
    if (now === seen) return;
    const arriving = seen === undefined;
    seen = now;
    if (job && (await refreshPillMode(arriving))) {
      window.setTimeout(() => location.reload(), 1000);
      return;
    }
    if (seen !== now) return;
    if (!job || (!easy && pillMode === "untracked")) removePill();
    else reminderPill(pillMode);
    if (openOnArrival) {
      openOnArrival = false;
      await textSettled();
      openPosting();
    }
  };
  const timer = window.setInterval(() => void look(), 1000);
  void look();
}

/** Waits, up to six seconds, until the page has stopped adding text. */
async function textSettled(): Promise<void> {
  let before = -1;
  for (let i = 0; i < 8; i++) {
    const { length } = readPosting().description;
    if (length === before && length > 400) return;
    before = length;
    await new Promise((r) => window.setTimeout(r, 750));
  }
}

/** The bar again after the form, which may have saved the job. */
async function showCurrentPill(): Promise<void> {
  await refreshPillMode(false);
  reminderPill(pillMode);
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
  if (isBoard(location.hostname)) {
    watchBoard();
    watchApplyClicks();
    return;
  }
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
    if (await refreshPillMode(true)) {
      // The extension is swapping in a newer build, which cuts this script
      // off. The page has only just loaded, so refresh it to get the new one.
      window.setTimeout(() => location.reload(), 1000);
      return;
    }
    reminderPill(pillMode);
    try {
      await chrome.runtime.sendMessage({ type: "JAT_SHOW_BADGE" });
    } catch {
      // background unreachable (tests, restricted pages) — pill is enough
    }
  }
  watchApplyClicks();
  // Pages pin and unpin their footers as they scroll and load.
  document.addEventListener("scrollend", clearPageFooter, { passive: true });
  window.addEventListener("resize", clearPageFooter);
})();
