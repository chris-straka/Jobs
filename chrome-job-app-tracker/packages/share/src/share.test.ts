import { beforeEach, describe, expect, it } from "bun:test";
import { createHash } from "node:crypto";
import type { ShareApp } from "@jat/shared";
import { renderProgress } from "./page.js";
import worker, { type Env } from "./worker.js";

const PUSH = "p".repeat(64);

function app(over: Partial<ShareApp> = {}): ShareApp {
  return {
    company: "Acme",
    role: "Engineer",
    region: "ca",
    stage: "applied",
    saved: "2026-12-01",
    applied: "2026-12-02",
    interviewing: null,
    offer: null,
    closed: null,
    resume: null,
    ...over,
  };
}

let env: Env;
beforeEach(() => {
  const store = new Map<string, string | ArrayBuffer>();
  const get = async (k: string, type?: "arrayBuffer") => {
    const v = store.get(k) ?? null;
    if (type && typeof v === "string") throw new Error(`${k} is not binary`);
    return v;
  };
  env = {
    PUSH_TOKEN: PUSH,
    SNAPSHOTS: {
      get: get as Env["SNAPSHOTS"]["get"],
      put: async (k, v) => void store.set(k, v),
      delete: async (k) => void store.delete(k),
      // One key a page, so paging is exercised.
      list: async ({ prefix, cursor }) => {
        const names = [...store.keys()].filter((k) => k.startsWith(prefix)).sort();
        const rest = names.filter((k) => !cursor || k > cursor);
        const complete = rest.length <= 1;
        const keys = rest.slice(0, 1).map((name) => ({ name }));
        return { keys, list_complete: complete, cursor: complete ? undefined : rest[0] };
      },
    },
  };
});

const call = (path: string, init?: RequestInit, e = env) =>
  worker.fetch(new Request(`https://j.example${path}`, init), e);
const put = (body: unknown, token = PUSH) =>
  call("/api/snapshot", {
    method: "PUT",
    headers: { authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
  });
const snapshot = (...apps: ShareApp[]) => ({ updated: "2026-12-25T12:00:00.000Z", apps });

describe("public page", () => {
  it("opens for anyone, unlisted, without naming whose hunt it is", async () => {
    await put(snapshot(app(), app({ stage: "withdrawn" }), app({ stage: "draft", applied: null })));
    for (const apps of [null, snapshot()]) {
      if (apps) await put(apps);
      const res = await call("/");
      expect(res.status).toBe(200);
      expect(res.headers.get("x-robots-tag")).toContain("noindex");
      expect(await res.text()).not.toMatch(/chris|straka|@outlook|587/i);
    }
  });

  it("refuses updates when the secret is missing", async () => {
    const bare = { SNAPSHOTS: env.SNAPSHOTS };
    const res = await call("/api/snapshot", { method: "PUT", body: "{}" }, bare);
    expect(res.status).toBe(401);
  });
});

describe("snapshot", () => {
  it("needs the push token", async () => {
    expect((await put(snapshot(), "nope")).status).toBe(401);
  });

  it("refuses fields that should stay private", async () => {
    expect((await put(snapshot({ ...app(), url: "https://x.example" } as ShareApp))).status).toBe(
      400,
    );
  });
});

describe("resumes", () => {
  const pdf = (text: string) => new TextEncoder().encode(`%PDF-${text}`);
  const idOf = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");
  const upload = (id: string, body: Uint8Array<ArrayBuffer>, token = PUSH) =>
    call(`/api/resume/${id}`, {
      method: "PUT",
      headers: { authorization: `Bearer ${token}` },
      body,
    });
  const one = pdf("one");
  const two = pdf("two");

  it("asks for new resumes, serves them, and drops the ones no longer linked", async () => {
    const missing = async (...a: ShareApp[]) =>
      ((await (await put(snapshot(...a))).json()) as { missing: string[] }).missing;
    const apps = [app({ resume: idOf(one) }), app({ resume: idOf(two) })];
    expect(await missing(...apps)).toEqual([idOf(one), idOf(two)]);
    expect((await upload(idOf(one), one)).status).toBe(200);
    expect((await upload(idOf(two), two)).status).toBe(200);
    expect(await missing(...apps)).toEqual([]);

    const res = await call(`/resume/${idOf(one)}.pdf`);
    expect(res.headers.get("content-type")).toBe("application/pdf");
    expect(res.headers.get("x-robots-tag")).toContain("noindex");
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(one);

    await put(snapshot(apps[1]));
    expect((await call(`/resume/${idOf(one)}.pdf`)).status).toBe(303);
    expect((await call(`/resume/${idOf(two)}.pdf`)).status).toBe(200);
  });

  it("refuses uploads without the token, under a wrong id, or that are not PDFs", async () => {
    const text = new TextEncoder().encode("hello");
    expect((await upload(idOf(one), one, "nope")).status).toBe(401);
    expect((await upload(idOf(two), one)).status).toBe(400);
    expect((await upload(idOf(text), text)).status).toBe(400);
    expect((await upload("../latest", one)).status).toBe(404);
  });
});

describe("page", () => {
  const render = (...apps: ShareApp[]) =>
    renderProgress(snapshot(...apps), "2026-12-25", "2026-12-25");

  it("escapes tracker text", () => {
    const out = render(app({ company: "<img src=x onerror=alert(1)>" }));
    expect(out).not.toContain("<img");
    expect(out).toContain("&lt;img");
  });
});
