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
    // The whole site this time. The confirm dismisses itself: the toast is
    // a receipt, not a workspace.
    await page.locator("#jat-pill button[data-act='no']").click();
    await page.locator("#jat-pill button[data-act='site']").click();
    await expect(page.locator("#jat-pill")).toContainText("Added to Not job postings");
    const wholeSite = await page.evaluate(
      () => (window as unknown as { __jatStore?: Record<string, unknown> }).__jatStore ?? {},
    );
    expect(wholeSite["falsePositives"]).toEqual(["127.0.0.1"]);
    await expect(page.locator("#jat-pill")).toBeHidden({ timeout: 15000 });
  } finally {
    site.close();
  }
});

/** Fake background that answers pill state and records every message. */
async function bootPill(
  page: Page,
  pillState: { tracked: boolean; applied: boolean },
  fpResponse: unknown = { ok: true },
): Promise<void> {
  await page.addInitScript(
    ({ state, fp }: { state: { tracked: boolean; applied: boolean }; fp: unknown }) => {
      const listeners: MessageListener[] = [];
      const messages: string[] = [];
      let lastOpen: unknown = null;
      const fakeChrome = {
        runtime: {
          id: "jat-e2e",
          onMessage: {
            addListener: (fn: MessageListener): void => {
              listeners.push(fn);
            },
          },
          sendMessage: (msg: { type?: string }): Promise<unknown> => {
            messages.push(msg?.type ?? "");
            if (msg?.type === "JAT_PILL_STATE") return Promise.resolve(state);
            if (msg?.type === "JAT_MARK_APPLIED") return Promise.resolve({ ok: true });
            if (msg?.type === "JAT_FP_REPORT") return Promise.resolve(fp);
            if (msg?.type === "JAT_OPEN") {
              lastOpen = msg;
              return Promise.resolve({ ok: true, via: "popup" });
            }
            return Promise.resolve({ ok: true });
          },
        },
        storage: {
          local: {
            get: (): Promise<Record<string, unknown>> => Promise.resolve({}),
            set: (): Promise<void> => Promise.resolve(),
          },
        },
      };
      const w = window as unknown as { chrome?: unknown } & {
        __jatMessages?: string[];
        __jatLastOpen?: unknown;
      };
      w.chrome = fakeChrome;
      w.__jatMessages = messages;
      Object.defineProperty(w, "__jatLastOpen", { get: () => lastOpen, configurable: true });
    },
    { state: pillState, fp: fpResponse },
  );
}

async function messages(page: Page): Promise<string[]> {
  return page.evaluate(
    () => (window as unknown as { __jatMessages?: string[] }).__jatMessages ?? [],
  );
}

test("tracked draft pill swaps false-positive for mark applied", async ({ page }) => {
  const site = await startStatic(pkgDir);
  try {
    await bootPill(page, { tracked: true, applied: false });
    await page.goto(`${site.url}/e2e/fixture-job.html`);
    await page.addScriptTag({ path: path.join(pkgDir, "dist", "content.js") });

    await expect(page.locator("#jat-pill button[data-act='open']")).toHaveText("Open");
    await expect(page.locator("#jat-pill button[data-act='mark']")).toHaveText("Mark applied");
    await expect(page.locator("#jat-pill button[data-act='no']")).toHaveCount(0);

    // Mark applied confirms through the background resolve.
    await page.locator("#jat-pill button[data-act='mark']").click();
    await expect(page.locator("#jat-pill")).toContainText("Marked applied ✓");
    expect(await messages(page)).toContain("JAT_MARK_APPLIED");

    // Open routes through the background but leaves the pill up.
    await page.goto(`${site.url}/e2e/fixture-job.html`);
    await page.addScriptTag({ path: path.join(pkgDir, "dist", "content.js") });
    await page.locator("#jat-pill button[data-act='open']").click();
    await expect(page.locator("#jat-pill button[data-act='mark']")).toBeVisible();
    expect(await messages(page)).toContain("JAT_OPEN");
  } finally {
    site.close();
  }
});

test("tracked applied pill says so and only opens", async ({ page }) => {
  const site = await startStatic(pkgDir);
  try {
    await bootPill(page, { tracked: true, applied: true });
    await page.goto(`${site.url}/e2e/fixture-job.html`);
    await page.addScriptTag({ path: path.join(pkgDir, "dist", "content.js") });

    await expect(page.locator("#jat-pill button[data-act='open']")).toHaveText("Open");
    await expect(page.locator("#jat-pill")).toContainText("Applied ✓");
    await expect(page.locator("#jat-pill button")).toHaveCount(1);
    await expect(page.locator("#jat-pill button[data-act='mark']")).toHaveCount(0);
    await expect(page.locator("#jat-pill button[data-act='no']")).toHaveCount(0);
  } finally {
    site.close();
  }
});

test("apply click on an untracked page keeps the reminder menu", async ({ page }) => {
  const site = await startStatic(pkgDir);
  try {
    await bootPill(page, { tracked: false, applied: false });
    await page.goto(`${site.url}/e2e/fixture-job.html`);
    await page.addScriptTag({ path: path.join(pkgDir, "dist", "content.js") });
    await expect(page.locator("#jat-pill button[data-act='no']")).toHaveText("Not a job");

    // The posting's own Apply button is not an application: with nothing
    // tracked there is nothing to mark, so the menu stays.
    await page.locator("article button").click();
    await page.waitForTimeout(1200);
    await expect(page.locator("#jat-pill")).not.toContainText("Did you apply?");
    await expect(page.locator("#jat-pill button[data-act='no']")).toHaveText("Not a job");
  } finally {
    site.close();
  }
});

