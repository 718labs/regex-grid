# Regex Grid

Test a regular expression, read it in plain English, then watch the engine backtrack.

Part of the 718labs Grid family (DP Grid, Algo Grid, Design Grid, Behavioral Grid).
Static site, vanilla JS, zero external requests — everything runs locally.

## Features

- **Tester** — pattern + flag toggles (`g i m s u y`), multi-line test string, live
  highlighting with capture groups colored distinctly and a group legend, match list
  (index, length, groups, named groups), replacement preview with `$1` / `$<name>` support.
- **Plain-English breakdown** — a real recursive-descent parser tokenizes the pattern and
  explains every token: anchors, classes (ranges, negation), greedy/lazy quantifiers,
  capturing / non-capturing / named groups, alternation, lookahead/behind, escapes,
  backreferences. Hover or tap a chip to highlight the corresponding slice of the pattern.
  Exotic constructs are labeled "advanced" instead of crashing.
- **Backtracking animation** — a deliberately naive backtracking engine (literals, `.`,
  classes, `\d\w\s` and negations, `* + ? {n,m}` greedy and lazy, anchors, alternation,
  groups) records every try / advance / backtrack step. Play, pause, scrub, step.
  Includes a catastrophic-backtracking demo: `(a+)+$` against `aaaaaaaaaaaab` takes
  ~74,000 engine steps where `a+$` takes ~430. Lookarounds and backreferences are
  explained but not animated; the engine says so rather than faking it.
- **Cheat sheet** — searchable syntax reference; "Try it" loads each example into the tester.
- **Common patterns** — email, URL, phone, ISO date, hex color, IPv4, slug, password
  shape, hashtag, 24h time — each with what the parts do and an honest list of limits.
- **Share links** — pattern, flags, text, and replacement encoded in the URL hash.

## Files

- `index.html`, `style.css`, `app.js`, `favicon.svg` — the whole site.
- Parser and engine are exported from `app.js` for node tests (`module.exports` guard).

## Deploy

GitHub Pages from `main` / root at https://718labs.github.io/regex-grid/.
Note: favicon is SVG-only — add PNG data-URI icons at deploy for Safari, matching sibling sites.
