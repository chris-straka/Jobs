import { expect, test, type Page } from "@playwright/test";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { pkgDir } from "./helpers.js";

type StorageListener = (changes: Record<string, { newValue?: unknown }>) => void;

declare global {
  interface Window {
    __jatFireStorage?: (changes: Record<string, { newValue?: unknown }>) => void;
  }
}

const PROFILE_URL = "https://www.linkedin.com/in/ada-lovelace";

/**
 * Serves the LinkedIn fixture under a real linkedin.com hostname (route
 * fulfillment — no network) with a fake chrome API, then injects the real
 * early (document_start) bundle.
 */
async function bootLinkedIn(
  page: Page,
  url: string = PROFILE_URL,
  initial: Record<string, unknown> = {},
  fixture = "fixture-linkedin.html",
): Promise<void> {
  await page.addInitScript((stored: Record<string, unknown>) => {
    const listeners: StorageListener[] = [];
    const store: Record<string, unknown> = { ...stored };
    const fakeChrome = {
      runtime: {
        id: "jat-e2e",
        onMessage: { addListener: (): void => {} },
        sendMessage: (): Promise<unknown> => Promise.resolve({ ok: true }),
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
        onChanged: {
          addListener: (fn: StorageListener): void => {
            listeners.push(fn);
          },
          removeListener: (fn: StorageListener): void => {
            const i = listeners.indexOf(fn);
            if (i !== -1) listeners.splice(i, 1);
          },
        },
      },
    };
    const w = window as unknown as { chrome?: unknown };
    w.chrome = fakeChrome;
    window.__jatFireStorage = (changes) => {
      for (const fn of listeners) fn(changes);
    };
  }, initial);
  const body = await readFile(path.join(pkgDir, "e2e", fixture), "utf8");
  await page.route("**/favicon.ico", (route) => route.abort());
  await page.route(url, (route) => route.fulfill({ status: 200, contentType: "text/html", body }));
  await page.goto(url);
  await page.addScriptTag({ path: path.join(pkgDir, "dist", "linkedin-early.js") });
}

const DISCOVERY = ["#pav", "#pymk", "#mpf", "#yml", "#atf"];
const PREMIUM = ["#prem", "#prem2"];
const ADS = ["#adrail", "#feedad"];

test("linkedin declutter hides discovery modules, keeps real content", async ({ page }) => {
  await bootLinkedIn(page);

  for (const sel of DISCOVERY) {
    await expect(page.locator(sel)).toBeHidden();
  }
  // The rail itself survives: cards hide one by one, never the container.
  await expect(page.locator("#rail")).toBeVisible();
  await expect(page.locator("#rail-card")).toBeVisible();
  expect(await page.locator("#rail").getAttribute("data-jat-linkedin-clean")).toBeNull();
  await expect(page.locator("#exp")).toBeVisible();
  await expect(page.locator("#about")).toBeVisible();
  // Each card is marked with its group for targeted restores.
  await expect(page.locator("#pav")).toHaveAttribute("data-jat-linkedin-clean", "peopleAlsoViewed");
  await expect(page.locator("#pymk")).toHaveAttribute(
    "data-jat-linkedin-clean",
    "peopleYouMayKnow",
  );
  await expect(page.locator("#atf")).toHaveAttribute(
    "data-jat-linkedin-clean",
    "followSuggestions",
  );
  // Premium cards hide via CTA link or views pitch.
  for (const sel of PREMIUM) {
    await expect(page.locator(sel)).toBeHidden();
    await expect(page.locator(sel)).toHaveAttribute("data-jat-linkedin-clean", "premiumUpsell");
  }
  // Nav items hide one by one — the header, nav, and list itself survive,
  // and Jobs stays for the jobs-only workflow.
  await expect(page.locator("#nav-home")).toHaveAttribute("data-jat-linkedin-clean", "navHome");
  await expect(page.locator("#nav-biz")).toHaveAttribute("data-jat-linkedin-clean", "navBusiness");
  for (const sel of ["#nav-home", "#nav-biz"]) {
    await expect(page.locator(sel)).toBeHidden();
  }
  // My Network and Notifications stay visible by default so invites
  // and updates still surface; their toggles (covered below) hide them.
  await expect(page.locator("#nav-network")).toBeVisible();
  expect(await page.locator("#nav-network").getAttribute("data-jat-linkedin-clean")).toBeNull();
  await expect(page.locator("#nav-notif")).toBeVisible();
  expect(await page.locator("#nav-notif").getAttribute("data-jat-linkedin-clean")).toBeNull();
  await expect(page.locator("#nav-premium")).toBeHidden();
  await expect(page.locator("#nav-premium")).toHaveAttribute(
    "data-jat-linkedin-clean",
    "premiumUpsell",
  );
  await expect(page.locator("#topnav")).toBeVisible();
  await expect(page.locator("#nav-jobs")).toBeVisible();
  expect(await page.locator("#topnav").getAttribute("data-jat-linkedin-clean")).toBeNull();
  // News and Promoted ads hide; the main column stays (not a feed path).
  await expect(page.locator("#news")).toBeHidden();
  await expect(page.locator("#news")).toHaveAttribute("data-jat-linkedin-clean", "linkedinNews");
  for (const sel of ADS) {
    await expect(page.locator(sel)).toBeHidden();
    await expect(page.locator(sel)).toHaveAttribute("data-jat-linkedin-clean", "promotedAds");
  }
  await expect(page.locator("#main")).toBeVisible();
  // Premium-adjacent controls resolve small: the dropdown item goes, the
  // menu and its siblings stay; the toolbar button goes, the card stays.
  await expect(page.locator("#redeem-li")).toBeHidden();
  await expect(page.locator("#redeem-li")).toHaveAttribute(
    "data-jat-linkedin-clean",
    "premiumUpsell",
  );
  await expect(page.locator("#settings-li")).toBeVisible();
  await expect(page.locator("#memenu")).toBeVisible();
  await expect(page.locator("#enhance-btn")).toBeHidden();
  await expect(page.locator("#enhance-btn")).toHaveAttribute(
    "data-jat-linkedin-clean",
    "premiumUpsell",
  );
  await expect(page.locator("#toolbar")).toBeVisible();
  // Href fallback: unrecognized CTA text still hides by link target.
  await expect(page.locator("#prem3")).toBeHidden();
  await expect(page.locator("#prem3")).toHaveAttribute("data-jat-linkedin-clean", "premiumUpsell");
  // Analytics section hides as a module.
  await expect(page.locator("#analytics")).toBeHidden();
  await expect(page.locator("#analytics")).toHaveAttribute(
    "data-jat-linkedin-clean",
    "profileAnalytics",
  );
  // Activity section hides as a module.
  await expect(page.locator("#activity")).toBeHidden();
  await expect(page.locator("#activity")).toHaveAttribute(
    "data-jat-linkedin-clean",
    "profileActivity",
  );
  // Skeletons hide while skeletal.
  await expect(page.locator("#skel-static")).toBeHidden();
  await expect(page.locator("#skel-static")).toHaveAttribute(
    "data-jat-linkedin-clean",
    "loadingSkeletons",
  );
});
