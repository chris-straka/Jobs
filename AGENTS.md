# Job applications repo

Chris Straka. One tailored resume per application, compiled from a shared
bullet library with Typst.

Two tracks: **swe** (software engineer) and **csa** (computer systems analyst).
Three regions: **us** (TN visa), **ca**, **uk** (Youth Mobility Scheme).
Region only controls the location and work-authorization lines in the header.

## Layout

```
content/         master bullet library — single source of truth,
                 including defaults.yml (each track's starting projects)
templates/       lib.typ — the résumé's layout; letter.typ — the cover letter's
applications/    YYYY-MM-DD_company_role/ — job.md, resume.typ, chris-straka-resume.pdf, notes.md
generic/         the general resume, not tied to a posting; edit resume.typ,
                 then generic/build.sh makes one PDF per region: ca, us, uk,
                 and fr, de translated from content/i18n/<lang>.yml (same ids;
                 change it with the English bullet)
applications.csv tracker
chrome-job-app-tracker/  the tooling: ja CLI + @jat/core (the one
                 implementation of add/build/list/status), local server,
                 MV3 extension, native-messaging host, and the public progress
                 page at j.ccez.uk (packages/share)
```

One implementation: `@jat/core` (add/build/list/status). The `ja` CLI,
the server, and the tests all call it — never reimplement an operation,
never shell out to a duplicate.

## Commands

```bash
ja add https://posting            # prompts for the rest
ja build applications/2026-09-02_company_role   # one
ja build                                        # everything
ja projects --json                              # projects available for tailoring
ja prep <folder>                                # refresh the private study guide
ja list                                         # tracker + drift check
ja status <folder> applied                      # csv + job.md together
ja share                                        # update the public progress page
typst watch --root . applications/<dir>/resume.typ  # live preview while editing
```

`--root .` (from the repo root) is **required** — resume.typ reaches up into
`templates/` and `content/`, and Typst refuses to read above its root without it.

## The main task: tailoring a resume to a posting

When asked to tailor an application:

