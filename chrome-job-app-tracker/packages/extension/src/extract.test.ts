import { describe, expect, it } from "bun:test";
import {
  APPLY_TEXT,
  cleanText,
  detectTrack,
  companyFromPage,
  countryFromPage,
  dropJunkLines,
  entryForFalsePositive,
  guessRegion,
  isJunkLine,
  pickDescription,
  pickTitle,
  postingSignals,
  hasJobPosting,
  isJobUrl,
  type PostingSignals,
  respellCompany,
  samePostingText,
} from "./extract.js";

describe("APPLY_TEXT", () => {
  it("matches real apply controls", () => {
    for (const label of [
      "Apply",
      "Apply now",
      "APPLY FOR THIS JOB",
      "Easy Apply",
      "Submit Application",
      "Submit application",
    ]) {
      expect(APPLY_TEXT.test(label)).toBe(true);
    }
  });

  it("rejects noun-only labels like docs navigation", () => {
    for (const label of [
      "Application",
      "Applications",
      "macOS Application Bundle",
      "Send Application",
      "Reapply",
      "Applying changes",
      "Submit",
    ]) {
      expect(APPLY_TEXT.test(label)).toBe(false);
    }
  });
});

describe("cleanText", () => {
  it("collapses whitespace", () => {
    expect(cleanText("  Senior\n\n  Engineer\t(remote) ")).toBe("Senior Engineer (remote)");
  });
});

describe("samePostingText", () => {
  it("matches identical text despite whitespace differences", () => {
    expect(samePostingText("Senior\n\n  Engineer", "Senior Engineer")).toBe(true);
  });
  it("rejects changed text", () => {
    expect(samePostingText("Senior Engineer", "Junior Engineer")).toBe(false);
  });
  it("rejects empty or missing sides", () => {
    expect(samePostingText("", "Senior Engineer")).toBe(false);
    expect(samePostingText("Senior Engineer", null)).toBe(false);
    expect(samePostingText("", null)).toBe(false);
  });
});

describe("pickDescription", () => {
  const long = "Responsibilities include shipping software. ".repeat(20);
  it("prefers the longest substantial candidate", () => {
    expect(
      pickDescription("Job title", [
        { source: "nav", text: "short menu text" },
        { source: "article", text: long },
      ]),
    ).toBe(long.replace(/\s+/g, " ").trim());
  });

  it("falls back to the title when nothing is substantial", () => {
    expect(pickDescription("  Job title ", [{ source: "nav", text: "menu" }])).toBe("Job title");
  });
});

describe("isJunkLine", () => {
  it("drops script remnants", () => {
    expect(isJunkLine('$(function() { $("#skipLink").click(); });')).toBe(true);
    expect(isJunkLine("//<![CDATA[ $(document).ready(function() {")).toBe(true);
    expect(isJunkLine("var offset = $(':target').offset();")).toBe(true);
  });

  it("drops screen-reader and loader boilerplate", () => {
    expect(isJunkLine("Opens in a new tab.")).toBe(true);
    expect(isJunkLine("Skip to main content")).toBe(true);
    expect(isJunkLine("Loading...")).toBe(true);
  });

  it("drops buttons, CTAs, copyright, and alert/search chrome", () => {
    for (const junk of [
      "Apply now",
      "Apply now »",
      "View All Jobs",
      "Find similar jobs:",
      "Create Alert",
      "Show More Options",
      "Copyright © 2026 PCL Constructors Inc. All rights reserved.",
      "Select how often (in days) to receive an alert:",
      "Search by Keyword Show More Options Country All",
    ]) {
      expect(isJunkLine(junk)).toBe(true);
    }
    for (const real of [
      "Company: PCL Constructors Inc.",
      "Primary Location: Edmonton, Alberta (Corporate)",
      "What you will bring to the role:",
      "Apply your skills to real construction software.",
    ]) {
      expect(isJunkLine(real)).toBe(false);
    }
  });

  it("drops control and nav-link lines, keeps lookalike prose", () => {
    for (const junk of [
      "Share",
      "Share this job",
      "Save job",
      "Print",
      "Home",
      "Back to search results",
    ]) {
      expect(isJunkLine(junk)).toBe(true);
    }
    // Nav blobs die on two signals; single-signal prose survives.
    expect(
      isJunkLine("Language English (United States) Français (Canada) View Profile Employee Login"),
    ).toBe(true);
    expect(isJunkLine("Users sign in with SSO to reach the dashboard.")).toBe(false);
    expect(isJunkLine("Log in to the applicant portal to check your status.")).toBe(false);
    expect(isJunkLine("Work from home two days a week.")).toBe(false);
  });

  it("drops cookie-banner lines but keeps real content", () => {
    expect(
      isJunkLine(
        "We use cookies to offer you the best possible website experience. Accept All Cookies",
      ),
    ).toBe(true);
    expect(isJunkLine("Modify Cookie Preferences Accept All Cookies")).toBe(true);
    expect(isJunkLine("Writes clean, scalable web applications.")).toBe(false);
    // Consent-tooling roles stay intact: no notice-word, no drop.
    expect(isJunkLine("Experience with cookie consent banners")).toBe(false);
  });
});

