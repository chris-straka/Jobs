import { describe, expect, it } from "bun:test";
import { isDenied, normalizeFalsePositiveEntry } from "./deny.js";

describe("normalizeFalsePositiveEntry", () => {
  it("keeps paths, strips visit noise, collapses roots", () => {
    expect(normalizeFalsePositiveEntry("https://WWW.Brightnetwork.co.uk/dashboard/?x=1")).toBe(
      "www.brightnetwork.co.uk/dashboard",
    );
    expect(normalizeFalsePositiveEntry("example.com:8080/a/")).toBe("example.com/a");
    expect(normalizeFalsePositiveEntry("https://example.com/")).toBe("example.com");
    expect(normalizeFalsePositiveEntry("  New-Site.com ")).toBe("new-site.com");
  });
});

describe("isDenied", () => {
  it("scopes path entries to their subtree", () => {
    const list = ["www.brightnetwork.co.uk/dashboard"];
    expect(isDenied("www.brightnetwork.co.uk", list, "/dashboard/")).toBe(true);
    expect(isDenied("www.brightnetwork.co.uk", list, "/dashboard/x")).toBe(true);
    expect(isDenied("www.brightnetwork.co.uk", list, "/jobs/1")).toBe(false);
    expect(isDenied("www.brightnetwork.co.uk", list, "/dashboard-jobs")).toBe(false);
    expect(isDenied("www.brightnetwork.co.uk", ["www.brightnetwork.co.uk"], "/jobs/1")).toBe(true);
  });
});

describe("wildcards", () => {
  it("covers the site and its subdomains, not lookalikes", () => {
    const list = ["*.example.com"];
    for (const host of ["example.com", "www.example.com", "a.b.example.com", "EXAMPLE.com"])
      expect(isDenied(host, list)).toBe(true);
    for (const host of ["notexample.com", "example.com.evil.net", "example.ca"])
      expect(isDenied(host, list)).toBe(false);
  });

  it("refuses stars that would mute far too much or nothing at all", () => {
    for (const raw of ["*", "*.com", "*.co.uk", "*.", "*.a..b", "ex*mple.com", "example.com/a*b/c"])
      expect(normalizeFalsePositiveEntry(raw)).toBeNull();
  });
});

describe("NEVER_JOB_SITES", () => {
  it("leaves those companies' own job pages alone", () => {
    for (const url of [
      "https://redditinc.com/careers",
      "https://job-boards.greenhouse.io/reddit/jobs/1",
      "https://www.google.com/about/careers/applications/jobs/results/1",
      "https://www.linkedin.com/jobs/view/1",
    ])
      expect(isDenied(new URL(url).hostname, [], new URL(url).pathname)).toBe(false);
  });
});
