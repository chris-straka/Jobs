import { describe, expect, it } from "bun:test";
import { canonicalPostingUrl, guessCompany } from "./urls.js";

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
});
