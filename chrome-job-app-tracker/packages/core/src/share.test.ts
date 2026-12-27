import { afterAll, describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { ShareSnapshot, type AppStatus } from "@jat/shared";
import { addApplication } from "./add.js";
import { buildShare } from "./share.js";
import { setApplicationStatus } from "./status.js";

const roots: string[] = [];
afterAll(() => roots.forEach((r) => rmSync(r, { recursive: true, force: true })));

function mkRoot(): string {
  const root = mkdtempSync(path.join(tmpdir(), "jat-share-"));
  roots.push(root);
  mkdirSync(path.join(root, "applications"));
  return root;
}

function track(root: string, ...steps: AppStatus[]): string {
  const { folder } = addApplication(
    root,
    {
      url: "https://example.com/secret-posting",
      company: "Acme",
      role: "Engineer",
      track: "swe",
      region: "uk",
      description: "A very long posting. ".repeat(10),
    },
    "2026-09-09",
  );
  for (const s of steps) setApplicationStatus(root, folder, s);
  return folder;
}

describe("buildShare", () => {
  it("sends only the shared fields", () => {
    const root = mkRoot();
    track(root, "applied");
    const snap = buildShare(root).snapshot;
    expect(ShareSnapshot.parse(snap).apps).toHaveLength(1);
    expect(JSON.stringify(snap)).not.toMatch(/secret-posting|applications\/|very long/);
  });
});
