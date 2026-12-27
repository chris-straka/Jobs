import { describe, expect, it } from "bun:test";
import {
  NEVER_JOB_SITES,
  isDenied,
  isDeniedUrl,
  normalizeFalsePositiveEntries,
  normalizeFalsePositiveEntry,
  siteEntry,
} from "./deny.js";

describe("normalizeFalsePositiveEntry", () => {
  it("keeps paths, strips visit noise, collapses roots", () => {
    expect(normalizeFalsePositiveEntry("https://WWW.Brightnetwork.co.uk/dashboard/?x=1")).toBe(
      "www.brightnetwork.co.uk/dashboard",
    );
    expect(normalizeFalsePositiveEntry("example.com:8080/a/")).toBe("example.com/a");
    expect(normalizeFalsePositiveEntry("https://example.com/")).toBe("example.com");
    expect(normalizeFalsePositiveEntry("  New-Site.com ")).toBe("new-site.com");
  });

  it("rejects garbage with no usable host", () => {
    expect(normalizeFalsePositiveEntry("not a url!!")).toBeNull();
    expect(normalizeFalsePositiveEntry("not a host!!")).toBeNull();
    expect(normalizeFalsePositiveEntry("")).toBeNull();
    expect(normalizeFalsePositiveEntry("ftp://example.com/x")).toBeNull();
  });
});

describe("normalizeFalsePositiveEntries", () => {
  it("normalizes, dedupes, and sorts; legacy hosts pass through", () => {
    expect(
      normalizeFalsePositiveEntries([
        "HTTPS://WWW.Brightnetwork.co.uk/dashboard/",
        "a.com",
        "a.com",
        "not a host!!",
      ]),
    ).toEqual(["a.com", "www.brightnetwork.co.uk/dashboard"]);
    expect(normalizeFalsePositiveEntries("nope")).toEqual([]);
  });
});

describe("isDeniedUrl", () => {
  it("scopes path entries to their subtree", () => {
    const list = ["www.brightnetwork.co.uk/dashboard"];
    expect(isDeniedUrl("https://www.brightnetwork.co.uk/dashboard/", list)).toBe(true);
    expect(isDeniedUrl("https://www.brightnetwork.co.uk/dashboard/x", list)).toBe(true);
    expect(isDeniedUrl("https://www.brightnetwork.co.uk/jobs/1", list)).toBe(false);
    expect(isDeniedUrl("https://www.brightnetwork.co.uk/dashboard-jobs", list)).toBe(false);
    expect(isDeniedUrl("https://www.brightnetwork.co.uk/jobs/1", ["www.brightnetwork.co.uk"])).toBe(
      true,
    );
    expect(isDeniedUrl("not a url", list)).toBe(false);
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

  it("combines with a path", () => {
    expect(isDenied("eu.example.com", ["*.example.com/blog"], "/blog/post")).toBe(true);
    expect(isDenied("eu.example.com", ["*.example.com/blog"], "/jobs/1")).toBe(false);
    expect(normalizeFalsePositiveEntry("example.com/blog/*")).toBe("example.com/blog");
  });

  it("refuses stars that would mute far too much or nothing at all", () => {
    for (const raw of ["*", "*.com", "*.co.uk", "*.", "*.a..b", "ex*mple.com", "example.com/a*b/c"])
      expect(normalizeFalsePositiveEntry(raw)).toBeNull();
  });

  it("treats www as the same site, and other subdomains as their own", () => {
    expect(isDenied("www.example.com", ["example.com"])).toBe(true);
    expect(isDenied("example.com", ["www.example.com"])).toBe(true);
    expect(isDenied("jobs.example.com", ["example.com"])).toBe(false);
  });
});

describe("NEVER_JOB_SITES", () => {
  it("are all entries the matcher accepts as written", () => {
    expect(NEVER_JOB_SITES.map(normalizeFalsePositiveEntry)).toEqual([...NEVER_JOB_SITES]);
  });

  it("skips the pages that used to need one entry each", () => {
    for (const url of [
      "https://www.reddit.com/r/example/comments/abc123/how_do_i_get_a_job_in/",
      "https://old.reddit.com/r/example/",
      "https://news.ycombinator.com/item?id=1",
      "https://en.wikipedia.org/wiki/Software_engineer",
      "https://www.google.com/search?q=software+engineer+jobs",
    ])
      expect(isDeniedUrl(url, [])).toBe(true);
  });

  it("leaves those companies' own job pages alone", () => {
    for (const url of [
      "https://redditinc.com/careers",
      "https://job-boards.greenhouse.io/reddit/jobs/1",
      "https://www.google.com/about/careers/applications/jobs/results/1",
      "https://www.linkedin.com/jobs/view/1",
    ])
      expect(isDeniedUrl(url, [])).toBe(false);
  });
});

describe("siteEntry", () => {
  it("covers the host it was made on, and stays inside it", () => {
    expect(siteEntry("www.Reddit.com")).toBe("*.reddit.com");
    expect(siteEntry("acme.github.io")).toBe("*.acme.github.io");
    expect(siteEntry("127.0.0.1")).toBe("127.0.0.1");
    expect(siteEntry("localhost")).toBe("localhost");
    expect(isDenied("other.github.io", [siteEntry("acme.github.io") ?? ""])).toBe(false);
  });
});