describe("dropJunkLines", () => {
  it("strips junk and collapses consecutive repeats", () => {
    const real = "Designs and develops in-house software systems. ".repeat(10);
    const text = [
      "We use cookies to improve your experience. Accept All Cookies",
      "Professionals Skilled Craft Students",
      "Professionals Skilled Craft Students",
      "Opens in a new tab.",
      "Opens in a new tab.",
      real,
      "$(document).ready(function() {",
    ].join("\n");
    const out = dropJunkLines(text);
    expect(out).not.toContain("cookies");
    expect(out).not.toContain("Opens in a new tab");
    expect(out).not.toContain("$(document)");
    expect(out).toContain("Professionals Skilled Craft Students");
    expect(out.match(/Professionals Skilled Craft Students/g)).toHaveLength(1);
    expect(out).toContain("in-house software");
  });

  it("keeps junk from inflating a candidate past the threshold", () => {
    const thin = "Short role blurb. ";
    const junk = "Opens in a new tab.\n".repeat(30);
    expect(pickDescription("Fallback title", [{ source: "main", text: thin + junk }])).toBe(
      "Fallback title",
    );
  });
});

describe("pickDescription on short postings", () => {
  it("keeps a posting of a few lines", () => {
    const text = "We need a junior developer in Springfield. Email your resume to jobs@acme.test.";
    expect(pickDescription("Junior Developer", [{ source: "main", text }])).toBe(text);
  });
});

function signals(s: Partial<PostingSignals>): PostingSignals {
  return {
    hasJobData: false,
    labels: [],
    url: "https://example.com/",
    title: "",
    description: "",
    ...s,
  };
}

describe("postingSignals", () => {
  const isPosting = (s: Partial<PostingSignals>): boolean => postingSignals(signals(s)).isPosting;

  it("trusts the page's own job data", () => {
    expect(postingSignals(signals({ hasJobData: true }))).toEqual({
      isPosting: true,
      reasons: ["job data"],
    });
  });

  it("finds postings however short they are", () => {
    const short = "Junior dev wanted.";
    expect(
      isPosting({ title: "Junior Developer", labels: ["Apply now"], description: short }),
    ).toBe(true);
    expect(isPosting({ title: "Junior Developer", url: "https://acme.test/careers/42" })).toBe(
      true,
    );
    expect(
      isPosting({
        title: "Junior Developer",
        description:
          "We are looking for a developer in Springfield. Send your resume to a@acme.test.",
      }),
    ).toBe(true);
  });

  it("finds postings under the addresses job sites really use", () => {
    for (const url of [
      "https://www.acme.test/careers-software-engineer",
      "https://job-boards.greenhouse.io/reddit/jobs/1",
      "https://jobs.lever.co/acme/1",
      "https://acme.wd3.myworkdayjobs.com/en-US/External/job/Springfield/Developer_R1",
      "https://ca.indeed.com/viewjob?jk=1",
      "https://www.linkedin.com/jobs/view/1",
      "https://careers.acme.test/1",
    ]) {
      expect(isJobUrl(url)).toBe(true);
      expect(isPosting({ url, title: "Software Engineer" })).toBe(true);
    }
  });

  it("ignores long pages that only talk about jobs", () => {
    const thread = "I am a software engineer and the job market is rough, salary is low. ".repeat(
      80,
    );
    expect(
      isPosting({
        title: "How hard is it to get a job as an engineer?",
        url: "https://forum.example.com/t/how_hard_is_it_to_get_a_job/1",
        labels: ["Reply", "Share"],
        description: thread,
      }),
    ).toBe(false);
    expect(
      isPosting({
        title: "Job search tips for engineers",
        url: "https://example.com/blog/careers/job-search-tips",
        description: thread,
      }),
    ).toBe(false);
  });

  it("ignores Apply controls that aren't about a job", () => {
    for (const label of [
      "Apply filters",
      "Apply coupon",
      "How to apply",
      "Application",
      "Apply changes",
    ])
      expect(isPosting({ title: "Developer guide", labels: [label] })).toBe(false);
    for (const label of [
      "Apply",
      "Easy Apply",
      "Apply for this job",
      "Submit application",
      "APPLY NOW »",
    ])
      expect(isPosting({ title: "Developer", labels: [label] })).toBe(true);
  });

  it("stays quiet on any single sign", () => {
    expect(isPosting({ title: "Careers" })).toBe(false);
    expect(isPosting({ labels: ["Apply now"] })).toBe(false);
    expect(isPosting({ url: "https://example.com/jobs" })).toBe(false);
  });
});

