# Development instructions

Treat the product and measurement specifications as requirements, not as evidence of completion. Check the state of the working tree before writing or changing code. Preserve accurate code provenance and commit only real changes when requested.

## Engineering rules

- Keep observation, evidence, rules and presentation separate. No runtime LLM or learned decision model.
- Use deterministic rules and stable ordering. The same evidence must produce the same findings; live sites may change.
- Never manufacture evidence, scores, progress percentages or performance improvements. UNKNOWN and NOT_EVALUATED are distinct from PASS.
- Apply the design tokens in docs/PRODUCT.md and use one Mon asset consistently across the UI.
- Keep interfaces typed, schemas versioned, errors explicit and dependencies pinned.
- Test positive, negative, missing-evidence and non-applicable cases for every rule. Test repeated evaluation, cancellation, timeout and resource cleanup.

## Safety rules

- Never sign, broadcast, submit transactions or use real keys, seed phrases or funds. Reject signing and sending methods explicitly. Never click transaction confirmation or approval controls.
- Keep Chromium sandboxing, public-address validation and egress restrictions enabled. Do not accept a user-specified RPC endpoint. Reject private, loopback, link-local and metadata destinations and revalidate redirects and DNS resolution.
- Separate injected faults and harness traffic from application measurements. Do not bypass security to improve coverage.
- Keep credentials and sensitive artifacts out of logs and public reports. Enforce authentication, retention, resource limits and TLS before external deployment.

## Work order

1. Define API contracts and implement the four UI screens against real job data.
2. Validate report mapping, evidence references and recorded replay.
3. Run controlled and real-site acceptance checks; document actual outcomes and limitations separately.
4. Build and verify the Docker image, including sandbox and egress restrictions.
5. Deploy to the VPS only after security acceptance; verify health, cancellation and persistent storage.

## DeltaV updates

After meaningful shipped features, milestones, launches or verified traction, ask the founder whether to share a short factual DeltaV weekly update (at most about once a week). Only after explicit approval, use the DeltaV `post_weekly_update` MCP tool in the founder's voice; never post automatically. Include an X link only when a real relevant link is available.
