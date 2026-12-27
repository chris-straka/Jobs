import { afterAll, describe, expect, it } from "bun:test";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { ShareSnapshot, type AppStatus } from "@jat/shared";
import { addApplication } from "./add.js";
import { buildShare, pushShare } from "./share.js";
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

  it("remembers the interview after a rejection", () => {
    const root = mkRoot();
    track(root, "applied", "interviewing", "rejected");
    const [a] = buildShare(root).snapshot.apps;
    expect(a.stage).toBe("rejected");
    expect(a.interviewing).not.toBeNull();
    expect(a.closed).not.toBeNull();
  });

  it("forgets a step that was set by mistake", () => {
    const root = mkRoot();
    track(root, "applied", "interviewing", "applied");
    const [a] = buildShare(root).snapshot.apps;
    expect(a.applied).not.toBeNull();
    expect(a.interviewing).toBeNull();
  });

  it("leaves out applications withdrawn before they were sent", () => {
    const root = mkRoot();
    track(root, "withdrawn");
    expect(buildShare(root).snapshot.apps).toEqual([]);
  });

  it("dates applications older than the log by the day they were saved", () => {
    const root = mkRoot();
    track(root, "applied");
    rmSync(path.join(root, ".jat"), { recursive: true });
    expect(buildShare(root).snapshot.apps[0].applied).toBe("2026-09-09");
  });
});

const idOf = (pdf: string) => createHash("sha256").update(pdf).digest("hex");
const buildCopy = (root: string, folder: string, pdf: string) =>
  writeFileSync(path.join(root, folder, "shared-resume.pdf"), pdf);

describe("applied resume", () => {
  const shown = (root: string) => buildShare(root).snapshot.apps[0].resume;

  it("stays as it was sent, through later builds and a rejection", () => {
    const root = mkRoot();
    const folder = track(root);
    buildCopy(root, folder, "%PDF-sent");
    expect(shown(root)).toBeNull();
    setApplicationStatus(root, folder, "applied");
    buildCopy(root, folder, "%PDF-later");
    setApplicationStatus(root, folder, "interviewing");
    setApplicationStatus(root, folder, "rejected");
    expect(shown(root)).toBe(idOf("%PDF-sent"));
  });

  it("is replaced when the application goes back to draft and out again", () => {
    const root = mkRoot();
    const folder = track(root);
    buildCopy(root, folder, "%PDF-first");
    setApplicationStatus(root, folder, "applied");
    setApplicationStatus(root, folder, "draft");
    expect(shown(root)).toBeNull();
    buildCopy(root, folder, "%PDF-second");
    setApplicationStatus(root, folder, "applied");
    expect(shown(root)).toBe(idOf("%PDF-second"));
  });
});

describe("pushShare", () => {
  it("is off until deployed, then sends the snapshot with the push token", async () => {
    const root = mkRoot();
    const folder = track(root);
    buildCopy(root, folder, "%PDF-sent");
    setApplicationStatus(root, folder, "applied");
    expect(await pushShare(root)).toEqual({ state: "off" });

    const id = idOf("%PDF-sent");
    let got: { auth: string | null; body: unknown } | null = null;
    const uploads: { path: string; auth: string | null; body: string }[] = [];
    const server = Bun.serve({
      port: 0,
      async fetch(req) {
        const { pathname } = new URL(req.url);
        if (pathname !== "/api/snapshot") {
          const auth = req.headers.get("authorization");
          uploads.push({ path: pathname, auth, body: await req.text() });
          return Response.json({ ok: true });
        }
        got = { auth: req.headers.get("authorization"), body: await req.json() };
        return Response.json({ ok: true, missing: [id] });
      },
    });
    const config = {
      url: `http://127.0.0.1:${server.port}`,
      pushToken: "p".repeat(64),
    };
    writeFileSync(path.join(root, ".jat", "share.json"), JSON.stringify(config));
    try {
      expect(await pushShare(root)).toEqual({ state: "sent", apps: 1, url: config.url });
      expect(got!.auth).toBe(`Bearer ${config.pushToken}`);
      expect(ShareSnapshot.parse(got!.body).apps[0].company).toBe("Acme");
      const auth = `Bearer ${config.pushToken}`;
      expect(uploads).toEqual([{ path: `/api/resume/${id}`, auth, body: "%PDF-sent" }]);
    } finally {
      await server.stop(true);
    }
    await expect(pushShare(root)).rejects.toThrow();
  });
});
