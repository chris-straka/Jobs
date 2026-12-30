// ============================================================================
// Resume renderer. Reads the master content library and renders a selection.
//
// Paths below are relative to THIS file, so they resolve no matter which
// application folder imports it. Compile with --root pointing at the repo
// root (bin/build.sh does this for you).
// ============================================================================

#let db-profile = yaml("../content/profile.yml")
#let db-education = yaml("../content/education.yml")
#let db-projects = yaml("../content/projects.yml")
#let db-skills = yaml("../content/skills.yml")
#let db-defaults = yaml("../content/defaults.yml")

// ---- lookups (fail loudly on a bad id rather than silently dropping) -------

#let find-project(id) = {
  let hits = db-projects.projects.filter(p => p.id == id)
  if hits.len() == 0 {
    panic("Unknown project id: '" + id + "'. See content/projects.yml.")
  }
  hits.first()
}

#let find-bullet(proj, bid) = {
  let hits = proj.bullets.filter(b => b.id == bid)
  if hits.len() == 0 {
    panic("Unknown bullet '" + bid + "' in project '" + proj.id + "'.")
  }
  hits.first().text
}

// Text for a resume in another language: content/i18n/<lang>.yml, same ids.
#let load-translation(lang) = {
  if lang == "en" { none } else { yaml("../content/i18n/" + lang + ".yml") }
}

// `ja build` also compiles a copy with `--input shared=1` for the public
// progress page: no header and no name in the PDF's metadata.
#let shared = sys.inputs.at("shared", default: "") == "1"

// Invisible marks around each part. `typst query <file> "<fit>"` reads where
// they landed, so tailoring can tell how many lines a part took and how much
// of the page is left. They print nothing and move nothing.
#let mark(part, edge) = context [#metadata((
  part: part,
  edge: edge,
  page: here().page(),
  y: here().position().y.pt(),
))<fit>]

#let marked(part, body) = [#mark(part, "start")#body#mark(part, "end")]

// GitHub links are optional: `github` in profile.yml, `repo` on a project.
// A project whose `context` is written as content brings its own link.
// The shared copy carries no name, and these addresses have it in them.
#let github = if shared { none } else { db-profile.at("github", default: none) }

// Keep links legible on paper as well as clickable in the PDF.
#let address(url) = link("https://" + url, text(fill: rgb("#183f60"), url))

// ---- main renderer --------------------------------------------------------
//
// DENSITY KNOBS: when a resume spills onto page 2, turn these down before you
// start cutting content. In rough order of what to try first:
//   leading (0.40; was 0.45 until the swe starter spilled), bullet-gap,
//   section-gap, font-size (12 -> 11)
// Below 10pt font or 0.6in margin it starts to look cramped; cut a bullet
// instead.

