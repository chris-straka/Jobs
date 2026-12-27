import { expect, it } from "bun:test";
import { layoutFromMarks } from "./layout.js";

it("counts printed lines, also for a bullet split over two pages", () => {
  const mark = (part: string, edge: "start" | "end", page: number, y: number) => ({
    part,
    edge,
    page,
    y,
  });
  const layout = layoutFromMarks([
    mark("summary", "start", 1, 100),
    mark("summary", "end", 1, 127),
    mark("a:1", "start", 1, 680),
    mark("a:1", "end", 2, 87),
    { part: "page", page: 2, y: 87, top: 70, bottom: 700, line: 10 },
  ]);
  expect(layout).toEqual({ pages: 2, spareLines: -2, lines: { summary: 3, "a:1": 4 } });
});
