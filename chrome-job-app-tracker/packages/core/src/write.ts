import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";

/** Replace a file in one step: a crash mid-write must not empty a saved list. */
export function writeFileSafely(file: string, text: string): void {
  mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, text);
  renameSync(tmp, file);
}
