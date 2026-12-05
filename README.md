# Demonstra

Demonstra is a product specification for an evidence-driven dApp inspection tool. Its goal is to make Web3 friction and observable RPC behaviour understandable to developers, with particular attention to Monad.

## What it should do

A developer submits a public dApp URL. A sandboxed browser explores safe interface controls using a synthetic wallet, collects evidence, and produces a deterministic report with three modules:

- Web2 Readiness: onboarding, terminology, consent, network handling, recovery and feedback.
- RPC Efficiency: request duplication, batching, polling, latency and failures.
- Monad Intelligence: chain identity, endpoints, contract evidence and observable EVM capabilities.

Mon, the mascot, illustrates the investigation and replays recorded actions. The report links findings to evidence and distinguishes missing evidence from a pass.

## Scope and honesty

This document describes requirements, not verified implementation status or a record of when code was developed. Maintain accurate provenance and validation records separately; this specification does not establish eligibility for any event.

No real wallet, signing, broadcasting or funds. No runtime LLM. No overall quality score or unsupported performance claims. Public URL targets only.

## Documentation

- [Development rules](AGENTS.md)
- [Architecture](docs/ARCHITECTURE.md)
- [Product](docs/PRODUCT.md)
- [Measurements](docs/MEASUREMENTS.md)
