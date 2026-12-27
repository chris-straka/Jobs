import { describe, expect, it } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const entry = path.join(path.dirname(fileURLToPath(import.meta.url)), "index.ts");
const trackerRoot = path.resolve(path.dirname(entry), "..", "..", "..");

function run(...args: string[]): { status: number | null; out: string } {
  const r = spawnSync("bun", [entry, ...args], { encoding: "utf8" });
  return { status: r.status, out: `${r.stdout ?? ""}\n${r.stderr ?? ""}` };
}

function runWithEnv(env: Record<string, string>, ...args: string[]) {
  const r = spawnSync("bun", [entry, ...args], {
    encoding: "utf8",
    env: { ...process.env, ...env },
  });
  return { status: r.status, out: `${r.stdout ?? ""}\n${r.stderr ?? ""}` };
}

describe("ja", () => {
  it("filters list by status and stays plain when piped", async () => {
    const { mkdtemp, rm, writeFile } = await import("node:fs/promises");
    const { tmpdir } = await import("node:os");
    const dir = await mkdtemp(path.join(tmpdir(), "jat-list-"));
    try {
      await writeFile(
        path.join(dir, "applications.csv"),
        "date,company,role,track,region,status,url,folder\n" +
          '"2026-09-01","Acme","Engineer","swe","uk","applied","https://x","2026-09-01_acme_engineer"\n' +
          '"2026-09-02","Beta","Analyst","csa","us","rejected","https://y","2026-09-02_beta_analyst"\n',
      );
      const help = run("list", "--help");
      expect(help.status).toBe(0);
      expect(help.out).toContain("--status");
      const bad = run("--root", dir, "list", "--status", "hired");
      expect(bad.status).not.toBe(0);
      const r = run("--root", dir, "list", "--status", "applied");
      expect(r.status).toBe(0);
      expect(r.out).toContain("Acme");
      expect(r.out).not.toContain("Beta");
      expect(r.out).toContain("UK");
      expect(r.out).not.toContain("\x1b[");
      expect(r.out.startsWith("\n")).toBe(true);
      expect(r.out.endsWith("\n\n")).toBe(true);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("exports a load-ready extension folder", async () => {
    const { mkdtemp, rm, readFile } = await import("node:fs/promises");
    const { tmpdir } = await import("node:os");
    const dir = await mkdtemp(path.join(tmpdir(), "jat-ext-"));
    try {
      const help = run("extension", "--help");
      expect(help.status).toBe(0);
      expect(help.out).toContain("Load unpacked");
      const r = run("--root", trackerRoot, "extension", "--out", dir);
      expect(r.status).toBe(0);
      expect(r.out).toContain(dir);
      for (const f of [
        "manifest.json",
        "popup.html",
        "dashboard.html",
        "dist/popup.js",
        "dist/dashboard.js",
        "dist/background.js",
        "dist/content.js",
        "icons/icon16.png",
      ]) {
        expect(existsSync(path.join(dir, f))).toBe(true);
      }
      const stamped = await readFile(path.join(dir, "repo-root.txt"), "utf8");
      expect(stamped.trim()).toBe(path.dirname(trackerRoot));
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("install-host confirms a fresh install and writes the manifest", async () => {
    const { mkdtemp, rm, readFile } = await import("node:fs/promises");
    const { tmpdir } = await import("node:os");
    const home = await mkdtemp(path.join(tmpdir(), "jat-install-"));
    try {
      const jobsRoot = path.resolve(trackerRoot, "..");
      const id = "testinstallhostid0000000000000001";
      const r = runWithEnv(
        { HOME: home },
        "--root",
        jobsRoot,
        "install-host",
        "--id",
        id,
        "--browser",
        "chrome",
      );
      expect(r.status).toBe(0);
      expect(r.out).toContain(`Native host installed for extension ID ${id} (chrome).`);
      const manifest = JSON.parse(
        await readFile(
          path.join(
            home,
            "Library",
            "Application Support",
            "Google",
            "Chrome",
            "NativeMessagingHosts",
            "com.jobs.jat.json",
          ),
          "utf8",
        ),
      ) as { path?: unknown; allowed_origins?: unknown };
      expect(manifest.allowed_origins).toEqual([`chrome-extension://${id}/`]);
      expect(typeof manifest.path).toBe("string");
      expect(existsSync(manifest.path as string)).toBe(true);
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });

  it("predicts the id Chrome assigns an unpacked extension", async () => {
    const { mkdtemp, mkdir, rm, writeFile } = await import("node:fs/promises");
    const { tmpdir } = await import("node:os");
    const { predictId, unpackedExtensionId } = await import("./install-host-cmd.js");

    // Verified against a real Brave Secure Preferences entry.
    expect(unpackedExtensionId("/Users/c/Downloads/jat-extension")).toBe(
      "ehakjaheegcognpdefheaoiamijogjfi",
    );
    const a = unpackedExtensionId("/some/path");
    expect(a).toMatch(/^[a-p]{32}$/);
    expect(unpackedExtensionId("/some/path")).toBe(a);
    expect(unpackedExtensionId("/other/path")).not.toBe(a);

    const home = await mkdtemp(path.join(tmpdir(), "jat-predict-"));
    try {
      const cand = path.join(home, "ext");
      await mkdir(cand, { recursive: true });
      expect(predictId([path.join(home, "missing"), cand])?.path).toBe(cand);
      expect(predictId([path.join(home, "missing")])).toBeNull();

      // A manifest key pins the id, so the folder can move.
      const key = Buffer.from("some public key").toString("base64");
      const moved = path.join(home, "moved");
      await mkdir(moved);
      for (const d of [cand, moved])
        await writeFile(path.join(d, "manifest.json"), JSON.stringify({ key }));
      const pinned = predictId([cand])?.id;
      expect(pinned).toMatch(/^[a-p]{32}$/);
      expect(pinned).not.toBe(unpackedExtensionId(cand));
      expect(predictId([moved])?.id).toBe(pinned);
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });
});
