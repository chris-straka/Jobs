import { describe, expect, it } from "bun:test";
import { boardJobUrl, canonicalPostingUrl, guessCompany } from "./urls.js";

describe("guessCompany", () => {
  it("reads the company from ATS paths", () => {
    expect(guessCompany("https://job-boards.greenhouse.io/intersystems/jobs/7827897003")).toBe(
      "intersystems",
    );
  });

  it("refuses to guess on aggregators and garbage", () => {
    expect(guessCompany("https://www.linkedin.com/jobs/view/123")).toBe("");
    expect(guessCompany("https://www.indeed.com/viewjob?jk=abc")).toBe("");
    expect(guessCompany("not a url")).toBe("");
  });
});

describe("canonicalPostingUrl", () => {
  it("strips tracking params, fragments, www, and trailing slashes", () => {
    expect(
      canonicalPostingUrl("https://www.acme.com/jobs/123/?utm_source=linkedin&fbclid=abc#apply"),
    ).toBe("https://acme.com/jobs/123");
  });

  it("sees one job on a board, in a list or on its own page", () => {
    const linkedin = "https://linkedin.com/jobs/view/4438666711";
    for (const url of [
      "https://www.linkedin.com/jobs/view/software-engineer-at-acme-4438666711/?trackingId=x",
      "https://www.linkedin.com/jobs/search-results/?currentJobId=4438666711&keywords=dev",
    ])
      expect(canonicalPostingUrl(url)).toBe(linkedin);
    const indeed = "https://ca.indeed.com/viewjob?jk=1a6c4749742f5ad2";
    for (const url of [
      "https://ca.indeed.com/viewjob?jk=1a6c4749742f5ad2&from=serp",
      "https://ca.indeed.com/jobs?q=dev&vjk=1a6c4749742f5ad2",
    ])
      expect(canonicalPostingUrl(url)).toBe(indeed);
    expect(boardJobUrl("https://ca.indeed.com/jobs?q=dev")).toBeNull();
    expect(boardJobUrl("https://www.linkedin.com/feed/?currentJobId=1")).toBeNull();
    expect(boardJobUrl("https://notlinkedin.com/jobs/view/1")).toBeNull();
  });
});
