import { expect, test } from "@playwright/test";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { JD, mkFixtureRepo, pkgDir, startCaptureServer, startStatic } from "./helpers.js";

test("popup save creates an application through the real server", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const { dir, cleanup } = await mkFixtureRepo();
  // The build stamps the real checkout path; remove it so the fixture stays isolated.
  const { rm } = await import("node:fs/promises");
  await rm(path.join(pkgDir, "repo-root.txt"), { force: true });
  const capture = await startCaptureServer(dir);
  const site = await startStatic(pkgDir);
  try {
    await page.addInitScript(
      ({
        jobUrl,
        description,
        serverUrl,
        serverRoot,
      }: {
        jobUrl: string;
        description: string;
        serverUrl: string;
        serverRoot: string;
      }) => {
        const store: Record<string, unknown> = { server: serverUrl, serverRoot };
        const fakeChrome = {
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
          tabs: {
            query: (): Promise<{ id: number; url: string }[]> =>
              Promise.resolve([{ id: 7, url: jobUrl }]),
            sendMessage: (): Promise<unknown> =>
              Promise.resolve({ ok: true, posting: { description } }),
          },
          runtime: {
            // No native host in tests: the popup must fall back to copy buttons.
            sendNativeMessage: (): Promise<unknown> => Promise.reject(new Error("no such host")),
          },
        };
        (window as unknown as { chrome?: unknown }).chrome = fakeChrome;
      },
      {
        jobUrl: `${site.url}/e2e/fixture-job.html`,
        // An unreadable page: the posting gets pasted in.
        description: "",
        serverUrl: capture.url,
        serverRoot: dir,
      },
    );

    await page.goto(`${site.url}/popup.html`);
    await page.locator("#manual-entry").click();
    await page.locator("#company").fill("Acme");
    await page.locator("#role").fill("Backend Engineer");
    // The country comes from the text; only when that is silent does it ask.
    await page.locator("#description").fill("Backend engineer, remote.");
    const flags = page.locator("#region label:visible");
    await expect(flags).toHaveCount(3);
    await page.locator("#save").click();
    await expect(page.locator("#status")).toContainText("Pick the country");
    await page.locator("#description").fill(JD);
    await expect(flags).toHaveText(["🇨🇦"]);
    // A click offers the others in place, and the pick outlasts later edits.
    await flags.click();
    await expect(flags).toHaveCount(3);
    await flags.last().click();
    await page.locator("#description").fill(`${JD} `);
    await expect(flags).toHaveText(["🇬🇧"]);
    await flags.click();
    await flags.filter({ hasText: "🇨🇦" }).click();
    await page.locator("#description").fill(JD);

    // The title picks the resume.
    await page.locator("#role").fill("Systems Analyst");
    // Untracked URL: mark-applied waits for the save.
    await expect(page.locator("#mark-applied")).toBeDisabled();
    await expect(page.locator("#copy-row")).toBeVisible();
    await page.locator("#save").click();

    // The form gives way to the result: merged title, one opener link at the
    // bottom, and a centered mark-applied.
    await expect(page.locator("#result")).toBeVisible({ timeout: 30000 });
    await expect(page.locator("#result-title")).toContainText("Saved · one-page resume built");
    await expect(page.locator("#build-line")).toBeHidden();
    await expect(page.locator("#draft-line")).toBeHidden();
    await expect(page.locator("#notes-line")).toBeHidden();
    await expect(page.locator("#capture-form")).toBeHidden();
    await expect(page.locator("#result-links a")).toHaveCount(1);
    await expect(page.locator("#open-saved")).toHaveAttribute(
      "href",
      /vscode:\/\/file.*applications\//,
    );
    await expect(page.locator("#result")).not.toContainText("Finder");
    // The VS Code link renders after the tailored/notes lines.
    const linkAfterNotes = await page.evaluate(() => {
      const link = document.getElementById("open-saved");
      const notes = document.getElementById("notes-line");
      if (!link || !notes) return false;
      return Boolean(link.compareDocumentPosition(notes) & Node.DOCUMENT_POSITION_PRECEDING);
    });
    expect(linkAfterNotes).toBe(true);
    // Mark applied is the only action: it sits centered, not grid-stretched.
    await expect(page.locator("#result-actions")).toHaveCSS("justify-content", "center");

    const apps = await readdir(path.join(dir, "applications"));
    expect(apps).toHaveLength(1);
    const jobMd = await readFile(path.join(dir, "applications", apps[0], "job.md"), "utf8");
    expect(jobMd).toContain("Acme");
    expect(jobMd).toContain("track: csa");
    const csv = await readFile(path.join(dir, "applications.csv"), "utf8");
    expect(csv).toContain('"draft"');

    // Mark applied resolves this tab's URL and moves csv + job.md together.
    await expect(page.locator("#health")).toContainText("Server on");
    await page.locator("#mark-applied").click();
    await expect(page.locator("#mark-applied")).toContainText(/Marked applied/, { timeout: 15000 });
    const csv2 = await readFile(path.join(dir, "applications.csv"), "utf8");
    expect(csv2).toContain('"applied"');

    // One copy button follows the server: stop cmd while online...
    await page.locator("#copy-srv").click();
    await expect(page.locator("#toast")).toContainText("Copied:");
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
      `pkill -f "server/src/index.ts"`,
    );

    // ...start cmd once offline.
    capture.stop();
    await page.reload();
    await expect(page.locator("#health")).toContainText("Server off");
    await page.locator("#copy-srv").click();
    await expect(page.locator("#toast")).toContainText("Copied:");
    const startCmd = await page.evaluate(() => navigator.clipboard.readText());
    expect(startCmd).toContain("bun run server");
    expect(startCmd).toContain(dir);

    // No native host here: the pill toggle disables, copy button carries the load.
    await expect(page.locator("#health")).toBeDisabled();
    await expect(page.locator("#copy-srv")).toBeVisible();
  } finally {
    site.close();
    capture.stop();
    await cleanup();
  }
});

