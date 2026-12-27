import { z } from "zod";

export const Track = z.enum(["swe", "csa"]);
export type Track = z.infer<typeof Track>;

export const Region = z.enum(["us", "ca", "uk"]);
export type Region = z.infer<typeof Region>;

/** What the extension sends the local server for one posting. */
export const CaptureRequest = z.object({
  url: z.string().url(),
  company: z.string().min(1).max(120),
  role: z.string().min(1).max(160),
  track: Track,
  region: Region,
  description: z.string().min(50, "description looks empty — capture the full posting"),
  /** Lets the caller poll GET /api/progress?client= for live stages. */
  clientId: z.string().max(64).optional(),
});
export type CaptureRequest = z.infer<typeof CaptureRequest>;

export const BulletRef = z.object({
  project: z.string(),
  id: z.string(),
});
export type BulletRef = z.infer<typeof BulletRef>;

/** Kill a running capture by the clientId it was started with. */
export const CancelRequest = z.object({
  clientId: z.string().min(1).max(64),
});
export type CancelRequest = z.infer<typeof CancelRequest>;

export const CancelResponse = z.object({ cancelled: z.boolean() });
export type CancelResponse = z.infer<typeof CancelResponse>;

export const CaptureResponse = z.object({
  folder: z.string(),
  buildOk: z.boolean(),
  buildOutput: z.string(),
});

/** Live capture stage for GET /api/progress?client=. */
export const ProgressResponse = z.object({
  stage: z.string(),
});
export type ProgressResponse = z.infer<typeof ProgressResponse>;
export type CaptureResponse = z.infer<typeof CaptureResponse>;

export const HealthResponse = z.object({
  ok: z.boolean(),
  /** Repo root the server writes into — lets clients build their own start command. */
  root: z.string(),
});
export type HealthResponse = z.infer<typeof HealthResponse>;

export const AppStatus = z.enum([
  "draft",
  "applied",
  "interviewing",
  "offer",
  "rejected",
  "withdrawn",
]);
export type AppStatus = z.infer<typeof AppStatus>;

/** Repo-relative folder; the pattern blocks path traversal. */
export const StatusRequest = z.object({
  folder: z.string().regex(/^applications\/[A-Za-z0-9_.-]+$/),
  status: AppStatus,
});
export type StatusRequest = z.infer<typeof StatusRequest>;

/** One heading of notes.md and the markdown under it. */
export const NoteSection = z.object({ title: z.string(), text: z.string() });
export type NoteSection = z.infer<typeof NoteSection>;

/** What a saved application has to show. */
export const SavedResponse = z.object({
  /** Whether there is a finished PDF. */
  resume: z.boolean(),
  notes: z.array(NoteSection),
  /** More notes are on their way. */
  writing: z.boolean().default(false),
});
export type SavedResponse = z.infer<typeof SavedResponse>;

/** What can be changed on a saved resume, and with what. */
export const EditResponse = z.object({
  /** The side margin as a share of the page's width. */
  side: z.number(),
  spots: z.array(
    z.object({
      /** "summary" or "<project>:<bullet>". */
      part: z.string(),
      /** Shares of the page's height. */
      top: z.number(),
      bottom: z.number(),
      text: z.string(),
      /** The summary leans on this bullet. */
      proof: z.boolean(),
    }),
  ),
  /** Approved wording to swap in, best first: summary ids, and bullets. */
  summaries: z.array(z.object({ to: z.string(), text: z.string() })),
  bullets: z.array(z.object({ to: z.string(), name: z.string(), text: z.string() })),
});
export type EditResponse = z.infer<typeof EditResponse>;

/** Swap a part for approved wording (`to`), or reword it (`text`). */
export const ChangeRequest = z.object({
  folder: StatusRequest.shape.folder,
  part: z.string().max(200),
  to: z.string().max(200).optional(),
  text: z.string().trim().min(10).max(600).optional(),
});
export type ChangeRequest = z.infer<typeof ChangeRequest>;

export const RewordResponse = z.object({ options: z.array(z.string()) });
export type RewordResponse = z.infer<typeof RewordResponse>;

export const StatusResponse = z.object({
  folder: z.string(),
  status: AppStatus,
});
export type StatusResponse = z.infer<typeof StatusResponse>;

export const ResolveResponse = z.object({
  folder: z.string().nullable(),
  /** Saved job.md body for the folder, so the caller can tell a repost from a recycled URL. */
  description: z.string().nullable().optional(),
  /** Application status for the folder; null when untracked or unreadable. */
  status: AppStatus.nullable().optional(),
});
export type ResolveResponse = z.infer<typeof ResolveResponse>;

/** The single false-positives list: every host the pill skips. */
export const FalsePositives = z.object({
  falsePositives: z.array(z.string()),
});
export type FalsePositives = z.infer<typeof FalsePositives>;

/** The page's text, for the model to say what job it is. */
export const JobReadRequest = z.object({
  url: z.string(),
  title: z.string(),
  names: z.array(z.string()),
  description: z.string().min(1),
});
export type JobReadRequest = z.infer<typeof JobReadRequest>;

/** Null wherever the model gave no usable answer. */
export const JobReadResponse = z.object({
  title: z.string().nullable(),
  company: z.string().nullable(),
  country: z.union([Region, z.literal("other")]).nullable(),
  track: Track.nullable(),
});
export type JobReadResponse = z.infer<typeof JobReadResponse>;

/**
 * Pill-to-popup handoff: the content script stashes the exact posting the
 * pill verdict used, because the popup's own tab query is not always
 * permitted to see the tab (programmatic openPopup grants no activeTab).
 */
export const PendingPosting = z.object({
  url: z.string(),
  title: z.string(),
  description: z.string(),
  company: z.string().optional(),
  names: z.array(z.string()).optional(),
  country: Region.optional().catch(undefined),
  icon: z.string().optional(),
  at: z.number(),
});
export type PendingPosting = z.infer<typeof PendingPosting>;

/** Pill handoff freshness: Open is always followed immediately by the popup. */
export const PENDING_POSTING_TTL_MS = 60_000;

export const PENDING_POSTING_KEY = "pendingPosting";
