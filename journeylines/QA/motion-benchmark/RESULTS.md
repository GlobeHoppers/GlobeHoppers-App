# WP5.1 baseline results

Baseline source: GlobeHoppers main commit `c60e21bd962d299e3eace18abb3eb8df184a134a`, sampled without changing the existing camera planner. The APK demo is analyzed as a 60-second promotional montage; no extracted media is committed.

## Camera plan — 60 Hz, 720 px viewport, Scenic Earth lens

| Fixture | Seconds | Samples | P95 pan proxy (widths/s) | P95 acceleration proxy (widths/s²) | Peak bearing rate (°/s) |
|---|---:|---:|---:|---:|---:|
| San Diego → Los Angeles | 12.475 | 749 | 0.082 | 0.105 | 9.665 |
| San Diego → Chicago | 13.873 | 833 | 0.511 | 0.829 | 7.512 |
| Miami → Key West stress corridor | 13.431 | 806 | 0.369 | 0.451 | 22.875 |
| Miami → Nassau stress corridor | 14.062 | 844 | 0.425 | 0.264 | 10.446 |
| New York → London | 14.647 | 879 | 1.082 | 1.561 | 6.686 |
| Prague → Vienna → Budapest stress corridor | 20.918 | 1256 | 0.949 | 0.820 | 18.239 |
| Dateline crossing | 12.517 | 752 | 0.085 | 0.108 | 9.578 |
| Consecutive San Diego round trips | 50.080 | 3005 | 0.625 | 0.967 | **135.450** |

The proxy is not actual rendered screen motion. All eight fixtures preserve the north-facing constraint and direct boundary continuity under the seam tests.

**Key result:** shared-home bridge bearing velocity peaks at 135.450°/s at 30.733 s, despite no bearing discontinuity at the seam and a ±25° absolute heading limit. A very short, otherwise continuous directional change can look like a snap. Fix the boundary headings and angular-rate profile in WP5.2 rather than reverting the existing same-city zoom continuity.

Other findings: peak baseline intro zoom rate is 3.848 zoom units/s; the transatlantic pan proxy peaks at 1.357 widths/s; the rail stress corridor produces 7.592 widths/s² peak proxy acceleration. These are diagnostics, not failed acceptance thresholds.

## Reference video — apparent image motion

- 720 × 720, 30 fps, 60 seconds; 1,800 sampled frames.
- 480 × 480 analysis resolution; 30 Hz; 5% scene-score threshold; approximate montage edits excluded.
- 1,353 / 1,800 frames accepted (75.17%); remainder flagged as initial/cut/manual exclusion or insufficient consensus/coverage.
- Two independent analyzer executions produced byte-identical JSON and CSV in this environment.

| Metric | P50 | P95 |
|---|---:|---:|
| Apparent pan (image widths/s) | 0.358 | 1.142 |
| Apparent scale change (log2 scale/s) | 0.502 | 2.446 |
| Apparent rotation (°/s) | 5.053 | 26.434 |
| Apparent translational acceleration (widths/s²) | 0.764 | 3.399 |
| Apparent translational jerk (widths/s³) | 21.458 | 105.711 |

Full per-span stats and confidence diagnostics are in `reference-motion-baseline.json`. The estimate is a similarity field from block displacements; it cannot identify true camera angles/zoom, hardware dropped frames, or the renderer algorithm. These montage results are **not** numerically comparable to the camera-plan table above.

## Verification on development executor

- PASS: four motion-plan tests, including known motions/units, dateline wrapping, intentional seam discontinuity, deterministic sampling and all eight real planner fixtures.
- PASS: 48 existing cinematic scene, local Earth, imagery and exhibition tests = 52 Node tests total.
- PASS: four Python video tests, including known translation/rotation/scale with outliers, low-coverage rejection, FFmpeg synthetic known translation, cut masking and incompatible-report rejection.
- PASS: reference analysis repeated byte-identically (single-threaded libvidstab).
- BLOCKED locally: Chromium wrapper points at a missing browser binary; Playwright's bundled browser is also unavailable. The synthetic browser capture harness and real MapLibre capture are implemented, but not asserted passing locally. Full history regression needs the repo's 10 MB routeDetails snapshot, which the file connector could not materialize.
- The non-deploy GitHub Actions workflow runs those outstanding tests against a full checkout with installed Chromium. No production merge/deployment is part of WP5.1.
