import { expect, test, type Page } from "@playwright/test";
import path from "node:path";
import { pkgDir, startStatic } from "./helpers.js";

type Respond = (response: unknown) => void;
type MessageListener = (msg: { type?: string }, sender: unknown, respond: Respond) => void;
interface FakeWindow {
  __jatListener?: MessageListener;
}

interface PostingResponse {
  ok?: boolean;
  posting?: { title?: string; url?: string; description?: string };
}

test("content script extracts the posting from the real bundle", async ({ page }) => {
  await page.addInitScript(() => {
    const listeners: MessageListener[] = [];
    const store: Record<string, unknown> = {};
    const messages: string[] = [];
    // Stands in for background.ts: FP reports land in falsePositives.
    const fakeBackground = (msg: { type?: string; host?: string; entry?: string }): unknown => {
      messages.push(msg?.type ?? "");
      const entry = msg.entry ?? msg.host;
      if (msg?.type === "JAT_FP_REPORT" && entry) {
        const hosts = Array.isArray(store["falsePositives"]) ? store["falsePositives"] : [];
        if (!(hosts as string[]).includes(entry)) {
          store["falsePositives"] = [...(hosts as string[]), entry];
        }
      }
      if (msg?.type === "JAT_FP_UNREPORT" && entry) {
        const hosts = Array.isArray(store["falsePositives"]) ? store["falsePositives"] : [];
        store["falsePositives"] = (hosts as string[]).filter((h) => h !== entry);
      }
      return { ok: true };
    };
    const fakeChrome = {
      runtime: {
        // A live extension context always has an id; its absence means a
        // stale instance after a reload, which must bail (see below).
        id: "jat-e2e",
        onMessage: {
          addListener: (fn: MessageListener): void => {
            listeners.push(fn);
          },
        },
        sendMessage: (msg: { type?: string; host?: string; entry?: string }): Promise<unknown> =>
          Promise.resolve(fakeBackground(msg)),
      },
      storage: {
        local: {
          get: (keys: string[]): Promise<Record<string, unknown>> =>
            Promise.resolve(Object.fromEntries(keys.map((k) => [k, store[k]]))),
          set: (obj: Record<string, unknown>): Promise<void> => {
            Object.assign(store, obj);
            return Promise.resolve();
          },
        },
      },
    };
    const w = window as unknown as { chrome?: unknown } & FakeWindow & {
        __jatListeners?: MessageListener[];
        __jatStore?: Record<string, unknown>;
        __jatMessages?: string[];
      };
    w.chrome = fakeChrome;
    w.__jatListeners = listeners;
    w.__jatStore = store;
    w.__jatMessages = messages;
  });

  const site = await startStatic(pkgDir);
  try {
    await page.goto(`${site.url}/e2e/fixture-job.html`);
    await page.addScriptTag({ path: path.join(pkgDir, "dist", "content.js") });

    const result = (await page.evaluate(
      () =>
        new Promise<unknown>((resolve) => {
          const w = window as unknown as FakeWindow & { __jatListeners?: MessageListener[] };
          const listener = w.__jatListeners?.[0] ?? w.__jatListener;
          if (!listener) throw new Error("content script registered no listener");
          listener({ type: "JAT_GET_POSTING" }, {}, resolve);
        }),
    )) as PostingResponse;

    expect(result.ok).toBe(true);
    expect(result.posting?.title).toContain("Senior Backend Engineer");
    // Article-only word: proves it picked the posting, not nav/footer.
    expect(result.posting?.description).toContain("exactly-once");
    expect(result.posting?.description?.length).toBeGreaterThan(500);
    // Paragraphs stay apart, and source line wraps inside one don't show.
    expect(result.posting?.description).toContain(
      "Senior Backend Engineer (Kafka)\n\nAcme Corp is hiring",
    );
    expect(result.posting?.description).toContain("and distributed systems backed by");
    // Nav, footer, button, and div-soup chrome are scrubbed from the description.
    expect(result.posting?.description).not.toContain("boilerplate");
    expect(result.posting?.description).not.toContain("Apply now");
    expect(result.posting?.description).not.toContain("soup");
    // Invisible ink never reaches the description, in any hiding —
    // including inside the winning candidate itself.
    expect(result.posting?.description).not.toContain("HIDDEN-DIV-INJECTION");
    expect(result.posting?.description).not.toContain("HIDDEN-ATTR-INJECTION");
    expect(result.posting?.description).not.toContain("OFFSCREEN-INJECTION");
    expect(result.posting?.description).not.toContain("HIDDEN-ARTICLE-INJECTION");
    // Sub-legible type is unreadable ink; the zero-size wrapper's sized
    // child is real text and survives.
    expect(result.posting?.description).not.toContain("TINY-FONT-INJECTION");
    expect(result.posting?.description).toContain("ZERO-SIZE-WRAPPER-KEPT");

    // The bar is two buttons and nothing else.
    await expect(page.locator("#jat-pill button")).toHaveCount(2);
    await expect(page.locator("#jat-pill button[data-act='open']")).toHaveText("Save");
    await expect(page.locator("#jat-pill button[data-act='no']")).toHaveText("Not a job");
    await expect(page.locator("#jat-pill")).not.toContainText("Save this job?");

    // "Not a job" asks how far to go; cancelling that changes nothing.
    await page.locator("#jat-pill button[data-act='no']").click();
    await expect(page.locator("#jat-pill button[data-act='site']")).toHaveText("All of 127.0.0.1");
    await page.locator("#jat-pill button[data-act='back']").click();
    await expect(page.locator("#jat-pill button[data-act='open']")).toHaveText("Save");
    // "This page" confirms and records only this page.
    await page.locator("#jat-pill button[data-act='no']").click();
    await page.locator("#jat-pill button[data-act='page']").click();
    await expect(page.locator("#jat-pill")).toContainText("Added to Not job postings");
    await expect(page.locator("#jat-pill button[data-act='undo']")).toBeVisible();
    const store = await page.evaluate(
      () => (window as unknown as { __jatStore?: Record<string, unknown> }).__jatStore ?? {},
    );
    expect(store["falsePositives"]).toContain("127.0.0.1/e2e/fixture-job.html");
    // "List" opens the list page without dismissing the confirm.
    await page.locator("#jat-pill a[data-act='dash']").click();
    expect(await messages(page)).toContain("JAT_OPEN_DASHBOARD");
    await expect(page.locator("#jat-pill")).toContainText("Added to Not job postings");
    // Undo puts the pill back and un-records the host.
    await page.locator("#jat-pill button[data-act='undo']").click();
    await expect(page.locator("#jat-pill button[data-act='open']")).toHaveText("Save");
    await expect(page.locator("#jat-pill button[data-act='no']")).toHaveText("Not a job");
    const afterUndo = await page.evaluate(
      () => (window as unknown as { __jatStore?: Record<string, unknown> }).__jatStore ?? {},
    );
    expect(afterUndo["falsePositives"] ?? []).not.toContain("127.0.0.1/e2e/fixture-job.html");
    // The whole site this time.
    await page.locator("#jat-pill button[data-act='no']").click();
    await page.locator("#jat-pill button[data-act='site']").click();
    await expect(page.locator("#jat-pill")).toContainText("Added to Not job postings");
    const wholeSite = await page.evaluate(
      () => (window as unknown as { __jatStore?: Record<string, unknown> }).__jatStore ?? {},
    );
    expect(wholeSite["falsePositives"]).toEqual(["127.0.0.1"]);
  } finally {
    site.close();
  }
});

async function messages(page: Page): Promise<string[]> {
  return page.evaluate(
    () => (window as unknown as { __jatMessages?: string[] }).__jatMessages ?? [],
  );
}
