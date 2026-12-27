import { beforeEach, describe, expect, it } from "bun:test";
import type { ShareApp } from "@jat/shared";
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
