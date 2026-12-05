<p align="center"><img src="web/public/apple-touch-icon.png" width="96" alt="Mon, the Demonstra mascot"></p>

<h1 align="center">Demonstra</h1>

<p align="center"><b>An evidence-driven dApp inspector for Monad.</b><br>No runtime LLM. No made-up scores. Every issue points to something that was observed.</p>

<p align="center">Built for <b>Monad Blitz Antalya</b></p>

<p align="center"><a href="https://demonstra.buraklabs.studio"><b>Live demo</b></a> <sub>(temporary: it will be shut down after the hackathon)</sub></p>

![Mon investigating a dApp](docs/media/live-investigation.gif)

## The problem

Web3 apps often lose people before the first transaction: unclear wallet prompts, wrong-network dead ends, silent waiting. Behind the screen they can also repeat the same RPC reads. Teams rarely see either from the outside, and generic "audit scores" do not say what actually happened.

## What Demonstra does

Paste a public dApp URL. Mon, our mascot, takes it from there:

1. A **sandboxed Chromium** opens the page with a **synthetic wallet** (EIP-1193 / EIP-6963). It holds no keys and rejects signing and sending.
2. It tries a limited set of safe controls and records DOM state, wallet requests and RPC traffic.
3. It runs isolated scenarios: wrong network, rejected request, delayed read.
4. **Deterministic rules** turn that evidence into a report with 27 checks.

While it runs you watch periodic screenshots of the page. When it finishes, Mon walks you through the findings.

```mermaid
flowchart LR
  A[dApp URL] --> B[Sandboxed browser<br>+ synthetic wallet]
  B --> C[Evidence<br>DOM · wallet · RPC · screenshots]
  R[Read-only Monad RPC] --> C
  C --> D[Deterministic rules]
  D --> E[Report + findings tour + replay]
```

## What it checks

| Module | Checks | Examples |
|---|---|---|
| **Web2 Readiness** | 9 | Wallet gate before any content, sign-in alternatives, unexplained jargon, wrong-network handling, waiting feedback |
| **RPC Efficiency** | 8 | Duplicate and in-flight duplicate reads, batching, polling, latency, failures |
| **Monad Intelligence** | 10 | Chain identity, public endpoint dependency, block tags, bytecode, proxies, EIP-7702, read-only RPC capabilities |

Definitions and thresholds: [docs/MEASUREMENTS.md](docs/MEASUREMENTS.md).

## Honest by design

Each check ends in one of six states: `PASS`, `ISSUE`, `OBSERVATION`, `UNKNOWN`, `NOT_EVALUATED`, `NOT_APPLICABLE`.

- **Missing evidence is never a pass.** If no signing request was reached, signature transparency is `UNKNOWN`.
- **No evidence, no issue.** Every `ISSUE` links to an entry in the report's evidence registry; otherwise it is withdrawn.
- **Injected scenarios are labelled** and kept apart from what the application did on its own.
- **No overall score** and no promised performance gains.

| Findings tour | Report |
|---|---|
| ![Mon presenting a finding](docs/media/findings.png) | ![Module checks in the report](docs/media/report.png) |

<sub>Screenshots show a public third-party site analysed for demonstration. Demonstra is not affiliated with it.</sub>

## Safety

- Never signs, broadcasts or submits a transaction. No real keys or funds.
- Chromium runs sandboxed; the service runs unprivileged in a read-only container.
- Only public addresses are reachable: private, loopback, link-local and metadata destinations are refused by the egress proxy and a container firewall.
- The Monad RPC endpoint is fixed by the server.
- RPC credentials are masked in reports, events and logs. Text inside screenshots is not redacted.

## Quick start

Requirements: Node.js 24+, Python 3.12.

```bash
npm run setup     # dependencies, Python OCR/CV venv, Chromium, web build
npm start         # http://127.0.0.1:8787
```

```bash
npm run typecheck
npm test
```

### Docker

Set `DEMO_AUTH_PASSWORD` (16+ characters) and `DEMO_PUBLIC_ORIGIN=http://127.0.0.1:8787` in `.env` (see [.env.example](.env.example)), then:

```bash
docker compose -f docker-compose.yml -f docker-compose.local.yml up -d --build
```

Public HTTPS deployment uses `docker-compose.public.yml`; server notes, including the AppArmor profile Ubuntu 24.04 needs, are in [deploy/COOLIFY.md](deploy/COOLIFY.md). Keep authentication on for anything long-lived.

## Tech stack

TypeScript on Node.js 24 · Fastify · SQLite · Playwright Chromium · Python (RapidOCR, OpenCV) · React + Vite · Docker

```text
src/engine        observation and measurement rules
src/pipeline      job run, evidence registry, report
src/security      address validation, egress proxy, redaction
web/src           React interface
test              backend, end-to-end and UI tests
```

## Limitations

- It inspects the page you give it and what a few safe clicks reveal. **It does not crawl a whole site.**
- One analysis at a time, with a 240-second limit.
- Several checks are heuristic. Waiting-feedback results in particular have varied between runs.
- Most checks are covered by tests but have not been manually confirmed on live sites.
- The report layout still scrolls sideways on narrow mobile screens.
- No independent security review has been done.

More detail: [docs/MEASUREMENT-STATUS.md](docs/MEASUREMENT-STATUS.md).

## Team

Ömer Burak ŞAL: buraksal52

Hale Sezin ÖZORMAN: seziyy

## License

[MIT](LICENSE). Bundled fonts (IBM Plex Mono, Space Grotesk) keep their SIL Open Font License; see `web/public/fonts`.
