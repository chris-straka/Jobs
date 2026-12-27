import { describe, expect, it } from "bun:test";
import {
  APPLY_TEXT,
  detectTrack,
  companyFromPage,
  countryFromPage,
  dropJunkLines,
  guessRegion,
  isOwnSite,
  isEasyApply,
  isJunkLine,
  pickDescription,
  pickTitle,
  postingSignals,
  withoutMoreJobs,
  type PostingSignals,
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
});

describe("pickDescription", () => {});

describe("isJunkLine", () => {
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

  it("stays quiet on any single sign", () => {
    expect(isPosting({ title: "Careers" })).toBe(false);
    expect(isPosting({ labels: ["Apply now"] })).toBe(false);
    expect(isPosting({ url: "https://example.com/jobs" })).toBe(false);
  });
});

describe("pickTitle", () => {
  it("prefers h1 and strips the site suffix", () => {
    expect(pickTitle("Software Developer Student", "", "Software Developer Student | PCL")).toBe(
      "Software Developer Student",
    );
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
});

describe("companyFromPage", () => {
  const url = "https://example.com/jobs/1";
  const org = { "@type": "JobPosting", hiringOrganization: { name: 'Acme "Labs" Inc.' } };

  it("reads the employer from JobPosting data, wherever it nests", () => {
    for (const data of [org, [org], { "@graph": [{ "@type": "WebSite" }, org] }]) {
      expect(companyFromPage(["{broken", JSON.stringify(data)], "", url)).toBe("Acme Labs Inc.");
    }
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
});

describe("isOwnSite", () => {
  it("knows an employer's site from a job board's", () => {
    expect(isOwnSite("https://anovaexploration.com/careers", "Anova Exploration Corp.")).toBe(true);
    expect(isOwnSite("https://careers.bp.co.uk/1", "BP plc")).toBe(true);
    expect(isOwnSite("https://helloprima.com/jobs", "Prima")).toBe(true);
    expect(isOwnSite("https://brightnetwork.co.uk/graduate-jobs/prima/1", "Prima")).toBe(false);
    expect(isOwnSite("https://jobs.lever.co/acme/1", "Acme")).toBe(false);
    expect(isOwnSite("https://acme.wd3.myworkdayjobs.com/1", "Acme")).toBe(false);
  });
});

describe("isEasyApply", () => {
  it("takes only jobs applied for on the board itself", () => {
    expect(isEasyApply("Easy Apply", "Easy Apply to this job")).toBe(true);
    expect(isEasyApply("Apply with Indeed", "")).toBe(true);
    expect(isEasyApply("Apply", "Apply on company website")).toBe(false);
    expect(isEasyApply("Apply on company site", "")).toBe(false);
    expect(isEasyApply("Easy Apply", "Easy Apply filter.")).toBe(false);
  });
});

describe("withoutMoreJobs", () => {
  it("cuts LinkedIn's list of other jobs, not a sentence that mentions them", () => {
    expect(withoutMoreJobs("Build tools.\nMore jobs to come.\n\nMore jobs\nChef")).toBe(
      "Build tools.\nMore jobs to come.",
    );
  });
});
