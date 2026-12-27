import { describe, expect, it } from "bun:test";
import { groupForHeading, groupForNavItem, isFeedPath } from "./linkedin-clean.js";

describe("groupForHeading", () => {
  it("leaves real content alone", () => {
    for (const heading of [
      "",
      "Experience",
      "People",
      "About",
      "Add a skill",
      "Feed",
      "Premium",
      "Get more views on your posts",
      "Today's puzzles",
      "Home",
      "My Network",
    ]) {
      expect(groupForHeading(heading)).toBeNull();
    }
  });
});

describe("isFeedPath", () => {
  it("matches the home feed, not permalinks or sections", () => {
    for (const p of ["/", "/feed", "/feed/", "/home", "/home/"]) {
      expect(isFeedPath(p)).toBe(true);
    }
    for (const p of ["/in/ada", "/jobs/search", "/feed/update/urn:li:1", "/messaging"]) {
      expect(isFeedPath(p)).toBe(false);
    }
  });
});

describe("groupForNavItem", () => {
  it("hides LinkedIn's own Home, never a company page's Home tab", () => {
    expect(groupForNavItem("Home", "/feed/")).toBe("navHome");
    expect(groupForNavItem("Home", null)).toBe("navHome");
    expect(groupForNavItem("Home", "/company/babbage/home/")).toBeNull();
    expect(groupForNavItem("Home", "https://www.linkedin.com/school/mit/")).toBeNull();
    expect(groupForNavItem("For Business", null)).toBe("navBusiness");
  });
});
