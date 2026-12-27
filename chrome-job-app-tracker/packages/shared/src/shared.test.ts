import { describe, expect, it } from "bun:test";
import { CaptureRequest } from "./schemas.js";

describe("CaptureRequest", () => {
  it("rejects bad track, region, url, and short descriptions", () => {
    const base = {
      url: "https://example.com/jobs/1",
      company: "Acme",
      role: "Backend Engineer",
      track: "swe",
      region: "uk",
      description: "x".repeat(100),
    };
    expect(CaptureRequest.safeParse({ ...base, track: "pm" }).success).toBe(false);
    expect(CaptureRequest.safeParse({ ...base, region: "eu" }).success).toBe(false);
    expect(CaptureRequest.safeParse({ ...base, url: "not-a-url" }).success).toBe(false);
    expect(CaptureRequest.safeParse({ ...base, description: "too short" }).success).toBe(false);
  });
});

describe("analyzeFit", () => {});