test("the form loads inside a page only with its one-time key", async ({ page }) => {
  const site = await startStatic(pkgDir);
  try {
    const url = `${site.url}/e2e/fixture-job.html`;
    await page.addInitScript(
      ({ stash }) => {
        const session: Record<string, unknown> = { formKey: "right", pendingPosting: stash };
        const pick = (from: Record<string, unknown>, keys: string[]): Promise<unknown> =>
          Promise.resolve(Object.fromEntries(keys.map((k) => [k, from[k]])));
        (window as unknown as { chrome?: unknown }).chrome = {
          storage: {
            local: {
              get: (keys: string[]) => pick({ server: "http://127.0.0.1:9" }, keys),
              set: () => Promise.resolve(),
            },
            session: {
              get: (keys: string[]) => pick(session, keys),
              remove: () => Promise.resolve(),
            },
          },
          tabs: { query: () => Promise.resolve([{ id: 7 }]) },
          runtime: { sendMessage: () => Promise.resolve({ ok: true }) },
        };
        if (window.parent === window) {
          const seen: unknown[] = [];
          window.addEventListener("message", (ev) => seen.push(ev.data));
          (window as unknown as { __jatSeen?: unknown }).__jatSeen = seen;
        }
      },
      { stash: { url, title: "Backend Engineer", description: JD, at: Date.now() } },
    );
    // The model corrects what the rules made of the page, which says Toronto.
    await page.route("http://127.0.0.1:9/api/read", async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 300));
      await route.fulfill({
        headers: { "access-control-allow-origin": "*", "access-control-allow-headers": "*" },
        json: { title: "Systems Analyst", company: "Acme", country: "uk", track: "csa" },
      });
    });
    const open = async (key: string): Promise<void> => {
      await page.goto(url);
      await page.evaluate((src) => {
        const frame = document.createElement("iframe");
        frame.id = "form";
        // As wide as on a page, in a window too short to show it all.
        frame.style.cssText = "width: 460px; height: 120px";
        frame.src = src;
        document.body.replaceChildren(frame);
      }, `${site.url}/popup.html?key=${key}`);
    };
    const seen = (): Promise<{ jat?: string }[]> =>
      page.evaluate(() => (window as unknown as { __jatSeen: { jat?: string }[] }).__jatSeen);
    const form = page.frameLocator("#form");

    await open("wrong");
    await expect(form.locator("body")).toBeEmpty();
    expect(await seen()).toEqual([]);

    await open("right");
    await expect(form.locator("#role")).toHaveValue("Backend Engineer");
    // The page is right there: no box to read its text in.
    await expect(form.locator("#description")).toBeHidden();
    await form.locator("#company").fill("Typed Ltd");
    await expect(form.locator("#role")).toHaveValue("Systems Analyst");
    await expect(form.locator("#region label:visible")).toHaveText(["🇬🇧"]);
    // What the user typed meanwhile is left alone.
    await expect(form.locator("#company")).toHaveValue("Typed Ltd");
    await expect(form.locator("#close")).toHaveText("Cancel");
    await expect.poll(async () => (await seen()).some((m) => m.jat === "size")).toBe(true);
    await form.locator("#role").click();
    await form.locator("#close").click();
    await expect.poll(async () => (await seen()).some((m) => m.jat === "close")).toBe(true);
    // The model picks the resume too, over what the first title suggested.
    const saving = page.waitForRequest((r) => r.url().includes("/api/capture"));
    await form.locator("#save").click();
    expect((await saving).postDataJSON()).toMatchObject({ track: "csa", region: "uk" });
  } finally {
    site.close();
  }
});
