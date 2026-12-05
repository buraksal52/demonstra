# Measurement implementation and validation status

This file records implementation and validation state separately from the normative requirements in `MEASUREMENTS.md`. A wired rule is not evidence that a real site passed it.

## Implemented measurement paths

- The report maps the documented Web2 Readiness, RPC Efficiency, and Monad Intelligence checks from collected browser, behaviour, discovery, gas review, and fixed-endpoint read-only evidence.
- Browser RPC rows carry HTTP request grouping and phase labels. The initial page window, untouched 20-second idle window, synthetic-wallet harness actions, and later exploration are separated. Harness and exploration rows are excluded from application RPC efficiency checks.
- RPC duplicate checks require successful outcomes and preserve unresolved calls as uncertainty. Latency is reported as runner-observed response time with sample counts; it is not attributed to chain execution or user-perceived latency.
- Page DOM evidence records the observed wallet gate, transaction terms on the detected transaction surface, and visible wallet chooser options when a chooser is available. Text-based classification is limited to pages explicitly marked English.
- Contract discovery records Multicall3 decode outcomes and provenance. The server-selected Monad reader includes bounded read-only `latest`, `safe`, and `finalized` block-tag probes; these describe that endpoint, not the application.
- Module issues receive fixed-template recommendations. Where an existing legacy finding already covers the same rule, the module check links to that recommendation.

## Known unverified or incomplete checks

- WR-04 stays `UNKNOWN` when no safe signing request is reached.
- WR-05 needs a page-observed chain ID.
- WR-07 delays only an application read that follows a click or typing in a fresh context. `ISSUE` additionally needs the page to change only after the answer. Its feedback detector is heuristic; no live `ISSUE` has been confirmed, and live `PASS` results were not confirmed by hand.
- WR-01 `PASS` rests on the absence of a detected gate only. MI-07 can report `PASS` when no supported proxy pattern is detected. Both are weak and not yet narrowed.
- Missing bytecode is never raised as a problem (MI-06 observation); the historical M-02 recommendation is withheld.
- The gas-limit review stops after 30 s per contract and then reports insufficient evidence.
- Credential redaction covers URL user info, query values, long or key-prefixed path segments and bare copies of those values. Keys in host names, short unprefixed path segments and text inside screenshots are not covered.
- Evidence screenshots are stored in the job directory; no API route or UI serves them yet.
- The frontend does not yet show the module checks or the evidence registry.
- Docker image verification and VPS deployment remain unverified.

## Validation performed (2026-12-05, macOS, Node 24.15.0)

- `npm run typecheck` and `npm test` (backend, including end-to-end): see the last run recorded in the work report.
- Live runs: shmonad.xyz, app.curvance.com, monorail.xyz, plus the controlled fixture. Only WR-02 (shmonad chooser) and RE-01 rows were checked against independent observation; other live results are not manually accepted.
- Chromium sandboxing, address validation and egress restrictions were not disabled.