#let resume(
  track: "swe",
  region: "ca", 
  summary: auto, // auto = default for track; or pass a tailored string
  skills: auto, // auto = default for track; or pass an array of lines
  projects: auto,
  lang: "en", // "fr" and "de" read content/i18n/<lang>.yml
  paper: "us-letter",
  font-size: 12pt,
  leading: 0.40em,
  section-gap: 17pt,
  bullet-gap: 6pt,
  project-gap: 13pt,
  margin: 1in,
  name-size: 19pt,
  font: ("Charter", "Georgia", "Libertinus Serif", "New Computer Modern"),
) = {
  let tr = load-translation(lang)
  let labels = if tr != none { tr.labels } else {
    (
      resume: "Resume",
      summary: "Summary",
      education: "Education",
      skills: "Technical Skills",
      projects: "Technical Systems Projects",
    )
  }
  set document(
    title: if shared { labels.resume } else { db-profile.name + " - " + labels.resume },
    author: if shared { () } else { db-profile.name },
  )
  set page(paper: paper, margin: margin)
  set text(font: font, size: font-size, lang: lang)
  set par(leading: leading, justify: false)
  set block(spacing: 0pt)
  // tight: false so the gap BETWEEN bullets is larger than the gap between
  // wrapped lines within one bullet — otherwise multi-line bullets blur together.
  set list(marker: [•], indent: 0pt, body-indent: 6pt, spacing: bullet-gap, tight: false)

  let small = font-size - 0.5pt

  let section(title) = {
    v(section-gap, weak: true)
    text(size: small, weight: "bold")[#upper(title)]
    v(3.5pt, weak: true)
    line(length: 100%, stroke: 0.6pt)
    v(6.5pt, weak: true)
  }

  // ---- header ----
  if not shared {
    let contact = [
      #if tr != none { tr.location } else {
        db-profile.locations.at(region, default: db-profile.locations.us)
      }
      | #link("mailto:" + db-profile.email)[#db-profile.email]
      #if github != none [| #address(github)]
      | #db-profile.phone
    ]
    let auth = if tr != none { tr.at("work_auth", default: none) } else {
      db-profile.work_auth.at(region, default: none)
    }
    align(center, text(size: name-size, weight: "bold")[#db-profile.name])
    v(4pt, weak: true)
    // Shrink a long contact line to fit, so the phone number never wraps.
    layout(space => {
      let wide = measure(text(size: small, contact)).width
      set text(size: small * calc.min(1, space.width / wide * 0.995))
      align(center, contact)
      if auth != none {
        v(2pt, weak: true)
        align(center, auth)
      }
    })
    v(4pt, weak: true)
  }

  // ---- summary ----
  let summary-text = if summary != auto { summary } else if tr != none {
    tr.summaries.at(track)
  } else { db-profile.summaries.at(track) }
  if summary-text != none and summary-text != "" {
    section(labels.summary)
    // A block of its own, so its marks land on its edges as a bullet's do.
    block(width: 100%, marked("summary", summary-text))
  }

  // ---- education ----
  section(labels.education)
  for e in if tr != none { tr.education } else { db-education.entries } {
    block(width: 100%, below: 3.5pt)[
      #text(weight: "bold")[#e.degree] | #e.school #h(1fr) #e.date
    ]
  }

  // ---- skills ----
  let skill-lines = if skills == auto { db-skills.at(track) } else { skills }
  if skill-lines != none and skill-lines.len() > 0 {
    section(labels.skills)
    for sl in skill-lines {
      block(width: 100%, below: 2.5pt)[#sl]
    }
  }

  // ---- projects ----
  let project-sel = if projects == auto { db-defaults.at(track, default: ()) } else { projects }
  if project-sel.len() > 0 {
    section(labels.projects)
    for (i, sel) in project-sel.enumerate() {
      let p = find-project(sel.id)
      let words = if tr != none { tr.projects.at(sel.id) } else { p }
      let title = sel.at("label", default: words.name)
      let ctx = sel.at("context", default: words.at("context", default: none))
      let repo = if github != none and type(ctx) != content { p.at("repo", default: none) }
      let stack = sel.at("stack", default: none) // pass "" to hide, string to override

      if i > 0 { v(project-gap, weak: true) }

      block(width: 100%, below: 5.5pt)[
        #mark(sel.id, "start")
        #text(weight: "bold")[#title]
        #if stack == none and p.stack != "" [ #text(size: small)[| #p.stack] ]
        #if stack != none and stack != "" [ #text(size: small)[| #stack] ]
        #if ctx != none and ctx != "" [ #text(size: small)[| #ctx] ]
        #if repo != none {
          linebreak()
          text(size: calc.max(10pt, font-size - 1pt), address(github + "/" + repo))
        }
        #mark(sel.id, "end")
      ]

      list(..sel.bullets.map(b => {
        let english = find-bullet(p, b) // also checks the id
        marked(sel.id + ":" + b, if tr != none { words.bullets.at(b) } else { english })
      }))
    }
  }

  // ---- how much page is left ----
  context [#metadata((
    part: "page",
    page: here().page(),
    y: here().position().y.pt(),
    top: margin.pt(),
    bottom: page.height.pt() - margin.pt(),
    height: page.height.pt(),
    side: margin.pt() / page.width.pt(),
    line: (measure[A \ A].height - measure[A].height).pt(),
  ))<fit>]
}
