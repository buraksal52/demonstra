# Mon — Mascot specification v1.0.0

Status: approved visual direction; front SVG is a manually traced implementation candidate, not a pixel-identical source vector. `reference/approved-character-sheet.png` is the canonical visual reference. Once the SVG is visually approved, freeze it as the runtime master.

## Identity
- Name: Mon. Cute, mischievous, curious explorer; not hostile.
- Preserve the approved dark, compact silhouette, two pointed horns, side spikes, short limbs, expressive white eyes, two small fangs and cream diamond emblem. No lime horns or new silhouette.
- Primary body: Monad Blue #200052 (exact source token). Accent #836EF9, energy #C5F54A, cream #F8F5EC, ink #181818. No gradients in runtime asset.
- Do not regenerate Mon for each screen. Import the same versioned asset. Never redraw or recolor without explicit approval.
- The reference contains raster-rendered colors; exact implementation colors come from tokens.json.

## Runtime
Use assets/mon-front.svg. Scale proportionally, no cropping or distortion. Transparent background. Use descriptive alt text where meaningful; decorative instances use empty alt.

## Motion contract (planned, except idle CSS sample)
| State | Trigger | Motion |
|---|---|---|
| idle | waiting | subtle breathing, repeat |
| hungry | awaiting scan funding | small belly gesture |
| feeding | payment confirmed | consume MON once |
| ready | prerequisites met | short anticipation |
| deploy | scan accepted | hop once |
| exploring | scan running | look around |
| discovery | actual finding event | brief reaction once |
| confused | traversal blocked | head tilt |
| victory | scan completed | celebrate once |
| error | scan failed | concerned face |
| exhausted | session ended | rest |

Backend events are authoritative. No simulated progress, payment, findings or completion. Respect prefers-reduced-motion. Do not loop feeding or victory to imply repeated events. Each pose and expression needs an approved asset before production use; the reference sheet is not a rig or an animation file.

## Versioning
Keep this folder in the repository (e.g. brand/mon/v1/). Verify SHA256SUMS before use. Change geometry/colors only by creating a reviewed new version. Retain the original reference unchanged.

## Codex instruction
Read docs/MASCOT.md and tokens.json. Reuse assets/mon-front.svg verbatim; do not generate a replacement or modify the silhouette, proportions, palette or emblem. Implement only requested UI states. For missing pose assets use the approved neutral asset with accurate status text. Never fake a backend state. Preserve asset hashes unless an explicitly approved new mascot version is requested.

## Motion implementation v1.1.0
The neutral front SVG is unchanged and still awaits visual approval. Four CSS motions now exist: idle (3.2s loop), feeding (1.8s once, separate MON coin), exploring (2s loop), victory (1.2s once). These are whole-character transform prototypes, not articulated facial or limb animation. Use `.mon-stage[data-state]`, `.mon-figure` and optional `.mon-coin` as shown in preview.html. For production set the state only from actual backend events. Deduplicate confirmed payment and completion events by stable event ID in the application. The preview intentionally permits replay and has no backend. Use `still` to stop motion. Respect reduced-motion. No random motion, remote dependencies or regenerated art. Other states remain unimplemented.
