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

/** @throws when typst is missing or the resume doesn't compile */
export function measureResume(root: string, typ: string): Layout {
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
  return layoutFromMarks(JSON.parse(r.stdout) as Mark[]);
}
