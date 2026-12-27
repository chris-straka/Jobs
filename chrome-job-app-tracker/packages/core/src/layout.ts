import { spawnSync } from "node:child_process";
import path from "node:path";
import { withToolPath } from "./build.js";

/** Where the parts of a resume landed, in printed lines. */
export interface Layout {
  pages: number;
  /** Lines left at the bottom of page one; negative is how far it ran over. */
  spareLines: number;
  /** "summary", "<project>" for its title, "<project>:<bullet>". */
  lines: Record<string, number>;
}

interface Mark {
  part: string;
  edge?: "start" | "end";
  page: number;
  y: number;
  top?: number;
  bottom?: number;
  line?: number;
  height?: number;
  side?: number;
}

/** From the top of a line to its baseline, as a share of the line height. */
const BASELINE = 0.71;

/** Reads the marks `templates/lib.typ` leaves around each part. */
export function layoutFromMarks(marks: Mark[]): Layout {
  const end = marks.find((m) => m.part === "page");
  if (!end?.line || end.top === undefined || end.bottom === undefined) {
    throw new Error("the resume template left no page marks");
  }
  const { line, top, bottom } = end as Required<Mark>;
  const height = bottom - top;
  // One running position, so a part split over two pages still counts right.
  const at = (m: Mark): number => (m.page - 1) * height + (m.y - top);
  const lines: Record<string, number> = {};
  for (const m of marks.filter((x) => x.edge === "end")) {
    const start = marks.find((x) => x.part === m.part && x.edge === "start");
    if (start) lines[m.part] = Math.max(1, Math.round((at(m) - at(start)) / line - BASELINE) + 1);
  }
  return { pages: end.page, spareLines: Math.round((height - at(end)) / line), lines };
}

/** Where a part sits on the page, as shares of the page's height. */
export interface Spot {
  part: string;
  top: number;
  bottom: number;
}

/** The summary's and the bullets' places, and the side margin's share of the width. */
export function resumeSpots(root: string, typ: string): { side: number; spots: Spot[] } {
  const marks = readMarks(root, typ);
  const { height, side, line } = marks.find((m) => m.part === "page") as Required<Mark>;
  const spots = marks
    .filter((m) => m.edge === "start" && (m.part === "summary" || m.part.includes(":")))
    .flatMap((start) => {
      const end = marks.find((m) => m.part === start.part && m.edge === "end");
      if (!end || start.page !== 1 || end.page !== 1) return [];
      // A start mark has room above the letters already; an end mark sits on
      // the last baseline, with the tails of letters like "g" below it.
      const bottom = (end.y + line * 0.2) / height;
      return [{ part: start.part, top: start.y / height, bottom }];
    });
  return { side, spots };
}

export function measureResume(root: string, typ: string): Layout {
  return layoutFromMarks(readMarks(root, typ));
}

/** @throws when typst is missing or the resume doesn't compile */
function readMarks(root: string, typ: string): Mark[] {
  const r = spawnSync(
    "typst",
    [
      "eval",
      "query(<fit>).map(it => it.value)",
      "--root",
      root,
      "--in",
      path.isAbsolute(typ) ? typ : path.join(root, typ),
    ],
    { encoding: "utf8", env: withToolPath() },
  );
  if (r.status !== 0) throw new Error(`could not measure the resume: ${r.stderr ?? ""}`);
  return JSON.parse(r.stdout) as Mark[];
}
