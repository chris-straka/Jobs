import { z } from "zod";
import { AppStatus, Region } from "./schemas.js";

const Day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

/** SHA-256 of a shared resume PDF. */
export const ResumeId = z.string().regex(/^[0-9a-f]{64}$/);

/**
 * One application as the public progress page sees it. Strict on purpose:
 * posting URLs, notes, and folders must never leave this machine, so an extra
 * field is an error rather than something to strip. Resumes go only as the
 * header-free copy, sent separately and named here by its hash.
 */
export const ShareApp = z
  .object({
    company: z.string().max(120),
    role: z.string().max(160),
    region: Region,
    stage: AppStatus,
    saved: Day,
    /** First day each step was reached; null when it wasn't, or isn't known. */
    applied: Day.nullable(),
    interviewing: Day.nullable(),
    offer: Day.nullable(),
    closed: Day.nullable(),
    /** Null when there is none. Snapshots stored before resumes lack the field. */
    resume: ResumeId.nullable().default(null),
  })
  .strict();
export type ShareApp = z.infer<typeof ShareApp>;

export const ShareSnapshot = z
  .object({ updated: z.string().datetime(), apps: z.array(ShareApp).max(5000) })
  .strict();
export type ShareSnapshot = z.infer<typeof ShareSnapshot>;
