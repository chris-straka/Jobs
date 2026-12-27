import type { ShareApp, ShareSnapshot } from "@jat/shared";
import { MOTION_CSS } from "./motion.js";
import { countStages, trailScene } from "./trail.js";

const DAY_MS = 24 * 60 * 60 * 1000;
const WEEKS_SHOWN = 10;
const ROWS_BEFORE_FOLD = 8;

const REGIONS: Record<ShareApp["region"], string> = {
  ca: "🇨🇦\u2002Canada",
  us: "🇺🇸\u2002United States",
  uk: "🇬🇧\u2002United Kingdom",
};

function esc(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

// Days are plain YYYY-MM-DD; UTC midnight keeps the arithmetic free of DST.
const toMs = (day: string): number => Date.parse(`${day}T00:00:00Z`);
const toDay = (ms: number): string => new Date(ms).toISOString().slice(0, 10);

function shortDate(day: string): string {
  return new Intl.DateTimeFormat("en-CA", {
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  }).format(toMs(day));
}

function ago(day: string, today: string): string {
  const days = Math.max(0, Math.round((toMs(today) - toMs(day)) / DAY_MS));
  if (days === 0) return "today";
  if (days === 1) return "yesterday";
  if (days < 14) return `${days} days ago`;
  if (days < 60) return `${Math.round(days / 7)} weeks ago`;
  return `${Math.round(days / 30)} months ago`;
}

const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;

function weekStart(day: string): string {
  const ms = toMs(day);
  const sinceMonday = (new Date(ms).getUTCDay() + 6) % 7;
  return toDay(ms - sinceMonday * DAY_MS);
}

/** Applications sent per week, oldest first, ending with this week. */
export function weeklySent(apps: ShareApp[], today: string): { week: string; sent: number }[] {
  const last = toMs(weekStart(today));
  return Array.from({ length: WEEKS_SHOWN }, (_, i) => {
    const week = toDay(last - (WEEKS_SHOWN - 1 - i) * 7 * DAY_MS);
    return { week, sent: apps.filter((a) => a.applied && weekStart(a.applied) === week).length };
  });
}

const isInterviewing = (a: ShareApp) => a.stage === "interviewing";
const isOffer = (a: ShareApp) => a.stage === "offer";
const reachedInterview = (a: ShareApp) =>
  a.interviewing !== null || a.offer !== null || isInterviewing(a) || isOffer(a);

function tracker(a: ShareApp): string {
  const steps = [
    { name: "Applied", on: true, day: a.applied },
    { name: "Interview", on: reachedInterview(a), day: a.interviewing },
    { name: "Offer", on: isOffer(a), day: a.offer },
  ];
  return `<ol class="steps">${steps
    .map(
      (s, i) =>
        `<li class="${s.on ? "on" : ""}${steps[i + 1]?.on ? " past" : ""}"><span class="dot"></span><span>${s.name}<small>${
          s.on ? (s.day ? shortDate(s.day) : "Done") : "Not yet"
        }</small></span></li>`,
    )
    .join("")}</ol>`;
}

function badge(a: ShareApp): string {
  const first = [...a.company.trim()][0] ?? "?";
  return `<span class="badge" aria-hidden="true">${esc(first.toUpperCase())}</span>`;
}

function who(a: ShareApp): string {
  const resume = a.resume
    ? `<p><a href="/resume/${a.resume}.pdf" aria-label="See resume for ${esc(a.company)}">See resume</a></p>`
    : "";
  return `${badge(a)}<div class="who"><h3>${esc(a.company)}</h3><p>${esc(a.role)}</p><p>${
    REGIONS[a.region]
  }</p>${resume}</div>`;
}

function featureCard(a: ShareApp): string {
  const offer = isOffer(a);
  return `<li class="card ${offer ? "offer" : "interview"}"><div class="top">${who(a)}<span class="tag">${
    offer ? "Offer!" : "Interviewing"
  }</span></div>${tracker(a)}</li>`;
}

function row(a: ShareApp, note: string, cls = ""): string {
  return `<li class="row ${cls}">${who(a)}<em>${note}</em></li>`;
}

function chart(apps: ShareApp[], today: string): string {
  const weeks = weeklySent(apps, today);
  const max = Math.max(...weeks.map((w) => w.sent));
  const total = weeks.reduce((n, w) => n + w.sent, 0);
  if (total === 0) return "";
  const bars = weeks
    .map((w, i) => {
      const label = i === weeks.length - 1 ? "This week" : shortDate(w.week);
      // Every third label, counted back from this week, so they fit a phone.
      const shown = (weeks.length - 1 - i) % 3 === 0;
      return `<li tabindex="0" aria-label="Week of ${shortDate(w.week)}: ${w.sent} sent"><b>${
        w.sent || ""
      }</b><i style="--i:${i};height:${((w.sent / max) * 100).toFixed(1)}%"></i><span>${
        shown ? label : ""
      }</span></li>`;
    })
    .join("");
  return `<section><h2>Applications sent each week</h2><ul class="bars">${bars}</ul></section>`;
}

const latest = (a: ShareApp) => a.offer ?? a.interviewing ?? a.applied ?? a.saved;
const newestFirst = (a: ShareApp, b: ShareApp) => latest(b).localeCompare(latest(a));

function moving(apps: ShareApp[]): string {
  const list = [
    ...apps.filter(isOffer).sort(newestFirst),
    ...apps.filter(isInterviewing).sort(newestFirst),
  ];
  if (list.length === 0) return "";
  return `<section><h2>Moving forward</h2><ul class="cards">${list.map(featureCard).join("")}</ul></section>`;
}

function waiting(apps: ShareApp[], today: string): string {
  const list = apps.filter((a) => a.stage === "applied").sort(newestFirst);
  if (list.length === 0) return "";
  const rows = (part: ShareApp[]) =>
    `<ul class="rows">${part
      .map((a) => row(a, a.applied ? `Sent ${ago(a.applied, today)}` : "Sent"))
      .join("")}</ul>`;
  const rest = list.slice(ROWS_BEFORE_FOLD);
  return `<section><h2>Waiting to hear back</h2>${rows(list.slice(0, ROWS_BEFORE_FOLD))}${
    rest.length > 0
      ? `<details><summary>Show ${rest.length} more</summary>${rows(rest)}</details>`
      : ""
  }</section>`;
}

function preparing(apps: ShareApp[]): string {
  const list = apps.filter((a) => a.stage === "draft").sort(newestFirst);
  if (list.length === 0) return "";
  return `<section><h2>Getting ready to apply</h2><ul class="rows">${list
    .map((a) => row(a, `Saved ${shortDate(a.saved)}`))
    .join("")}</ul></section>`;
}

function finished(apps: ShareApp[]): string {
  const list = apps
    .filter((a) => a.stage === "rejected" || a.stage === "withdrawn")
    .sort((a, b) => (b.closed ?? b.saved).localeCompare(a.closed ?? a.saved));
  if (list.length === 0) return "";
  const note = (a: ShareApp) => {
    const end = a.stage === "withdrawn" ? "Withdrawn" : "Not this time";
    return reachedInterview(a) ? `${end}, after an interview` : end;
  };
  return `<section><details><summary>${plural(list.length, "finished application")}</summary><ul class="rows quiet">${list
    .map((a) => row(a, note(a)))
    .join("")}</ul></details></section>`;
}

/** Shown until the first application goes out, so the trail explains itself. */
const HOW_IT_WORKS = `<section><h2>How the climb works</h2><ol class="guide">
<li><b>Apply</b><p>An application goes out and joins the trail at base camp.</p></li>
<li><b>Interview</b><p>The company wants to talk, so it moves up the mountain.</p></li>
<li><b>Offer</b><p>The company offers the job. That's the summit.</p></li>
</ol></section>`;

function hero(apps: ShareApp[], sent: ShareApp[], today: string, updated: string): string {
  const counts = countStages(apps);
  const interviews = sent.filter(reachedInterview).length;
  const lead =
    sent.length === 0
      ? "No applications have been sent yet. The trail is ready."
      : `${plural(sent.length, "application")} sent so far${
          interviews === 0
            ? ". No interviews yet."
            : `, with ${interviews} leading to an interview.`
        }`;
  const sign = (cls: string, n: number, label: string, empty: string) =>
    `<li class="${cls}">${sent.length === 0 ? `<span>${empty}</span>` : `<b>${n}</b><span>${label}</span>`}</li>`;
  return `<header class="hero"><div class="intro"><h1>The job hunt</h1><p>${lead}</p><p class="updated">Updated ${ago(updated, today)}</p></div>
<div class="scene">${trailScene(counts)}<ul class="signs">${sign("base", counts.waiting, "waiting to hear", "Apply")}${sign(
    "camp",
    counts.interviewing,
    "interviewing",
    "Interview",
  )}${sign("summit", counts.offers, counts.offers === 1 ? "offer" : "offers", "Offer")}</ul></div></header>`;
}

const CSS = `
:root{color-scheme:light;
--page:#f3f6f3;--card:#fff;--ink:#17302f;--soft:#56696a;--line:#dbe4df;
--sky1:#a9d3e4;--sky2:#fbe6c6;--sun:#fff6dc;--ridge3:#a9c6cc;--ridge2:#7fa9ae;--peak:#4c7f85;--shade:#3d6c73;--snow:#fff;--hill2:#7fae7c;--hill1:#38694f;--pine:#234f3e;
--trail:#fff;--gold:#f2a01e;--goldwash:#fff1d6;--goldink:#6f4300;--green:#1c8a4d;--greenwash:#dcf3e4;--greenink:#0c5a30;--tent:#d9552f;--hikeredge:#fff;--cloud:#ffffffb8}
@media (prefers-color-scheme:dark){:root{color-scheme:dark;
--page:#0d1719;--card:#162427;--ink:#eaf1ee;--soft:#9db1b0;--line:#26383b;
--sky1:#0f2136;--sky2:#35526b;--sun:#f4ecd2;--ridge3:#2f4c61;--ridge2:#264253;--peak:#1f3946;--shade:#182e3a;--snow:#cfdde4;--hill2:#1d4038;--hill1:#122d28;--pine:#0b1f1c;
--trail:#8fa7ad;--gold:#f7b13d;--goldwash:#3b2d12;--goldink:#ffd68c;--green:#3fc07a;--greenwash:#12382a;--greenink:#9be8bd;--tent:#e2683f;--hikeredge:#10222a;--cloud:#8fb0c52e}}
*{box-sizing:border-box}
body{margin:0;background:var(--page);color:var(--ink);font:17px/1.45 system-ui,-apple-system,"Segoe UI",sans-serif}
h1,h2,h3,.signs b,.tag,.badge,.guide b{font-family:ui-rounded,"SF Pro Rounded",system-ui,sans-serif}
main{max-width:820px;margin:0 auto;padding:24px 24px 72px}
p{margin:0}ul,ol{list-style:none;margin:0;padding:0}
h2{font-size:23px;line-height:1.2;margin:0 0 14px}
h3{font-size:18px;line-height:1.25;margin:0;overflow-wrap:anywhere}
section{margin-top:44px}
.hero{border-radius:28px;overflow:hidden;background:linear-gradient(var(--sky1),var(--sky2) 72%)}
.intro{position:relative;z-index:1;padding:32px 36px 0;max-width:33em}
h1{font-size:46px;line-height:1.05;letter-spacing:-.02em;margin:0 0 10px;font-weight:800}
.intro p{font-size:19px;text-wrap:balance}
.intro .updated{font-size:15px;margin-top:4px}
.scene{position:relative;margin-top:-56px}
.scene svg{overflow:visible;display:block;width:100%;height:auto}
.stars{fill:#fff;opacity:0}.sun{fill:var(--sun)}.halo{fill:url(#halo);opacity:.45}#halo stop{stop-color:var(--sun)}#fire stop{stop-color:var(--gold)}
.meteor{stroke:#fff;stroke-width:3;stroke-linecap:round;opacity:0}
.cloud path{fill:var(--cloud);transform:translateX(var(--x))}
.birds{fill:none;stroke:var(--ink);stroke-width:3;stroke-linecap:round;opacity:.7}.birds g{transform:translate(300px,140px)}
.smoke{fill:var(--cloud)}.smoke circle{opacity:0}
.fireglow{fill:url(#fire);opacity:.45}.log{stroke:#5b3a24;stroke-width:5;stroke-linecap:round}.flame{fill:#f0702a}.flame.inner{fill:#ffd45e}
.confetti rect{opacity:0}
.ridge3{fill:var(--ridge3)}.ridge2{fill:var(--ridge2)}.peak{fill:var(--peak)}.shade{fill:var(--shade)}.snow{fill:var(--snow)}
.hill2{fill:var(--hill2)}.hill1{fill:var(--hill1)}.pines{fill:var(--pine)}
.trail{fill:none;stroke:var(--trail);stroke-width:5;stroke-linecap:round;stroke-dasharray:1 13}
.done{fill:none;stroke:var(--gold);stroke-width:7;stroke-linecap:round}
.tent{fill:var(--tent)}.tentdoor{fill:#5d1f10}
.pole{stroke:var(--ink);stroke-width:5;stroke-linecap:round}.flag{fill:var(--tent)}.flag.won{fill:var(--green)}
.hiker{stroke:var(--hikeredge);stroke-width:3;fill:#2c6fb7}
.hiker.interview{fill:var(--gold)}.hiker.offer{fill:var(--green)}
.signs li{position:absolute;display:flex;align-items:baseline;gap:7px;background:var(--card);border-radius:14px;padding:7px 14px;font-size:16px;font-weight:600;white-space:nowrap}
.signs b{font-size:28px;line-height:1;font-weight:800}
.signs .base{left:3%;top:67%}
.signs .camp{right:51%;top:51%}
.signs .summit{right:29%;top:11%}
.cards{display:grid;gap:14px}
.card{background:var(--card);border-radius:20px;padding:20px 22px;border:2px solid var(--gold)}
.card.offer{border-color:var(--green)}
.top{display:flex;gap:14px;align-items:flex-start}
.who{flex:1;min-width:0}
.who p{color:var(--soft);font-size:15px;overflow-wrap:anywhere}
.who a{display:inline-block;padding:4px 0;color:var(--ink);font-weight:600;text-underline-offset:3px}
.badge{flex:none;width:46px;height:46px;border-radius:14px;display:grid;place-items:center;font-size:21px;font-weight:800;background:var(--line);color:var(--ink)}
.card{--ping:var(--gold)}.card.offer{--ping:var(--green)}
.interview .badge,.interview .tag{background:var(--goldwash);color:var(--goldink)}
.offer .badge,.offer .tag{background:var(--greenwash);color:var(--greenink)}
.tag{flex:none;border-radius:99px;padding:5px 13px;font-size:15px;font-weight:700}
.steps{display:grid;grid-template-columns:1fr 1fr auto;margin-top:20px}
.steps li{position:relative;padding-top:28px;font-size:15px;font-weight:600;color:var(--soft)}
.steps li.on{color:var(--ink)}
.steps small{display:block;font-size:14px;font-weight:400;color:var(--soft)}
.dot{position:absolute;top:0;left:0;width:20px;height:20px;border-radius:50%;border:3px solid var(--line);background:var(--card);z-index:1}
.steps li:not(:last-child)::before{content:"";position:absolute;top:8px;left:0;width:100%;height:4px;background:var(--line)}
.interview .steps li.past::before,.interview .on .dot{background:var(--gold);border-color:var(--gold)}
.offer .steps li.past::before,.offer .on .dot{background:var(--green);border-color:var(--green)}
.rows{background:var(--card);border-radius:20px;padding:4px 20px}
.row{display:flex;gap:14px;align-items:center;padding:14px 0}
.row+.row{border-top:1px solid var(--line)}
.row em{font-style:normal;color:var(--soft);font-size:15px;text-align:right;max-width:38%}
.quiet .badge{opacity:.6}
.bars{display:grid;grid-template-columns:repeat(${WEEKS_SHOWN},minmax(0,1fr));background:var(--card);border-radius:20px;padding:18px 20px 14px}
.bars li{display:grid;grid-template-columns:minmax(0,1fr);grid-template-rows:26px 130px 24px;justify-items:center;border-radius:6px;background:linear-gradient(var(--line),var(--line)) 0 156px/100% 2px no-repeat}
.bars b{font-size:16px;font-weight:700}
.bars i{grid-row:2;align-self:end;width:min(24px,70%);background:var(--green);border-radius:4px 4px 0 0}
.bars span{grid-row:3;font-size:13px;color:var(--soft);white-space:nowrap;padding-top:6px}
.bars li:last-child span{justify-self:end}
.bars li:first-child span{justify-self:start}
.guide{display:grid;grid-template-columns:repeat(3,1fr);gap:24px}
.guide b{font-size:19px}
.guide p{color:var(--soft)}
summary{cursor:pointer;padding:14px 4px;font-weight:600}
:focus-visible{outline:3px solid var(--gold);outline-offset:2px}
.note{padding-top:20vh}
@media (prefers-color-scheme:dark){.stars{opacity:.8}.birds{opacity:0}}
${MOTION_CSS}@media (max-width:600px){
main{padding:0 16px 56px}
.hero{border-radius:0 0 28px 28px;margin:0 -16px}
.intro{padding:28px 20px 0}h1{font-size:36px}.intro p{font-size:17px}
.scene{margin-top:-4px}
.signs li{padding:5px 10px;font-size:13px;border-radius:11px;gap:5px}.signs b{font-size:20px}
.hiker{r:12px}
.card{padding:16px}.top{flex-wrap:wrap}.tag{order:-1;margin-left:0}.card .badge{order:-2}.card .who{flex-basis:100%}
.card .tag{align-self:center}
.rows{padding:2px 16px}.row{align-items:flex-start;flex-wrap:wrap;row-gap:0}.row .who{flex-basis:calc(100% - 60px)}.row em{max-width:none;padding-left:60px;text-align:left}
.guide{grid-template-columns:1fr;gap:16px}}
`;

function document(body: string): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>The job hunt</title><link rel="icon" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E%3Cpath fill='%234c7f85' d='M0 30L17 3l15 27z'/%3E%3Cpath fill='%23f2a01e' d='M17 3l6 11-6-3-5 1z'/%3E%3C/svg%3E"><style>${CSS}</style></head><body><main>${body}</main></body></html>`;
}

export function renderProgress(snapshot: ShareSnapshot, today: string, updated: string): string {
  const { apps } = snapshot;
  const sent = apps.filter((a) => a.applied !== null);
  return document(`${hero(apps, sent, today, updated)}
${sent.length === 0 ? HOW_IT_WORKS : ""}${moving(apps)}${waiting(apps, today)}${chart(apps, today)}${preparing(apps)}${finished(apps)}`);
}

export function renderMessage(title: string, text: string): string {
  return document(`<div class="note"><h1>${esc(title)}</h1><p>${esc(text)}</p></div>`);
}
