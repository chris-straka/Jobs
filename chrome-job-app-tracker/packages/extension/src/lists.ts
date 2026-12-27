/**
 * The pages and sites that are not job postings.
 *
 * Browser storage is the working copy and is lost when the extension is
 * removed; the file in `.jat/` is the lasting one. Every sync merges the
 * two, so a fresh install picks its list up from the file and can never
 * replace the file with its own empty one. A merge alone would bring back
 * whatever was removed while the server was off, so removals are remembered
 * until the file has taken them.
 */
import { FalsePositives, normalizeFalsePositiveEntries as normalize } from "@jat/shared";

export const DEFAULT_SERVER = "http://127.0.0.1:8765";

export async function serverBase(): Promise<string> {
  const stored = await chrome.storage.local.get(["server"]);
  return typeof stored.server === "string" ? stored.server : DEFAULT_SERVER;
}

const KEY = "falsePositives";
const REMOVED_KEY = "falsePositivesRemoved";
/** Older storage keys: read into the list, dropped on the next write. */
const LEGACY_KEYS = ["fpReported", "fpHosts"];
export const LIST_KEYS = [KEY, ...LEGACY_KEYS];

function array(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

/** Null when the answer isn't a list, so it is left alone. */
function fromBody(body: unknown): string[] | null {
  const strict = FalsePositives.safeParse(body);
  if (strict.success) return strict.data.falsePositives;
  const o = (typeof body === "object" ? body : null) as Record<string, unknown> | null;
  if (!o || !("fpReported" in o || "fpHosts" in o)) return null;
  return normalize([...array(o.fpReported), ...array(o.fpHosts)]);
}

export async function readList(): Promise<string[]> {
  const stored = await chrome.storage.local.get(LIST_KEYS);
  return normalize(LIST_KEYS.flatMap((k) => array(stored[k])));
}

async function readRemoved(): Promise<string[]> {
  return normalize((await chrome.storage.local.get([REMOVED_KEY]))[REMOVED_KEY]);
}

async function write(list: string[], removed: string[]): Promise<void> {
  await chrome.storage.local.set({ [KEY]: normalize(list), [REMOVED_KEY]: normalize(removed) });
  await chrome.storage.local.remove(LEGACY_KEYS);
}

/** Move entries under older keys into the list, server or not. */
async function dropLegacyKeys(): Promise<void> {
  const old = await chrome.storage.local.get(LEGACY_KEYS);
  if (LEGACY_KEYS.every((k) => old[k] === undefined)) return;
  await write(await readList(), await readRemoved());
}

/** One change at a time, across the worker and an open list page. */
function locked<T>(fn: () => Promise<T>): Promise<T> {
  const locks = (globalThis.navigator as Navigator | undefined)?.locks as LockManager | undefined;
  return locks ? (locks.request(`jat-${KEY}`, fn) as Promise<T>) : fn();
}

export function addToList(entry: string): Promise<void> {
  return locked(async () => {
    const removed = (await readRemoved()).filter((e) => e !== entry);
    await write([...(await readList()), entry], removed);
  });
}

export function removeFromList(entry: string): Promise<void> {
  return locked(async () => {
    const list = (await readList()).filter((e) => e !== entry);
    await write(list, [...(await readRemoved()), entry]);
  });
}

/**
 * Merge storage and file, minus pending removals, into both.
 *
 * @returns false when the server can't be reached; storage then carries the
 * change until the next sync
 */
export function syncList(): Promise<boolean> {
  return locked(async () => {
    await dropLegacyKeys();
    try {
      const url = `${await serverBase()}/api/ignore`;
      const res = await fetch(url);
      const onDisk = res.ok ? fromBody(await res.json()) : null;
      if (!onDisk) return false;
      const stored = await readList();
      const removed = await readRemoved();
      const gone = new Set(removed);
      const merged = normalize([...stored, ...onDisk]).filter((e) => !gone.has(e));
      if (JSON.stringify(merged) !== JSON.stringify(stored)) await write(merged, removed);
      if (JSON.stringify(merged) !== JSON.stringify(onDisk)) {
        const saved = await fetch(url, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ falsePositives: merged }),
        });
        // An older server can answer "ok" and still drop what it can't read.
        const kept = saved.ok ? fromBody(await saved.json()) : null;
        if (JSON.stringify(kept) !== JSON.stringify(merged)) return false;
      }
      if (removed.length > 0) await write(merged, []);
      return true;
    } catch {
      return false;
    }
  });
}