describe("hasJobPosting", () => {
  it("finds JobPosting data in any block, past broken ones", () => {
    const job = JSON.stringify({ "@graph": [{ "@type": ["JobPosting"], title: "Dev" }] });
    expect(hasJobPosting(["{oops", job])).toBe(true);
    expect(hasJobPosting(['{"@type":"Article"}', "null"])).toBe(false);
  });
});

describe("entryForFalsePositive", () => {
  it("stores host+path so dashboard mutes never cover job pages", () => {
    expect(entryForFalsePositive("https://www.brightnetwork.co.uk/dashboard/", "x")).toBe(
      "www.brightnetwork.co.uk/dashboard",
    );
    expect(entryForFalsePositive("https://example.com/", "example.com")).toBe("example.com");
    expect(entryForFalsePositive("https://example.com/jobs/1?x=1", "example.com")).toBe(
      "example.com/jobs/1",
    );
  });
});

describe("pickTitle", () => {
  it("prefers h1 and strips the site suffix", () => {
    expect(pickTitle("Software Developer Student", "", "Software Developer Student | PCL")).toBe(
      "Software Developer Student",
    );
  });

  it("resolves leading-company titles by role word", () => {
    expect(pickTitle("", "", "PCL - Software Developer Student")).toBe(
      "Software Developer Student",
    );
  });

  it("keeps titles without separators whole", () => {
    expect(pickTitle("", "", "Senior Backend Engineer (Kafka) at Acme Corp")).toBe(
      "Senior Backend Engineer (Kafka) at Acme Corp",
    );
  });

  it("falls back through og to document title", () => {
    expect(pickTitle("", "Backend Engineer - Acme", "")).toBe("Backend Engineer");
    expect(pickTitle("", "", "")).toBe("");
  });
});

describe("detectTrack", () => {
  it("goes by the title", () => {
    const team = "Work with our analysts. Every analyst relies on you.";
    for (const title of ["Business Systems Analyst", "Programmer Analyst", "IT Support Technician"])
      expect(detectTrack(title, "Work with software engineers and developers.")).toBe("csa");
    for (const title of [
      "Software Developer Student",
      "Data Engineer",
      "Software Engineer, Analyst Tools",
    ])
      expect(detectTrack(title, team)).toBe("swe");
  });

  it("goes by the text when the title names neither", () => {
    expect(detectTrack("Graduate Programme", "You will be an analyst on our service desk.")).toBe(
      "csa",
    );
    expect(detectTrack("Graduate Programme", "Join as a developer; meet analysts.")).toBe("swe");
    expect(detectTrack("", "")).toBe("swe");
  });
});

