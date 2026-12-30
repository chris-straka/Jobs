# Job applications

One folder per application. One tailored, one-page resume per application,
compiled from a shared bullet library so you edit facts in one place.

## Setup (once)

```bash
brew install typst
chrome-job-app-tracker/packages/cli/install.sh   # compiles ja to ~/.local/bin
```

`ja --help` lists everything; one command, subcommands below.

## Every application

Use the [hiring manager's checklist](templates/resume-checklist.md) when
choosing projects and editing bullets. The tracker reads it for both initial
drafts and rewrites. Keep personal preferences in `content/tailoring.md`.
For a letter, use the [cover letter checklist](templates/cover-letter-checklist.md)
alongside the employer's application instructions.

```bash
# 1. paste the job URL; it prompts for the rest, then for the description
#    (paste it, Ctrl-D). Company is guessed from the URL.
ja add https://example.com/jobs/quality-engineer-123

# 2. tailor it (in your editor, with Claude Code or Codex):
claude "tailor applications/2026-09-02_example-co_quality-engineer to job.md"

# 3. compile + verify it's still one page:
ja build applications/2026-09-02_example-co_quality-engineer

# Optional. Read the private guide or refresh guides for older applications.
ja prep applications/2026-09-02_example-co_quality-engineer
ja prep --all

# List projects. Use an ID from that list to change future selections.
ja projects --json
ja projects PROJECT_ID exclude
ja projects PROJECT_ID include

# later: check the tracker, move status (csv + job.md together)
ja list
ja status applications/2026-09-02_example-co_quality-engineer applied
```

`typst watch --root . applications/<dir>/resume.typ` gives a live preview while
you edit.

## Where things live

- `content/` — every bullet you've ever written, with stable ids. Fix a typo
  here and it's fixed in every future resume.
- `content/defaults.yml` — the projects each track starts with. Edit this when
  your *default* pitch changes, not for one posting.
- `templates/lib.typ` — the renderer. The personal PDF prints the clickable
  GitHub profile from `content/profile.yml` once in the contact line.
  Keep project headings free of links. The shared copy omits the header.
- `applications/` — the archive. `job.md` is the posting verbatim, `chris-straka-resume.pdf`
  is exactly what you sent. Each successful application build writes a private
  `interview-prep.md` beside it. Keep your own notes in `notes.md`.
- `generic/` — the general resume. `generic/build.sh` builds it for Canada, the
  US, and the UK, and in French and German from `content/i18n/`.
- `applications.csv` — the tracker. `ja list` shows it with pdf + status checks;
  `ja status` moves an application (csv + job.md together).
- `chrome-job-app-tracker/` — optional click-to-capture companion (MV3 extension
  + local Bun server). Same folders out the other end; see its README.
- `docs/` — source material only (project write-ups, course notes, job-board
  lists). Never compiled into a resume; background reading for tailoring.

Compiled PDFs stay local on purpose: they're the record of what you actually
sent. They live in `applications/`, which is git-ignored (see Privacy
below), so they never leave this machine. The one exception is the public
progress page (`ja share`), which gets company, role, region, stage, dates, and
a copy of each resume you applied with, without its header.

## Privacy — do not weaken .gitignore

This repo is safe to publish only because `.gitignore` keeps the private
paths untracked: `applications/`, `applications.csv`, `content/`, `generic/`, `docs/`,
`.agents/`. They live on this machine, not in git going forward. Do not
delete those lines: pushing without them would publish job postings,
resumes, and employment history. (History was scrubbed of these paths;
a local `backup/pre-scrub` branch keeps the originals and must never
be pushed.)
