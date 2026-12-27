/**
 * The two lists the user keeps: false positives and ineligible postings.
 *
 * Browser storage is the working copy and is lost when the extension is
 * removed; the file in `.jat/` is the lasting one. Every sync merges the
 * two, so a fresh install picks its list up from the file and can never
 * replace the file with its own empty one. A merge alone would bring back
 * whatever was removed while the server was off, so removals are remembered
 * until the file has taken them.
 */
import {
  FalsePositives,
  IneligibleList,
  normalizeFalsePositiveEntries,
  normalizeIneligibleUrls,
} from "@jat/shared";

export const DEFAULT_SERVER = "http://127.0.0.1:8765";

export async function serverBase(): Promise<string> {
  const stored = await chrome.storage.local.get(["server"]);
  return typeof stored.server === "string" ? stored.server : DEFAULT_SERVER;
}

export interface ListSpec {
  key: string;
  /** Older storage keys: read into the list, dropped on the next write. */
  legacyKeys: string[];
  route: string;
  normalize: (list: unknown) => string[];
  toBody: (list: string[]) => unknown;
  /** Null when the answer isn't a list, so it is left alone. */
  fromBody: (body: unknown) => string[] | null;
}

function array(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

export const FALSE_POSITIVES: ListSpec = {
  key: "falsePositives",
  legacyKeys: ["fpReported", "fpHosts"],
  route: "/api/ignore",
  normalize: normalizeFalsePositiveEntries,
  toBody: (falsePositives) => ({ falsePositives }),
  fromBody: (body) => {
    const strict = FalsePositives.safeParse(body);
    if (strict.success) return strict.data.falsePositives;
    const o = (typeof body === "object" ? body : null) as Record<string, unknown> | null;
    if (!o || !("fpReported" in o || "fpHosts" in o)) return null;
    return normalizeFalsePositiveEntries([...array(o.fpReported), ...array(o.fpHosts)]);
  },
};

export const INELIGIBLE: ListSpec = {
  key: "ineligibleUrls",
  legacyKeys: [],
  route: "/api/ineligible",
  normalize: normalizeIneligibleUrls,
  toBody: (ineligible) => ({ ineligible }),
  fromBody: (body) => {
    const strict = IneligibleList.safeParse(body);
    return strict.success ? strict.data.ineligible : null;
  },
};

const removedKey = (spec: ListSpec): string => `${spec.key}Removed`;

export function listKeys(spec: ListSpec): string[] {
  return [spec.key, ...spec.legacyKeys];
}

export async function readList(spec: ListSpec): Promise<string[]> {
  const keys = listKeys(spec);
  const stored = await chrome.storage.local.get(keys);
  return spec.normalize(keys.flatMap((k) => array(stored[k])));
}

async function readRemoved(spec: ListSpec): Promise<string[]> {
  const key = removedKey(spec);
  return spec.normalize((await chrome.storage.local.get([key]))[key]);
}

async function write(spec: ListSpec, list: string[], removed: string[]): Promise<void> {
  await chrome.storage.local.set({
    [spec.key]: spec.normalize(list),
    [removedKey(spec)]: spec.normalize(removed),
  });
  if (spec.legacyKeys.length > 0) await chrome.storage.local.remove(spec.legacyKeys);
}

/** Move entries under older keys into the list, server or not. */
async function dropLegacyKeys(spec: ListSpec): Promise<void> {
  if (spec.legacyKeys.length === 0) return;
  const old = await chrome.storage.local.get(spec.legacyKeys);
  if (spec.legacyKeys.every((k) => old[k] === undefined)) return;
  await write(spec, await readList(spec), await readRemoved(spec));
}

/** One change at a time, across the worker and an open list page. */
function locked<T>(spec: ListSpec, fn: () => Promise<T>): Promise<T> {
  const locks = (globalThis.navigator as Navigator | undefined)?.locks as LockManager | undefined;
  return locks ? (locks.request(`jat-${spec.key}`, fn) as Promise<T>) : fn();
}

export function addToList(spec: ListSpec, entries: string[]): Promise<void> {
  return locked(spec, async () => {
    const added = new Set(spec.normalize(entries));
    const removed = (await readRemoved(spec)).filter((e) => !added.has(e));
    await write(spec, [...(await readList(spec)), ...added], removed);
  });
}

export function removeFromList(spec: ListSpec, entry: string): Promise<void> {
  return locked(spec, async () => {
    const list = (await readList(spec)).filter((e) => e !== entry);
    await write(spec, list, [...(await readRemoved(spec)), entry]);
  });
}

/**
 * Merge storage and file, minus pending removals, into both.
 *
 * @returns false when the server can't be reached; storage then carries the
 * change until the next sync
 */
export function syncList(spec: ListSpec): Promise<boolean> {
  return locked(spec, async () => {
    await dropLegacyKeys(spec);
    try {
      const url = `${await serverBase()}${spec.route}`;
      const res = await fetch(url);
      const onDisk = res.ok ? spec.fromBody(await res.json()) : null;
      if (!onDisk) return false;
      const stored = await readList(spec);
      const removed = await readRemoved(spec);
      const gone = new Set(removed);
      const merged = spec.normalize([...stored, ...onDisk]).filter((e) => !gone.has(e));
      if (JSON.stringify(merged) !== JSON.stringify(stored)) await write(spec, merged, removed);
      if (JSON.stringify(merged) !== JSON.stringify(onDisk)) {
        const saved = await fetch(url, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(spec.toBody(merged)),
        });
        // An older server can answer "ok" and still drop what it can't read.
        const kept = saved.ok ? spec.fromBody(await saved.json()) : null;
        if (JSON.stringify(kept) !== JSON.stringify(merged)) return false;
      }
      if (removed.length > 0) await write(spec, merged, []);
      return true;
    } catch {
      return false;
    }
  });
}
