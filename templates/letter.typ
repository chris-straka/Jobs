// The cover letter's page. The words come from the application's private
// cover-letter.json, which the tracker writes; this file holds only layout.

#let profile = yaml("../content/profile.yml")

// The words arrive as plain strings, which Typst prints with straight quotes.
#let curly(s) = (
  s
    .replace(regex("(^|[\s(\[])\""), m => m.captures.at(0) + "“")
    .replace("\"", "”")
    .replace(regex("(^|[\s(\[“])'"), m => m.captures.at(0) + "‘")
    .replace("'", "’")
)

#let letter(data) = {
  set document(title: profile.name + " - Cover Letter - " + data.company, author: profile.name)
  set page(paper: "us-letter", margin: (x: 1in, y: 0.95in))
  set text(
    font: ("Charter", "Georgia", "Libertinus Serif", "New Computer Modern"),
    size: 11pt,
    lang: "en",
    hyphenate: false,
  )
  set par(leading: 0.50em, spacing: 1.15em, justify: false)

  align(center)[
    #text(size: 19pt, weight: "bold", profile.name)
    #v(4pt, weak: true)
    #text(size: 10.5pt)[
      #profile.locations.at(data.region) | #link("mailto:" + profile.email, profile.email)
      | #link("https://" + profile.github, text(fill: rgb("#183f60"), profile.github))
      | #profile.phone
    ]
  ]
  v(5pt)
  line(length: 100%, stroke: 0.6pt)
  v(14pt)

  par(data.date)
  par[#data.to \ #data.company]
  par[Dear #data.to,]
  for p in data.body.split(regex("\n\s*\n")) {
    par(curly(p.trim()).split("\n").map(l => [#l]).join(linebreak()))
  }
  par[Sincerely,]
  v(16pt)
  profile.name
}
