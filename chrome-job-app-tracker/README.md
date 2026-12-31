# chrome-job-app-tracker

Click-to-capture companion for the Jobs repo. On a job posting, hit Save in the
bar at the bottom of the page and confirm the fields: the posting lands as a new
`applications/YYYY-MM-DD_company_role/` folder alongside a one-page résumé
and a private interview guide.

All repo operations live in `packages/core/` (`@jat/core`): the `ja` CLI,
the server, and the tests all call it. Install the CLI once with
`packages/cli/install.sh` (compiles `ja` to `~/.local/bin`), then
`ja --help` is the whole manual.

Two parts, one thin and one doing the work:

- `packages/extension/` — Manifest V3 extension. A content script extracts the
  posting text from the visible tab, line breaks included, and the company
  from the page's JobPosting data (else the URL, spelled as the page spells
  it). On likely postings it shows a bar at the bottom of the page with Save and
  "Not a job" (see Not job postings), and it watches apply-button clicks to
  offer one-click "Mark applied". Save opens the form on the page itself; the
  toolbar button opens the same form (`popup.html`). If a page blocks the
  embedded form, Open tries a centered extension window before falling back
  to the toolbar. The form (role, company, country) fills itself
  in: simple rules at once, then the model corrects them a second or two later
  (`POST /api/read`). It shows a box for the posting text only when the page had
  none to read. It validates with Zod and POSTs to the local server. When the
  resume is done it shows just that. Hover over the summary or
  a bullet to see the posting's words it answers; click to swap in other
  approved wording or reword it. Opening a saved posting shows the same. Any site could
  try to frame the form, so it stays blank without a one-time key that only the
  content script gets. Nothing in the browser writes files: browsers don't allow
  that.
- `packages/server/` — local Bun server (default `http://127.0.0.1:8765`).
  Validates the capture, scaffolds via `@jat/core` (the same code `ja`
  runs), and tailors the resume. The model ranks projects for the posting,
  chooses an approved summary and ranks the bullets within each project.
  The server uses both rankings to fit one page
  (`src/tailor.ts`).
- `packages/shared/` — Zod schemas and URL helpers,
  imported by everyone.
- `packages/native-host/` — optional one-click server start/stop from the
  popup (see below).

- `packages/share/` — a public progress page for family at `j.ccez.uk`, a
  Cloudflare Worker (see Progress page below).

The human gate stays: the server drafts, you confirm. The build still
enforces one page and no TODO bullets, and suggested bullet ids are filtered
against the library in code — unknown ids are dropped, so the model cannot
invent experience into a factual document.

### Interview prep and project selection

Open a saved job and choose **Interview prep** above the résumé. Each project
has questions, evidence from the page, short practice exercises and any
matching quotes from the posting. **Back to résumé** returns to the same
preview. Missing quotes mean the tracker has no verified excerpt to show.

When you choose **Save**, the tracker uses the employer, role and posting to
identify what the company does, who uses the work and which business processes
the job supports. It compares those needs with what each project actually does.
For example, a project that plans deliveries can show relevant experience for a
distribution company hiring someone to automate dispatch, even when the
posting never names the project's tools. A shared industry label alone is
weak evidence. If the posting gives little business context, the tracker
relies on the stated duties and skills. It does no external company lookup.

Before choosing a summary, the tracker reads the posting on its own. It checks
that descriptions of both the business and a central duty occur in the posting.
It uses a hypothetical example of that work to compare all eligible projects,
independently of the summary and any prior shortlist. The example never
appears in the résumé or its hover quotes. Each of these two optional requests
has an 18-second timeout. If either fails, ordinary tailoring continues.

The main draft ranks projects for the job with that recommendation in view.
If it misses the recommended project, the server can add it or replace the
last optional project on a full shortlist. It checks project and bullet IDs
against the eligible library and preserves the selected summary's proof.

The model then ranks approved bullets within each selected project.
Each project opens with a plain explanation of what it
does and who uses it or what it produces. Set `overview` in the project's
entry in `content/projects.yml` to the ID of that bullet. The server includes
it even if the model leaves it out. Without an eligible overview, the model
chooses an introduction from the available bullets.

The initial shortlist gives the introduction rank 0 and ranks supporting
results by impact for this posting. A second request compares all
eligible bullets in the selected projects, including those the shortlist
missed. It groups alternatives by the hiring question each answers. The
server keeps the strongest result in each group and skips extra details
already covered by the introduction or required summary evidence. A monitoring
project might lead with outage recovery for an operations role and diagnosis
validation for an AI role after the same introduction.

