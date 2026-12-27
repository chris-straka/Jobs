import { describe, expect, it } from "bun:test";
import {
  DEFAULT_LINKEDIN_CLEAN,
  groupForHeading,
  groupForNav,
  groupForNavItem,
  groupForSmallTarget,
  isFeedPath,
  isLinkedInHost,
  navGroupForHref,
  parseLinkedInCleanSettings,
} from "./linkedin-clean.js";

describe("isLinkedInHost", () => {
  it("matches linkedin.com and its subdomains", () => {
    for (const host of ["linkedin.com", "www.linkedin.com", "foo.linkedin.com"]) {
      expect(isLinkedInHost(host)).toBe(true);
    }
  });

  it("rejects lookalikes and other hosts", () => {
    for (const host of [
      "",
      "evil.com",
      "linkedin.com.evil.com",
      "notlinkedin.com",
      "linkedin.co",
      "fakelinkedin.com",
    ]) {
      expect(isLinkedInHost(host)).toBe(false);
    }
  });
});

describe("groupForHeading", () => {
  it("maps each discovery heading to its group", () => {
    expect(groupForHeading("People also viewed")).toBe("peopleAlsoViewed");
    expect(groupForHeading("Who your viewers also viewed")).toBe("peopleAlsoViewed");
    expect(groupForHeading("More profiles for you")).toBe("peopleAlsoViewed");
    expect(groupForHeading("People you may know")).toBe("peopleYouMayKnow");
    expect(groupForHeading("You might like")).toBe("youMightLike");
    expect(groupForHeading("Add to your feed")).toBe("followSuggestions");
  });

  it("survives a trailing Show all control in the same heading", () => {
    expect(groupForHeading("People also viewed Show all")).toBe("peopleAlsoViewed");
    expect(groupForHeading("people you may know  show all")).toBe("peopleYouMayKnow");
  });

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

describe("groupForNav", () => {
  it("matches nav labels exactly", () => {
    expect(groupForNav("Home")).toBe("navHome");
    expect(groupForNav("My Network")).toBe("navNetwork");
    expect(groupForNav("For Business")).toBe("navBusiness");
    expect(groupForNav("Notifications")).toBe("navNotifications");
  });

  it("rejects near-misses", () => {
    for (const label of [
      "",
      "Homes",
      "Home2",
      "My Networks",
      "For Businesses",
      "Jobs",
      "News",
      "Notification",
    ]) {
      expect(groupForNav(label)).toBeNull();
    }
  });
});

describe("navGroupForHref", () => {
  it("resolves nav destinations from relative or absolute hrefs", () => {
    expect(navGroupForHref("/feed/")).toBe("navHome");
    expect(navGroupForHref("https://www.linkedin.com/mynetwork/")).toBe("navNetwork");
    expect(navGroupForHref("/premium/checkout/")).toBe("premiumUpsell");
  });

  it("leaves Jobs and junk alone", () => {
    for (const href of [null, "", "not a url", "/jobs/", "/in/ada", "/"]) {
      expect(navGroupForHref(href)).toBeNull();
    }
  });
});

describe("groupForSmallTarget", () => {
  it("rejects lookalikes", () => {
    for (const label of ["", "Enhance profile views", "Premium", "Redeem"]) {
      expect(groupForSmallTarget(label)).toBeNull();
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

describe("parseLinkedInCleanSettings", () => {
  it("defaults to hiding everything except Network and Notifications buttons", () => {
    expect(parseLinkedInCleanSettings(undefined)).toEqual(DEFAULT_LINKEDIN_CLEAN);
    expect(parseLinkedInCleanSettings(null)).toEqual(DEFAULT_LINKEDIN_CLEAN);
    expect(parseLinkedInCleanSettings({})).toEqual(DEFAULT_LINKEDIN_CLEAN);
    expect(parseLinkedInCleanSettings("nope")).toEqual(DEFAULT_LINKEDIN_CLEAN);
    expect(DEFAULT_LINKEDIN_CLEAN.navNetwork).toBe(false);
    expect(DEFAULT_LINKEDIN_CLEAN.navNotifications).toBe(false);
    const restOn = Object.entries(DEFAULT_LINKEDIN_CLEAN).every(([k, v]) =>
      k === "navNetwork" || k === "navNotifications" ? v === false : v === true,
    );
    expect(restOn).toBe(true);
  });

  it("keeps explicit offs and drops garbage", () => {
    expect(
      parseLinkedInCleanSettings({
        peopleAlsoViewed: false,
        peopleYouMayKnow: "yes",
        loadingSkeletons: false,
        homeFeed: false,
        extra: true,
      }),
    ).toEqual({
      peopleAlsoViewed: false,
      peopleYouMayKnow: true,
      youMightLike: true,
      followSuggestions: true,
      premiumUpsell: true,
      loadingSkeletons: false,
      navHome: true,
      navNetwork: false,
      navBusiness: true,
      linkedinNews: true,
      promotedAds: true,
      homeFeed: false,
      navNotifications: false,
      profileAnalytics: true,
      profileActivity: true,
    });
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
