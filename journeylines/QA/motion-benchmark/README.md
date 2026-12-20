# WP5.1 – Cinematic motion benchmark

**Scope:** establish a repeatable camera and video motion baseline before changing the cinematic director. No change to ordinary playback, map styles, transport assets, trip data, routes, or production deployment. The tiny renderer instrumentation is available only with both `capture=1` and `motionBenchmark=1`.

## Three independent measurements

1. **Camera plan:** exact time samples from our existing scene/history code and Scenic Earth lens adjustment, at 60 Hz. Records center, zoom, pitch, bearing, geographic rate, Mercator center-motion proxy, acceleration, jerk, phase, peak frames, and direct boundary discontinuities. The proxy is computed using flat Mercator scale at midpoint zoom; it does **not** include globe projection, perspective, actor framing, texture or real render deadlines.
2. **Rendered video:** FFmpeg/libvidstab local image displacement, robust similarity-field fit, outlier rejection, spatial coverage, conservative cut/edit masking, and normalized apparent translation/scale/rotation rates. Low-confidence frames are **excluded and counted**; they are not treated as stationary. Acceleration and jerk amplify estimator noise. An edited promotional montage is a behavior reference, not a camera-pose oracle. No proprietary assets/code are retained or distributed.
3. **Browser capture:** uses GlobeHoppers' opt-in render callback after each deterministic seek. Writes the actual rendered video, requested/observed timestamps, tile readiness, planned/observed camera pose, and separate real-time MapLibre render callback statistics. Render callbacks are not hardware display presents. Headless software GPU performance is not a device FPS result.

Do not directly compare camera-plan proxy values to video estimates. Compare video against video using matched route, duration, viewport, map appearance and camera constraints. A reference montage of multiple routes cannot establish numerical parity. Do not infer a proprietary engine, physical geographic speed or camera algorithm from the video.

## Reproduce locally

From repository root:

```bash
cd journeylines
npm ci
npm run test:motion
npm run test:cinematic
npm run benchmark:motion -- --out benchmark-output/plan \
  --baseline QA/motion-benchmark/camera-plan-baseline.json

# Python 3.12, NumPy 2.2.6, FFmpeg/ffprobe including vidstabdetect:
python -m pip install numpy==2.2.6
python scripts/motion-benchmark/test_video.py
python scripts/motion-benchmark/analyze_video.py \
  --apk "/absolute/path/to/Mult.dev+Travel+Map+Animations_3.1.0_APKPure.apk" \
  --out benchmark-output/reference --cut-threshold 5 \
  --exclude 4.75:5.25 --exclude 9.75:10.25 --exclude 14.75:15.25 \
  --exclude 19.75:20.25 --exclude 24.75:25.25 --exclude 29.75:30.25 \
  --exclude 34.75:35.25 --exclude 39.75:40.25 --exclude 44.75:45.25 \
  --exclude 49.75:50.25 --exclude 54.75:55.25
```

The exclusions conservatively mask approximate five-second montage transition neighborhoods observed in the embedded promo. They are analyst-selected intervals, not known camera cut times. Scene detection can additionally flag cut candidates; it can miss cuts/fades or flag fast motion. Each remaining uninterrupted analysis span has separate coverage and statistics.

For actual MapLibre capture, install Playwright separately (no production dependency), start the dev server, then run:

```bash
npm install --no-save --package-lock=false playwright@1.56.1
npx playwright install chromium
npm run dev
```

In a second terminal from `journeylines`:

```bash
node --test scripts/motion-benchmark/test_capture.mjs
node scripts/capture-cinematic-motion.mjs --out benchmark-output/browser \
  --start 4 --seconds 4 --fps 30 --size 720 --preset local --live-seconds 5
python scripts/motion-benchmark/analyze_video.py \
  --video benchmark-output/browser/globehoppers-motion.mp4 \
  --out benchmark-output/video --cut-threshold 5
```

Use `--history` to capture the real chronological history and `--start` in seconds to select a relevant leg, or `--preset scenic` for the normal detailed appearance; the default eight-stop/local demo is offline and repeatable. Private history footage must stay local and is not uploaded by the CI job. Use `--chromium-path` for a local Chromium installation. The capture script refuses builds without the benchmark hook. Check `tilesReadyFrames` and errors before interpreting footage; rerun with more `--tile-wait-ms` if needed. The deterministic clip's encoded FPS is chosen by the caller, not measured FPS.

For a valid side-by-side comparison, create matched continuous clips from your own reference recordings and GlobeHoppers capture, analyze both with the same `--fps`, resolution/aspect and cut threshold, then:

```bash
python scripts/motion-benchmark/analyze_video.py \
  --compare benchmark-output/reference/video-motion.json benchmark-output/video/video-motion.json \
  --out benchmark-output/comparison
```

This produces descriptive P95 differences and coverage, **not** a similarity pass/fail score. Keep unmatched montage/global numbers separate. No app APK or extracted video is checked into Git. The analyzer extracts only the specified demonstration member into a bounded temporary directory, never executes the APK, and deletes the copy.

## Committed baseline

- `camera-plan-baseline.json`: eight deterministic fixtures sampled from the pre-WP5.1 planner. CSVs and full reports generated on demand. Surface fixtures are illustrative hand-authored geometry for stress tests, not provider-reviewed routes; no user trip data is modified.
- `reference-motion-baseline.json`: aggregate numeric measurements from the user-supplied 60 s reference montage, with SHA-256 fingerprints and analysis settings. No footage or extracted application code.
- `RESULTS.md`: findings and verification status.

## WP5.2 engineering targets

- Maintain exact deterministic seek and the ±25° north-facing limit.
- Preserve camera position/zoom/pitch/bearing continuity across all seam tests.
- Reduce the high short-duration bearing speed of shared-city bridges by planning boundary headings together; measure the rate, not just the total angle.
- Compare motion within the same scenario/phase and preserve reviewed route geometry.
- Investigate large surface-corridor acceleration peaks and long-route apparent pan speed separately from runtime frame deadlines.
- Do not define a global visual acceptance threshold until matched, continuous reference recordings and actual GlobeHoppers capture are available.

A non-deploy CI workflow runs the full regression suite, unit benchmarks, a synthetic-canvas capture harness test and actual local-tiles Chromium capture. The reference APK is deliberately not required for CI.