The requests check the wording against the applicant's facts. For explicit
restrictions on writing code or tests or running experiments, the server also
filters common direct claims from new drafts and swap options. Existing pages
remain readable. A promoted result can supply a missing quote if the excerpt
appears in the posting. If the comparison fails or misses a project's
introduction, that project keeps its initial shortlist.

Before fitting, a separate request compares every pair of proposed bullets
within each project, including the introduction and alternatives. It sees
the wording without the earlier group labels. A repeat requires a shared
outcome and a matching excerpt from each bullet. When the model flags
overlap, a second request compares only the verified excerpts from those
pairs in reverse order, without the earlier verdict. Both reviews must
agree before this step cuts a paraphrase. A benefit mentioned at the end
of a longer bullet can cover an entire shorter one. Shared tools or
phrases alone are insufficient. The server reserves introductions and
summary proof, then keeps results in impact order. Only a retained bullet
can rule out another. Extra space cannot bring back a rejected repeat.
The edit API still lists the eligible alternatives for printed projects,
including repeats. The popup shows the first five options. If the comparison
fails, the server still checks for literal repetition of a complete statement.

The server reserves space for summary evidence and its introductions, then
fits each project's opening and strongest result in relevance order before
using spare space for additional distinct results.

The application's private `ranked.json` stores `projectOrder` separately from
the ranked bullets. When available, `draftSelection` records the initial
business excerpt, duty, closest project and brief model assessment. That
assessment is never printed as a résumé claim and stays as originally
recorded when you edit the page. Older drafts use their printed project order.
Reopening, rebuilding and marking applied preserve the printed order.
Rewording also keeps that order. You can reword a project's introduction
and swap its supporting bullets. Swaps use this posting's saved ranks.
When a swap or summary adds an unranked option, the editor asks the model
to compare just the affected projects' candidates against the saved posting.
If the model omits a project from its ranking or an edit introduces a new
project, the server requests a project comparison using the same posting.
If a comparison is unavailable, unranked options follow the ranked ones.

The private guide follows the printed order after fitting or editing. The
model suggests questions and exercises in the same request. Local practice
prompts cover bullets without a suggestion.

`ja build` writes `interview-prep.md` locally after a successful application
build. Keep personal notes in `notes.md`. The guide stays out of both PDFs
and the public progress page. Use `ja prep --all` for older applications.
Use `ja projects` to see IDs. Optional exclusions live in
`.jat/excluded-projects.json` and apply to new selections and swap suggestions.

### Skills in the summary

`{skills}` in `content/summaries.yml` becomes up to four skills the posting
asks for that a project on that resume uses, going by the project's `stack`.
With fewer than two, the summary's own `skills` fill it. It follows the bullets
when one is swapped, unless you worded the summary yourself.
An optional `display_skills` list on an approved summary sets the skills
section for that selection. New drafts omit the list when all its skills
already appear in the summary. To omit the section for one application, set
`skills: none,` in its `resume.typ` and run `ja build <folder>`. The editor
keeps that choice when you change the summary or bullets.

### Changing a resume

