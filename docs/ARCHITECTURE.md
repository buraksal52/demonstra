# Architecture

Target architecture: Node.js 24+, TypeScript/ES modules, Fastify, SQLite, Playwright Chromium, Python 3.12 OCR/CV worker, React and Vite, Docker. This is a design specification, not a description of verified interfaces.

## Components and flow

```text
React UI -> Fastify API -> Job manager / SQLite -> isolated job worker
  worker -> URL validation / egress proxy -> Chromium
  Chromium -> DOM + OCR/CV + wallet timeline + HTTP RPC observation
  observations -> evidence -> deterministic checks -> findings
  independent read-only Monad RPC -> chain / contract evidence
  recorded safe actions -> replay + screenshots
  report + replay -> API -> UI
  job events -> SQLite -> SSE -> investigation screen
```

The synthetic EIP-1193/EIP-6963 wallet exposes a controlled account and chain state, supports permitted connection and network-switch simulations, and rejects signing and broadcasting. The agent uses bounded discovery, hit-tested actuation and safe click rules. OCR/CV supplements DOM perception; OCR-only evidence cannot establish an issue. Do not follow unsafe controls or submit forms.

## API contract

Target prefix `/api/v1`. Health endpoint `/health`.

| Method | Route | Purpose |
|---|---|---|
| POST | /jobs | Submit URL and optional chain ID/contract hints |
| GET | /jobs | Recent jobs |
| GET | /jobs/:id | Job state |
| POST | /jobs/:id/cancel | Cancel active job |
| GET | /jobs/:id/events | SSE status, stage, progress, action, warning |
| GET | /jobs/:id/report | Structured report |
| GET | /jobs/:id/replay | Recorded action steps |
| GET | /jobs/:id/replay/step-NNN.png | Replay frame |
| GET | /recorded | Explicitly labelled recorded runs |

Hints are not observations. Errors must distinguish invalid input, unavailable artifacts, queue limits, navigation failure, timeout and cancellation. Reconnect SSE with polling fallback; never invent progress.

## Lifecycle and storage

Queued -> running -> completed / failed / timed_out / cancelled. Recover unfinished jobs as server_restarted. Suggested limits: one concurrent job, five queued, 240 seconds per job, 1500 RPC rows, 50 retained jobs, plus disk quota and retention. Kill the job process group on cancellation or timeout. Store internal observations separately from public reports. Evidence records include scenario, kind, source, availability and reference; report checks include ID, status, severity where applicable, details, limitations and evidence refs. Replay steps include actual action, screenshot and normalized bounding box. Version all schemas.

## Deployment and security

Single container initially, persistent volume for SQLite and artifacts, reverse proxy with TLS and authentication. Run Chromium sandboxed as non-root, restrict capabilities, validate all destinations and redirects, enforce egress firewall/proxy and server-chosen read-only Monad RPC endpoint. Deny writes and private-network access; isolate scenarios and exclude blocked traffic from efficiency measurements. Enforce retention, redact sensitive parameters, and do not expose internal observations. Verify native VPS image, resource limits, cancellation, restart recovery and negative egress tests before public access. No claim of complete isolation or security without validation.
