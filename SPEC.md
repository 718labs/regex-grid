# Regex Grid — SPEC

Live: https://718labs.github.io/regex-grid/

## Purpose / audience
Regex tester that explains itself: test a pattern, read it in plain English, watch the engine backtrack. Audience: developers learning or debugging regular expressions.

## Feature set (as built)
- Tester: pattern + flag toggles (`g i m s u y`), multi-line test string, live highlighting with capture groups colored distinctly + group legend, match list (index, length, groups, named groups), replacement preview with `$1` / `$<name>`.
- Plain-English breakdown: recursive-descent parser explains every token (anchors, classes, greedy/lazy quantifiers, groups, alternation, lookahead/behind, escapes, backreferences); hover/tap a chip highlights the pattern slice; exotic constructs labeled "advanced" instead of crashing.
- Backtracking animation: deliberately naive engine (literals, `.`, classes, `\d\w\s` + negations, `* + ? {n,m}` greedy/lazy, anchors, alternation, groups) records every try/advance/backtrack step; play/pause/scrub/step. Catastrophic demo: `(a+)+$` ~74,000 steps vs `a+$` ~430. Lookarounds/backreferences explained but not animated, and the engine says so.
- Cheat sheet: searchable syntax reference, "Try it" loads examples into the tester.
- Common patterns: email, URL, phone, ISO date, hex color, IPv4, slug, password shape, hashtag, 24h time — with what parts do and honest limits.
- Share links: pattern/flags/text/replacement encoded in URL hash. No server state.

## Design / UX rules (718labs family)
- Responsive, modern, clean design; phone-first.
- Dark Grid family look where applicable; PNG favicon/apple-touch-icon (Safari ignores SVG-only favicons).
- No horizontal scrolling for code/content on a 360px phone; short code lines (<=41 chars) where code is shown.
- Content voice: plain, specific, no AI tells. Banned: "wearing a costume", "wearing [x]'s clothes", "in disguise" and that cute-metaphor family; verbal tics ("here's the thing", "the whole ___", "sit with that"); em-dash overuse; antithesis as a default move.

## Tech constraints
- Static site, vanilla JS, no build step, zero external requests.
- Deploy: GitHub Pages from `main` root under 718labs; relative paths only.
- Asset cache-busting: `index.html` loads `style.css` and `app.js` with a shared `?v=YYYYMMDD-<short-sha>` query (currently `?v=20261223-09665d3`). **Bump that version in `index.html` whenever `style.css` or `app.js` changes**, so browsers never serve stale CSS/JS.

## Monetization stance
Free tool. No paid layer planned; part of Grid-suite distribution.

## Tests
Parser and engine exported from `app.js` for node tests (`module.exports` guard).

## Open / next
- PNG favicon treatment for Safari.
