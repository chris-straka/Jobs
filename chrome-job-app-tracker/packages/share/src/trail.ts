import type { ShareApp } from "@jat/shared";
import { HIKE_STEPS } from "./motion.js";

type Point = readonly [number, number];
type Curve = readonly [Point, Point, Point, Point];

export const VIEW = { width: 800, height: 600 };

// The trail: base camp to the interview camp, then up to the summit.
const CLIMB: Curve = [
  [110, 505],
  [280, 600],
  [600, 520],
  [440, 405],
];
const ASCENT: Curve = [
  [440, 405],
  [380, 350],
  [660, 345],
  [590, 250],
];
const SUMMIT: Curve = [
  [590, 250],
  [555, 200],
  [600, 175],
  [590, 124],
];

/** More markers than this stop being countable; the labels carry the number. */
const MAX_MARKERS = 24;

function pointOn([a, b, c, d]: Curve, t: number): Point {
  const u = 1 - t;
  const at = (i: 0 | 1) =>
    u ** 3 * a[i] + 3 * u * u * t * b[i] + 3 * u * t * t * c[i] + t ** 3 * d[i];
  return [Math.round(at(0) * 10) / 10, Math.round(at(1) * 10) / 10];
}

function curvePath(...curves: Curve[]): string {
  const [start] = curves[0];
  return `M${start.join(" ")}${curves
    .map(([, b, c, d]) => `C${b.join(" ")} ${c.join(" ")} ${d.join(" ")}`)
    .join("")}`;
}

/**
 * How a marker gets to its place: offsets from there back along the trail to
 * base camp, for the hike animation. Leaders set off first.
 */
function hikeStyle([x, y]: Point, curves: Curve[], t: number, behind: number): string {
  const length = curves.length - 1 + t;
  const steps = Array.from({ length: HIKE_STEPS }, (_, i) => {
    const at = (length * i) / HIKE_STEPS;
    const leg = Math.floor(at);
    const [px, py] = pointOn(curves[leg], at - leg);
    return `--p${i}:${Math.round(px - x)}px,${Math.round(py - y)}px`;
  });
  return `${steps.join(";")};--time:${(0.9 + length).toFixed(2)}s;--wait:${(behind * 0.09).toFixed(2)}s`;
}

/** Evenly spaced along the last curve; one marker sits at the far end. */
function markers(count: number, curves: Curve[], from: number, to: number, cls: string): string {
  const curve = curves[curves.length - 1];
  const n = Math.min(count, MAX_MARKERS);
  return Array.from({ length: n }, (_, i) => {
    const t = n === 1 ? to : from + ((to - from) * i) / (n - 1);
    const spot = pointOn(curve, t);
    return `<circle class="hiker ${cls}" cx="${spot[0]}" cy="${spot[1]}" r="9" style="${hikeStyle(spot, curves, t, n - 1 - i)}"/>`;
  }).join("");
}

function pine(x: number, y: number, h: number): string {
  const w = h * 0.34;
  return `<path d="M${x} ${y - h}l${w} ${h * 0.5}h${-w * 0.45}l${w * 0.75} ${h * 0.5}h${-w * 2.6}l${w * 0.75} ${-h * 0.5}h${-w * 0.45}z"/>`;
}

const STARS: Point[] = [
  [70, 60],
  [150, 130],
  [235, 45],
  [330, 105],
  [400, 40],
  [470, 130],
  [700, 60],
  [755, 150],
  [40, 190],
];

/** `x` is where it rests; the drift starts from there and wraps around. */
function cloud(x: number, y: number, scale: number, seconds: number): string {
  const end = VIEW.width / scale + 90;
  const at = x / scale;
  const wait = (-seconds * (at + 90)) / (end + 90);
  return `<g class="cloud" transform="translate(0 ${y}) scale(${scale})"><path style="--x:${Math.round(at)}px;--end:${Math.round(end)}px;--time:${seconds}s;--wait:${wait.toFixed(1)}s" d="M-58 0a20 20 0 0 1 4-39 32 32 0 0 1 58-14 24 24 0 0 1 38 16 19 19 0 0 1 16 37z"/></g>`;
}

const BIRD = "q-7-9-14-6M0 0q7-9 14-6";
const BIRDS = `<g class="birds"><g><path d="M0 0${BIRD}"/><path d="M34 14${BIRD.replace("0 0", "34 14")}"/><path d="M-26 20${BIRD.replace("0 0", "-26 20")}"/></g></g>`;

