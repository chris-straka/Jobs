import { beforeEach, describe, expect, it } from "bun:test";
import { createHash } from "node:crypto";
import type { ShareApp } from "@jat/shared";
import { renderProgress, weeklySent } from "./page.js";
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

  it("sends any other address to the page", async () => {
    const res = await call("/in/old-private-link");
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("/");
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

  it("still opens a snapshot stored before resumes existed", async () => {
    const old: Partial<ShareApp> = app();
    delete old.resume;
    await env.SNAPSHOTS.put("latest", JSON.stringify(snapshot(old as ShareApp)));
    const text = await (await call("/")).text();
    expect(text).toContain("Acme");
    expect(text).not.toContain("See resume");
  });

  it("links every application that has one, at any stage", async () => {
    const resume = idOf(one);
    for (const stage of ["applied", "interviewing", "offer", "rejected"] as const) {
      await put(snapshot(app({ stage, resume })));
      expect(await (await call("/")).text()).toContain(`href="/resume/${resume}.pdf"`);
    }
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

  it("still counts an interview after a rejection", () => {
    const out = render(
      app({ stage: "rejected", interviewing: "2026-12-10", closed: "2026-12-20" }),
      app(),
    );
    expect(out).toContain("2 applications sent so far, with 1 leading to an interview");
    expect(out).toContain("Not this time, after an interview");
  });

  it("puts interviews first and never folds them", () => {
    const waiting = Array.from({ length: 12 }, (_, i) => app({ company: `Wait${i}` }));
    const out = render(...waiting, app({ company: "Hot", stage: "interviewing" }));
    expect(out.indexOf("Hot")).toBeLessThan(out.indexOf("Wait0"));
    expect(out).toContain("Show 4 more");
  });

  it("celebrates only an offer, and moves without scripts", () => {
    const interviewing = render(app({ stage: "interviewing" }));
    expect(interviewing).not.toContain('class="confetti"');
    const offer = render(app({ stage: "offer" }));
    expect(offer).toContain('class="confetti"');
    expect(offer).toContain("prefers-reduced-motion");
    expect(offer).not.toContain("<script");
  });

  it("does not count drafts as sent", () => {
    const out = render(app({ stage: "draft", applied: null }));
    expect(out).toContain("No applications have been sent yet");
    expect(out).toContain("Getting ready to apply");
  });

  it("buckets weeks from Monday, ending this week", () => {
    const weeks = weeklySent(
      [
        app({ applied: "2026-12-20" }),
        app({ applied: "2026-12-21" }),
        app({ applied: "2026-12-25" }),
      ],
      "2026-12-25",
    );
    expect(weeks.slice(-2)).toEqual([
      { week: "2026-12-14", sent: 1 },
      { week: "2026-12-21", sent: 2 },
    ]);
  });
});
