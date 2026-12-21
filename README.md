# Magical Athlete

A browser-based version of the Magical Athlete racing game.

## Run locally

Open **Magical Athlete — aligned to Figma mockups.html** in a modern browser. PixiJS is loaded from the Cloudflare CDN, with jsDelivr as a fallback if the primary CDN is unavailable. The game needs an internet connection when it starts.

## Engine regression tests

The game rules engine is deliberately kept browser-free between the `ENGINE_START` and `ENGINE_END` markers in the HTML file. The tests extract that section and run it with Node's built-in test runner; no third-party test dependencies are required. Coverage includes the draft and four-race racer rotation, all 17 racer abilities, track hazards and special spaces, finish-line interactions, complete race and seeded full-cup stress simulations (including elimination-based survival finishes and winner placement), presentation-event mapping, final standings copy, mobile pointer/viewport handling, reduced-motion behavior, keyboard-accessible racer cards, CDN fallback presence, and a syntax check of the full browser application script.

Requirements: Node.js 20 or newer.

```sh
npm test
```

GitHub Actions runs the same tests on pushes to `main` and `polish/**`, and on pull requests targeting `main`.

## Development notes

- Keep gameplay rules inside the browser-free engine section where practical.
- Keep PixiJS, DOM rendering, audio, and input handling in the presentation section.
- Add regression tests for rule changes before merging them into `main`.
- Authentication, persistence, and online services are intentionally out of scope for the current polish pass.