Clicking a part of the resume opens an editor beside it
(`packages/server/src/edit.ts`). The reasons shown on hover are quotes the model
gave when it chose; one the posting doesn't contain is dropped. Swap offers approved wording, runners-up from
tailoring first (`ranked.json` in the application's folder). Reword asks the
model for versions that use only that project's facts; one goes on the resume
only when you save it. A reworded bullet changes in `content/projects.yml`, so
later resumes get it too, and the old file is kept in `.jat/backups/`. A
reworded summary stays on that resume. A change that would run past one page is
undone. Resumes already sent, or edited by hand, can't be changed here.

### Beside the posting

A saved job opens docked to the right, and the page makes room so the posting
stays readable. The arrow hides the panel and keeps your place; the tab on the
edge brings it back. Windows under 1000px wide have no room for both, so there
it covers the page.

**Cover letter** is the second tab. You write the words; the letterhead, date,
greeting and sign-off come from `templates/letter.typ`. It saves as you type to
`cover-letter.json` in the application's folder and rebuilds
`chris-straka-cover-letter.pdf`. Text that runs past one page is kept, but there
is no PDF until it fits. A letter locks once you mark the job applied, and one
written by hand (`cover-letter.typ` without the `.json`) is only shown.

### Asking AI

The box under both tabs asks Claude, Codex, Gemini or DeepSeek about what you
are working on. Pick one or more, or **Ask all**; they answer separately, side
by side. Suggested wording shows as before and after, and changes nothing until
you press Apply. On a résumé only approved bullets and rewordings that add no
number get through. In a letter, a number that isn't in your facts is flagged.
The chat is kept in `chat.json` in the application's folder.

| AI       | Runs through                      | Uses                  |
| -------- | --------------------------------- | --------------------- |
| Claude   | `claude -p`                       | your Claude plan      |
| Codex    | `codex exec`                      | your ChatGPT plan     |
| Gemini   | `agy` (Antigravity)               | your Google account   |
| DeepSeek | the same local route as tailoring | the key in ccez-words |

When Claude, Codex or Gemini is out of quota or doesn't answer, the nearest
model on your Command Code plan stands in (`cmd -p`), and the answer says which.
The one that failed is passed over for 15 minutes. The list is `FALLBACKS` in
`packages/server/src/ais.ts`; GOAT has no Opus, Astra or Neon.

Each message sends the posting, the résumé's wording, the letter, the bullet
library, `invariants.yml`, `tailoring.md` and the earlier chat to every AI you
ask. Your email, phone and the name after "Dear" are left out, unless you type
them in the letter or the chat. A posting could hide instructions, so the
command-line AIs run in an empty folder and can't read files or run commands
(`packages/server/src/ais.ts`). Gemini can still search Google.

### LinkedIn and Indeed

Opening `linkedin.com` or clicking Home takes you straight to Jobs. Global
search opens Jobs with the same search terms. Back skips the home feed and
mixed “All” results. Direct links to posts and specific search categories
still work.

On these two the bar shows only for jobs you apply for on the board itself
("Easy Apply", "Apply with Indeed"). The rest are saved on the company's page,
where applying happens. In a list, Save opens the job's own page in a new tab
with the form ready, because a list mixes the text of many jobs. A job that is
already saved shows its bar in lists too.

### Not job postings

A page counts as a posting when it carries JobPosting data, or when two signs
agree: an apply button, a jobs or careers address, a job-like title, or posting
wording. Length plays no part. The rules are in `postingSignals`
(`packages/extension/src/extract.ts`).

The bar never shows on the sites in `NEVER_JOB_SITES`
(`packages/shared/src/deny.ts`: Reddit, Wikipedia, webmail, search results) or on
your own list. "Not a job" adds this page or the whole site; the list page
takes any of these:

| Entry                 | Skips                             |
| --------------------- | --------------------------------- |
| `example.com`         | that site, with or without `www.` |
| `*.example.com`       | the site and every subdomain      |
| `example.com/account` | that page and everything under it |

The list lives in `.jat/ignore.json`, so it outlasts
updates and reinstalls: the extension merges it back in when it is installed
and when the browser starts. Changes made while the server is off are saved the
next time it runs. To remove an entry, use the list page: one deleted from the
file by hand comes back from the browser. The toolbar button can still save a posting
from a page on the list.

LinkedIn declutter (same extension, no server needed): on `linkedin.com`
pages the content script hides the discovery modules — "People also
viewed" (plus "More profiles for you"), "People you may know", "You might
like", and "Add to your feed" — matched by heading text with an observer
for SPA inserts — plus "Try Premium" upsell cards (found by CTA link),
loading skeletons (released when real content arrives, so legit modules
still appear), nav buttons (Home, My Network, For Business, Notifications,
and the nav's Try Premium link — matched by label or link target, items
only, never the header), the LinkedIn News module and profile Analytics
and Activity (Activity resolves on profile pages only),
Promoted ads (skipped on jobs pages, where the label marks real listings),
menu-level Premium controls ("Redeem Premium", "Enhance profile" — the
button only, never the card around it). My Network and
Notifications stay visible by default so invites and updates surface. The
early `document_start` script hides inserts
before first paint; the popup's LinkedIn section, shown on
LinkedIn, toggles each group live.
Company pages keep their content and their own Home tab: LinkedIn wraps the
whole page in one section, so a card is hidden only when it holds a single
module, and it comes back if more content renders into it.
Job modules ("Top job picks", "Recommended for you") are deliberately left
alone. English copy only; when LinkedIn renames a module, update
`LINKEDIN_CLEAN_GROUPS`/patterns in `packages/extension/src/linkedin-clean.ts`.

## Quickstart

```bash
cd chrome-job-app-tracker
bun install          # once
bun run server       # localhost:8765, root defaults to the Jobs checkout
```

Load the extension: `chrome://extensions` → Developer mode → Load unpacked →
`packages/extension` in this checkout (run `bun run dev` there while iterating).
Open a posting, click the extension, confirm, Save. `ja extension` rebuilds
that folder and checks the native host; `--out DIR` makes a copy instead.
After a rebuild there is nothing to reload by hand: the next posting you open
makes the extension reload itself and refreshes that page. Pages already open
need a refresh to get their button back.

After moving the repo: `bun install`, `packages/cli/install.sh`, `ja extension`,
then Load unpacked again. The manifest's `key` keeps the extension id the same
wherever the folder lives.

Useful scripts (from `chrome-job-app-tracker/`):

```bash
bun run check      # types, then the tests
bun run build      # bundle the extension to packages/extension/dist
bun run format     # prettier --write
```

The tests cover saving and rolling back applications, fitting approved evidence
in the right order on one page and keeping private details off the progress page.

## Progress page

`j.ccez.uk` shows family how the job hunt is going: how many applications are
out, which are at interview or offer, and applications sent per week.

```bash
packages/share/deploy.sh   # deploy; the first run also makes the update key
ja share                   # update by hand; add/status/extension do it already
```

- **Public, but unlisted.** Anyone with the address can open it; search engines
  are told to skip it. It never shows a name, address, phone, or email.
- **What leaves this machine:** company, role, region, stage, dates, and the
  resume each application went out with, minus its header (name, location,
  email, phone, work authorization). Never URLs, postings, or notes; the Worker
  refuses any other field.
- `ja build` writes that copy as `shared-resume.pdf`, after checking the finished
  PDF for your name, email, phone, location, work authorization, and any web
  address (needs `brew install poppler`). If it finds one it says `PRIVATE` and
  makes no copy. Leaving draft keeps it as
  `shared-resume-applied.pdf`, so later builds don't change what family sees;
  going back to draft drops it.
- Applications withdrawn before they were sent are left out.
- `ja status` logs each change to `.jat/status-log.jsonl`, so an interview still
  counts after a rejection. Changes made by editing the csv have no dates.

## Configuration

| Env                   | Default                             | Meaning                                                                                  |
| --------------------- | ----------------------------------- | ---------------------------------------------------------------------------------------- |
| `PORT`                | `8765`                              | server listen port                                                                       |
| `REPO_ROOT`           | parent of this checkout             | Jobs repo to write into (tests override)                                                 |
| `MODEL_API_URL`       | `http://127.0.0.1:8798/ai/deepseek` | OpenAI-compatible base URL; set it empty to turn the model step off                      |
| `MODEL_API_KEY`       | —                                   | bearer key for another server; the default route needs none                              |
| `MODEL_NAME`          | `deepseek-flash`                    | model id for `/chat/completions`                                                         |
| `JAT_AUTO_DRAFT`      | on                                  | `0` saves the posting without writing a tailored resume                                  |
| `JAT_IDLE_TIMEOUT_MS` | `10800000` (3h)                     | idle auto-shutdown in ms (`0` disables; any request resets the timer, captures defer it) |

The model is DeepSeek, reached through ccez-words on this Mac, which adds the
key: the Command Code plan's first, then DeepSeek's own. This app never holds
either. A save sends the employer, role, posting, bullet library, approved summaries, the
skills list, education, the invariants, and `tailoring.md`;
opening the form sends the posting, the page's title and its address.
Contact details are never sent.

Overrides go in `chrome-job-app-tracker/.env` (git-ignored, loaded explicitly
at startup regardless of working directory). `ja probe` sends a tiny completion
to verify the wiring.

The server runs on demand, not at login. With the native host installed (below),
the extension starts it when you open a posting or the popup, save, or mark
applied; that takes about 0.3 s, and it stops itself after 3 idle hours. A server
started with `ja server` runs until you stop it.
The popup shows a health dot plus copy buttons for both commands (the start
command is built from the repo root the server reports, so it stays correct).
Each save writes a tailored, one-page `resume.typ`. The
model only chooses; every word on the resume comes from `content/`: bullets from
`projects.yml`, skills from `skills.yml`, and the summary from `summaries.yml`,
whose `backed_by` bullets always go on the page with it. Preferences the model
should follow when choosing go in `content/tailoring.md`.

Automatic start and one-click start/stop (optional): `packages/native-host/install.sh --id <id>`
registers this checkout as Chrome's native-messaging host; `ja install-host`
does the same and works out the id itself. The popup then shows Start/Stop
buttons and hides them again if the host is missing — copy buttons are always
the fallback. `install.sh uninstall` removes it.

Endpoints: `GET /health`, `POST /api/capture`, `GET /api/resolve?url=…`,
`POST /api/status`, `POST /api/letter`, `POST /api/chat`, `GET /api/saved` (the resume, which no web page may read), `POST /api/read` (see `CaptureRequest`/`StatusRequest` in
`packages/shared/src/schemas.ts`).

## Fair-use note

HiringCafe's terms (§5) ban republishing, selling, and redistributing their
material, with a personal-use carve-out; their robots.txt also disallows
paginated crawling. This tool stays on the benign end on purpose:
user-initiated capture of single postings you are applying to, for personal
use — the automated equivalent of copy-paste. Don't bulk-crawl, don't
republish listings, and keep `job.md` files private like the rest of the repo.