describe("guessRegion", () => {
  it("reads canadian postings", () => {
    expect(
      guessRegion("https://careers.pcl.com/job/x", "North American HQ in Edmonton, Alberta"),
    ).toBe("ca");
    expect(guessRegion("https://acme.ca/jobs/1", "come work with us")).toBe("ca");
  });

  it("reads us and uk postings", () => {
    expect(guessRegion("https://acme.com/j", "Austin, Texas office")).toBe("us");
    expect(guessRegion("https://acme.co.uk/j", "come work with us")).toBe("uk");
    expect(guessRegion("https://acme.com/j", "London office, hybrid")).toBe("uk");
  });

  it("reads state, province and currency short forms", () => {
    const url = "https://acme.com/j";
    expect(guessRegion(url, "Office in San Jose, CA")).toBe("us");
    expect(guessRegion(url, "Moose Jaw, SK, CA")).toBe("ca");
    expect(guessRegion(url, "London, Ontario")).toBe("ca");
    expect(guessRegion(url, "Pays £30,000 a year")).toBe("uk");
    expect(guessRegion(url, "Join us in the office")).toBe("");
  });

  it("uses a job board's country site only when the text is silent", () => {
    expect(guessRegion("https://uk.indeed.com/viewjob", "remote")).toBe("uk");
    expect(guessRegion("https://ca.linkedin.com/jobs/view/1", "Austin, Texas")).toBe("us");
  });

  it("abstains on ties and silence", () => {
    expect(guessRegion("https://acme.com/j", "remote-first, work anywhere")).toBe("");
    expect(guessRegion("https://acme.com/j", "Toronto or London")).toBe("");
    expect(guessRegion("not a url", "")).toBe("");
  });
});

describe("posting line breaks", () => {
  it("keeps paragraphs and bullets apart", () => {
    const text = "The Position\n\n\n  We are   hiring. \n\n- Build tools\n- Share\n- Test them\n";
    expect(dropJunkLines(text)).toBe(
      "The Position\n\nWe are hiring.\n\n- Build tools\n- Test them",
    );
  });

  it("still recognises postings saved with their lines run together", () => {
    expect(samePostingText("Data & AI\n\nTechnology\n- Build", "Data & AITechnologyBuild")).toBe(
      true,
    );
  });
});

describe("companyFromPage", () => {
  const url = "https://example.com/jobs/1";
  const org = { "@type": "JobPosting", hiringOrganization: { name: 'Acme "Labs" Inc.' } };

  it("reads the employer from JobPosting data, wherever it nests", () => {
    for (const data of [org, [org], { "@graph": [{ "@type": "WebSite" }, org] }]) {
      expect(companyFromPage(["{broken", JSON.stringify(data)], "", url)).toBe("Acme Labs Inc.");
    }
  });

  it("reads LinkedIn's tab title on a job, and nowhere else", () => {
    const title = "Engineer | Acme | LinkedIn";
    expect(companyFromPage([], title, "https://www.linkedin.com/jobs/view/1")).toBe("Acme");
    expect(companyFromPage([], title, "https://www.linkedin.com/feed/")).toBe("");
    expect(companyFromPage([], title, url)).toBe("");
  });
});

describe("countryFromPage", () => {
  const job = (extra: object): string[] => [JSON.stringify({ "@type": "JobPosting", ...extra })];
  const at = (addressCountry: unknown): object => ({ address: { addressCountry } });

  it("reads the job's address, however the country is written", () => {
    expect(countryFromPage(job({ jobLocation: at("CA") }))).toBe("ca");
    expect(countryFromPage(job({ jobLocation: [at({ name: "United States" })] }))).toBe("us");
    expect(countryFromPage(job({ jobLocation: [at("GB"), at("United Kingdom")] }))).toBe("uk");
    const remote = { applicantLocationRequirements: { "@type": "Country", name: "Canada" } };
    expect(countryFromPage(job(remote))).toBe("ca");
  });

  it("leaves several countries, others and none to the text", () => {
    expect(countryFromPage(job({ jobLocation: [at("CA"), at("US")] }))).toBe("");
    expect(countryFromPage(job({ jobLocation: at("Germany") }))).toBe("");
    expect(countryFromPage(job({}))).toBe("");
  });
});

describe("respellCompany", () => {
  it("spells the URL's guess the way the page does", () => {
    const names = ["Anova Exploration Corp.", "Junior Engineer", "Anova Exploration"];
    expect(respellCompany("anovaexploration", names)).toBe("Anova Exploration");
    expect(respellCompany("acme", ["Acme Careers"])).toBe("Acme");
    expect(respellCompany("acme", ["Other"])).toBe("Acme");
    expect(respellCompany("", ["LinkedIn"])).toBe("");
  });
});