1. Read `job.md` in that folder. It's the posting, verbatim.
2. Edit **only** that folder's `resume.typ`. Never edit `content/defaults.yml`
   (it's the starting point for every future application) and never edit
   `content/*.yml` just to fit one posting.
3. Three levers, in order of leverage:
   - `summary:` — override it to fit the posting. This is the highest-value
     edit; the default is generic. See "Writing resume wording" below.
   - `skills:` — override with the same skills reordered so the posting's stack
     comes first.
   - `projects:` — defaults to the track's list in `content/defaults.yml`.
     First compare eligible projects against the posting's main responsibilities
     and required skills. List the most relevant project first in `resume.typ`.
     When changing a tracker draft, keep its private `ranked.json` projectOrder
     in sync with that choice. Start each project with its
     eligible `overview` from `content/projects.yml`. This bullet explains what
     the project does and who uses it or what it produces. Rank the remaining
     bullets by impact for this employer. Ignore library order and prior
     applications. Cut secondary details first and keep the introduction.
   - Write `.NET` without a version. Name the version only when the posting does,
     and use the one the project runs on.
4. Run `ja build <dir>`. It fails if the PDF is more than one page.
5. Report which bullets you swapped in and why.

## Writing a cover letter

Use the [cover letter checklist](templates/cover-letter-checklist.md).
The tracker's Cover letter tab keeps the words in `cover-letter.json` and builds
the PDF; edit that file's `body` rather than writing a new `cover-letter.typ`.
Then rebuild it with `typst compile --root . <dir>/cover-letter.typ
<dir>/chris-straka-cover-letter.pdf` and keep it to one page.
Check the actual posting and the facts behind each example. Keep application
materials and drafts private.

## Writing resume wording

Read [the hiring manager's checklist](templates/resume-checklist.md) before
selecting or rewriting bullets. Write at least three versions and keep the best
one. Open the finished PDF and read just the project titles and first bullets
without the notes or repositories. Fix any project a stranger could not explain.
Tell Chris which evidence is strongest and where its limits are.

**Every line, summary or bullet**

1. **Result, not activity.** It says what changed or what was proved. "Checked",
   "used", "worked on", "helped", "wrote queries" and counts of commits or lines
   say only that time was spent.
2. **So what?** Someone hiring for this job can say why it matters.
3. **Only Chris.** If any applicant could write it, cut it ("clean, scalable
   code", "eager to learn", "supports data reporting").
4. **Plain words.** No jargon from inside a project ("medallion", "twin").
   Read it aloud: if it sounds odd, small, or like boasting, rewrite it.
5. **Meaningful evidence.** Include a number only when the context explains
   its significance. A recovery test can make a stronger case than a row count.
   Avoid misleading comparisons with cached runs or broken baselines.
6. **Survives the follow-up.** Verify claims in the project. Check the code
   path and test assertions behind strong guarantees. Distinguish a test you
   read from one you ran. Put mechanisms, counterexamples and limits in the
   private interview guide.

**Bullets** start with a strong past-tense verb (built, cut, proved, automated,
designed), say what the thing does for someone, and cover one point in at most
two or three printed lines.

Retire a weak or repeated bullet with `retired: true` in `content/projects.yml`
instead of deleting it. New resumes skip it and saved ones still build.

**Summaries** are one to three sentences and under 50 words:

1. Who: open with the role, never a verb or "I". Sentences after it don't start
   with "Built a" either: that is how a bullet sounds.
2. Three or four core skills this job needs.
3. What backs that up about Chris: how much they have built, or what they are used
   to doing, proved by the bullets below. Every sentence describes the person.
   One project's result ("a pipeline that matched…") belongs in its bullet.
   Keep it formal: "experienced in", not "used to". One idea per sentence, not
   a string of "and"s. Leave out the degrees: Education is right underneath.
4. The value to this job, shown by which wins were chosen. Use the posting's
   names for skills, but not its sentences, job title, company, or city.

**AI tools.** The engineering is the headline and the tool is a detail inside
it. Name the tool when the posting asks for it. Follow the applicant's
`content/tailoring.md` preferences and exclusions from `ja projects --json`.
Describe results accurately without implying personal authorship of generated
code or tests. Put the strongest relevant project first, even when a different
project supports the summary. No readiness ratings are required.

Approved summaries live in `content/summaries.yml`, and the tracker picks from
them. Prefer one of those; add or change one only with Chris's approval.

Read 2026-12-27: Tech Interview Handbook (resume guide), UT Austin (strong
bullets for technical resumes), Duke Career Hub (summary statements), and
techinterview.org (AI tools on a resume; it cites recruiters without naming
them, so it carries the least weight). They disagree on whether a new grad
needs a summary, so it has to earn its space.

## Hard rules

- **Never invent a bullet.** Every bullet must already exist in
  `content/projects.yml`. If a posting wants something that isn't in the
  library, say so and ask — do not write a plausible-sounding bullet. This is a
  factual document about Chris's actual experience.
- New bullets get added to `content/projects.yml` only when Chris confirms the
  underlying work is real, and they go in with a stable `id`.
- **Never assert the opposite of `content/invariants.yml`.** Hard truths about
  Chris live there. They bind the summary, skills, bullets, and notes equally —
  even when the posting's language invites the opposite. Echo the posting's
  stack, never its biography.
- **Citizenship and work rights** are in `content/invariants.yml` too. Read it
  before answering anything about visas, eligibility, or where Chris can work.
  Keep the details there: this file is public.
- **One page, always.** It's a deliberate constraint, not an accident.
- Bullets are referenced by id, so a typo fix in `content/` propagates to all
  future resumes. Already-compiled PDFs stay frozen — that's intended.
- Drop the work-auth line for Canadian applications (`region: "ca"` does this
  automatically). Keep it for US and UK.

## Fitting one page

Turn these down in the `#resume(...)` call before cutting content:
`leading` (0.45em → 0.40em), `bullet-gap`, `section-gap`, then `font-size`
(12pt → 11pt). Below 10pt font or 0.6in margin it looks cramped — cut a bullet
instead. The default is 12pt with 1in margins, which fills the page at 6–7 bullets.
Adding a bullet means dropping one, or turning the knobs down.

## Content notes

- `content/projects.yml` bullets carry a `track:` hint (`swe` / `csa` / `both`).
  It's a suggestion for selection, not a restriction.
- When adding a project, set `overview` to the ID of its approved introductory
  bullet. Update it if that bullet is retired.
- The summaries in `content/profile.yml` say "Formerly certified..." for lapsed
  certifications. Chris is aware this reads oddly; don't silently change it to
  claim active certification.

## Publishing

This repo is public at github.com/chris-straka/Jobs. When a task is done
and `bun run check` passes, commit and push to `origin/main` without asking —
don't leave work uncommitted for review.

- Push only `main`. Never push `backup/pre-scrub` (it holds pre-scrub
  private data); the remote's push refspec already restricts plain pushes
  to `main`, so don't override it.
- Keep checks few. Add a test only when a bug could lose an application, break
  the one-page or approved-bullets rule, or leak private details.
- Never force-push without asking.
- Never commit anything under the gitignored private paths
  (`applications/`, `applications.csv`, `content/`, `generic/`, `docs/`, `.agents/`,
  `.jat/`, `.env*`). If a task needs history surgery, stop and ask first.