const CAMPFIRE = `<g class="smoke"><circle cx="60" cy="488" r="5"/><circle cx="60" cy="488" r="5"/><circle cx="60" cy="488" r="5"/></g>
<circle class="fireglow" cx="60" cy="502" r="44"/><path class="log" d="M48 513l24-5M48 508l24 5"/>
<path class="flame" d="M60 482c3 8 11 12 9 21-1 6-5 8-9 8s-8-2-9-8c-1-6 3-8 4-13 2 2 3 3 3 5 2-4 3-8 2-13z"/><path class="flame inner" d="M60 496c2 4 5 6 4 10-1 3-2 4-4 4s-4-1-4-4c0-4 3-6 4-10z"/>`;

const CONFETTI_COLORS = ["#f2a01e", "#1c8a4d", "#d9552f", "#2c6fb7", "#fff"];

/** An offer gets a celebration above the flag. Invisible when at rest. */
function confetti(): string {
  return `<g class="confetti">${Array.from({ length: 30 }, (_, i) => {
    const angle = Math.PI * (0.06 + (0.88 * i) / 29);
    const reach = 70 + ((i * 47) % 80);
    const dx = Math.round(Math.cos(angle) * reach * 1.5);
    const dy = Math.round(-Math.sin(angle) * reach * 0.62);
    return `<rect x="586" y="70" width="8" height="12" rx="2" fill="${CONFETTI_COLORS[i % CONFETTI_COLORS.length]}" style="--dx:${dx}px;--dy:${dy}px;--wait:${(2.6 + (i % 5) * 0.06).toFixed(2)}s"/>`;
  }).join("")}</g>`;
}

export interface TrailCounts {
  waiting: number;
  interviewing: number;
  offers: number;
}

export function countStages(apps: ShareApp[]): TrailCounts {
  const at = (stage: ShareApp["stage"]) => apps.filter((a) => a.stage === stage).length;
  return { waiting: at("applied"), interviewing: at("interviewing"), offers: at("offer") };
}

/** Decorative: the labels beside it say the same thing in text. */
export function trailScene({ waiting, interviewing, offers }: TrailCounts): string {
  const done = offers ? curvePath(CLIMB, ASCENT, SUMMIT) : interviewing ? curvePath(CLIMB) : null;
  return `<svg viewBox="0 0 ${VIEW.width} ${VIEW.height}" aria-hidden="true">
<defs>${["halo", "fire"].map((id) => `<radialGradient id="${id}"><stop offset=".35"/><stop offset="1" stop-opacity="0"/></radialGradient>`).join("")}</defs>
<g class="stars">${STARS.map(([x, y]) => `<circle cx="${x}" cy="${y}" r="2.5"/>`).join("")}</g>
<path class="meteor" d="M420 30l46-22"/>
<g class="sun"><circle class="halo" cx="170" cy="200" r="92"/><circle cx="170" cy="200" r="46"/></g>
${cloud(330, 120, 0.8, 150)}${cloud(735, 185, 1.05, 115)}
<path class="ridge3" d="M0 350L80 285 150 325 262 225 345 305 430 235 520 300 690 210 800 300V600H0Z"/>
${cloud(90, 318, 0.7, 170)}${BIRDS}
<path class="ridge2" d="M0 420L110 345 190 390 290 320 380 390 800 380V600H0Z"/>
<path class="peak" d="M170 600L330 425 398 398 470 290 520 240 590 118 650 215 692 250 800 392V600Z"/>
<path class="shade" d="M590 118L650 215 692 250 800 392V600H610L650 430 600 330 625 235Z"/>
<path class="snow" d="M590 118L650 215 628 206 612 236 590 208 566 236 550 212 533 217Z"/>
<path class="hill2" d="M0 455C130 400 270 455 410 490S690 480 800 430V600H0Z"/>
<path class="trail" d="${curvePath(CLIMB, ASCENT, SUMMIT)}"/>
${done ? `<path class="done" pathLength="1" d="${done}"/>` : ""}
<path class="hill1" d="M0 560C200 525 430 600 800 548V600H0Z"/>
<g class="pines">${pine(690, 520, 74)}${pine(735, 535, 96)}${pine(775, 522, 70)}${pine(640, 548, 58)}${pine(36, 575, 62)}${pine(372, 592, 40)}</g>
${CAMPFIRE}
<path class="tent" d="M110 474l30 34h-60z"/><path class="tentdoor" d="M110 486l10 22h-20z"/>
<path class="tent" d="M424 368l24 28h-48z"/><path class="tentdoor" d="M424 378l8 18h-16z"/>
<path class="pole" d="M590 124V62"/><path class="flag${offers ? " won" : ""}" d="M591 62l44 15-44 15z"/>
${markers(waiting, [CLIMB], 0.14, 0.82, "waiting")}${markers(interviewing, [CLIMB, ASCENT], 0.08, 0.62, "interview")}${markers(offers, [CLIMB, ASCENT, SUMMIT], 0.2, 0.86, "offer")}
${offers ? confetti() : ""}
</svg>`;
}