test("apply click on a tracked draft asks about the application", async ({ page }) => {
  const site = await startStatic(pkgDir);
  try {
    await bootPill(page, { tracked: true, applied: false });
    await page.goto(`${site.url}/e2e/fixture-job.html`);
    await page.addScriptTag({ path: path.join(pkgDir, "dist", "content.js") });

    await page.locator("article button").click();
    await expect(page.locator("#jat-pill")).toContainText("Did you apply?");
    await page.locator("#jat-pill button[data-act='later']").click();
    await expect(page.locator("#jat-pill button[data-act='mark']")).toBeVisible();
  } finally {
    site.close();
  }
});

test("stale instance after extension reload stays silent", async ({ page }) => {
  const errors: Error[] = [];
  page.on("pageerror", (e) => errors.push(e));
  await page.addInitScript(() => {
    const w = window as unknown as { chrome?: unknown };
    // Invalidated context: id gone, calls throw. No storage fake — the
    // script must bail before touching any chrome.* API.
    w.chrome = {
      runtime: {
        id: undefined,
        onMessage: { addListener: () => {} },
        sendMessage: (): Promise<unknown> =>
          Promise.reject(new Error("Extension context invalidated")),
      },
    };
  });
  const site = await startStatic(pkgDir);
  try {
    await page.goto(`${site.url}/e2e/fixture-job.html`);
    await page.addScriptTag({ path: path.join(pkgDir, "dist", "content.js") });
    // No pill, no uncaught errors: the stale script bails at boot. The
    // fresh script runs when the tab reloads.
    await page.waitForTimeout(500);
    await expect(page.locator("#jat-pill")).toHaveCount(0);
    expect(errors).toEqual([]);
  } finally {
    site.close();
  }
});

test("open hands the verdict-time posting to the background", async ({ page }) => {
  const site = await startStatic(pkgDir);
  try {
    await bootPill(page, { tracked: false, applied: false });
    await page.goto(`${site.url}/e2e/fixture-job.html`);
    await page.addScriptTag({ path: path.join(pkgDir, "dist", "content.js") });

    await page.locator("#jat-pill button[data-act='open']").click();
    await expect(page.locator("#jat-pill button[data-act='open']")).toBeVisible();
    const lastOpen = (await page.evaluate(
      () => (window as unknown as { __jatLastOpen?: unknown }).__jatLastOpen,
    )) as { url?: string; posting?: { title?: string; description?: string } };
    expect(lastOpen?.url).toContain("/e2e/fixture-job.html");
    expect(lastOpen?.posting?.title).toContain("Senior Backend Engineer");
    expect(lastOpen?.posting?.description).toContain("exactly-once");
  } finally {
    site.close();
  }
});

test("false-positive on a tracked posting is refused, not recorded", async ({ page }) => {
  const site = await startStatic(pkgDir);
  try {
    await bootPill(page, { tracked: false, applied: false }, { ok: false, reason: "tracked" });
    await page.goto(`${site.url}/e2e/fixture-job.html`);
    await page.addScriptTag({ path: path.join(pkgDir, "dist", "content.js") });

    await page.locator("#jat-pill button[data-act='no']").click();
    await page.locator("#jat-pill button[data-act='page']").click();
    // The pill stays and says what it is instead of vanishing.
    await expect(page.locator("#jat-pill")).toContainText("Already saved");
    await expect(page.locator("#jat-pill")).toHaveCount(1);
  } finally {
    site.close();
  }
});

test("a three-line posting gets the bar, a long discussion doesn't", async ({ page }) => {
  await bootPill(page, { tracked: false, applied: false });
  const visit = async (url: string, title: string, body: string): Promise<void> => {
    await page.route("**/*", (route) =>
      route.fulfill({
        contentType: "text/html",
        body: `<!doctype html><title>${title}</title><body>${body}</body>`,
      }),
    );
    await page.goto(url);
    await page.addScriptTag({ path: path.join(pkgDir, "dist", "content.js") });
  };

  const short = "Small shop in Springfield needs a hand with its website, two days a week.";
  await visit(
    "https://acme.test/hello",
    "Junior Developer",
    `<div>${short}</div><button>Apply</button>`,
  );
  await page.locator("#jat-pill button[data-act='open']").click();
  const open = (await page.evaluate(
    () => (window as unknown as { __jatLastOpen?: unknown }).__jatLastOpen,
  )) as { posting?: { description?: string } };
  expect(open.posting?.description).toContain(short);

  const talk = "The job market for a software engineer is rough and the salary is low. ".repeat(60);
  await visit(
    "https://forum.test/t/get_a_job/1",
    "How do I get a job as an engineer?",
    `<main>${talk}</main><a href="#">Reply</a>`,
  );
  await page.waitForTimeout(500);
  await expect(page.locator("#jat-pill")).toHaveCount(0);
});

test("the bar stays clear of what a page pins to the bottom", async ({ page }) => {
  await bootPill(page, { tracked: false, applied: false });
  await page.route("**/*", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><title>Junior Developer</title><body>
        <p>Small shop in Springfield needs a hand with its website, two days a week.</p>
        <div style="position:fixed;bottom:0;left:0;right:0;height:80px"><button>Apply</button></div>`,
    }),
  );
  await page.goto("https://acme.test/hello");
  await page.addScriptTag({ path: path.join(pkgDir, "dist", "content.js") });
  const bar = page.locator("#jat-pill .bar");
  const gap = async (): Promise<number> => {
    const box = await bar.boundingBox();
    return (page.viewportSize()?.height ?? 0) - (box ? box.y + box.height : 0);
  };
  await expect.poll(gap).toBeGreaterThan(80);
});
