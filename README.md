<p align="center">
  <img src="docs/media/hero.png" alt="A voice waveform flows into a glowing blue listening orb on a dark navy background" width="100%">
</p>

# ChamberVoice

**Talk to your OpenChamber coding agents.**

ChamberVoice is an OpenChamber extension that adds a live voice supervisor. Ask what your sessions are doing, hear which one needs you, and unblock it by voice — without switching back to the desktop.

- **Know what is running.** Get a spoken summary of active sessions, their worktrees, and what is waiting.
- **Unblock without the desktop.** Read a blocked agent's question, choose an option or dictate a custom answer, and approve or deny permissions.
- **Start the next task.** Create a session, optionally in an isolated git worktree, from a spoken prompt.
- **Watch spend.** Live token and estimated-cost telemetry, plus a cold standby mode that disconnects Gemini when you step away.

<p align="center">
  <img src="docs/media/live-desktop.png" alt="ChamberVoice Live desktop view: a blue voice orb, a spoken transcript, call controls, and a session sidebar" width="100%">
</p>

<p align="center">
  <img src="docs/media/live-mobile.png" alt="ChamberVoice Live phone view: the voice orb, transcript, and thumb-reachable call controls" width="320">
</p>

<p align="center">
  <sub>Interface previews rendered offline from the checked-in <code>live/index.html</code> and <code>live/styles.css</code>, with sample sessions and transcript. They are illustrations, not screenshots of a live account or a real call.</sub>
</p>

## Try it by voice

- "What are my sessions doing?"
- "Which session needs me?"
- "The docs session is blocked — what are the options?"
- "Choose PNG and approve the permission."
- "Start a worktree for the flaky audio test and tell me when it is green."

## How it works

ChamberVoice has three parts:

- **`panel/`** is the OpenChamber extension panel. It holds settings and mints a single-use link to the call window.
- **`live/`** is the phone-first voice window. It runs on a routable origin because a sandboxed extension iframe cannot get microphone access. It streams microphone audio to the service and plays the model's voice.
- **`service/`** is the host-run supervisor. It connects to the Gemini Live API and to OpenChamber's host API, runs tool calls against sessions, and reports transcripts and cost.

The service is declared in `package.json` with `runtime: "host"`, so OpenChamber starts it from the extension manifest. There is no separate daemon to launch.

## Requirements

- **OpenChamber 1.22 or newer.** The extension manifest declares `openchamber >=1.22.0`.
- **A Gemini API key with Live API access.** The default model is `models/gemini-3.8-live`; the model and voice are configurable in the panel.
- **Node.js 20 or newer and npm**, to build the extension bundles. The service bundle targets Node 20.
- **A browser with microphone support.** The voice window needs an HTTPS origin (or `localhost` during local development).
- **Optional:** the GitHub Task Board extension, for the task-board tools.

## Build

```bash
npm ci
npm run build
npm run typecheck
```

`npm run build` produces the four shipped bundles: `panel/main.js`, `live/main.js`, `live/worklet.js`, and `service/main.js`. They are checked in, so a fresh checkout can run without rebuilding; rebuild after changing any TypeScript source.

## Install and run

1. Build the checkout with the commands above.
2. Install this folder as an extension through OpenChamber's extension installer. `package.json` contains the OpenChamber manifest.
3. Open the **ChamberVoice** panel. OpenChamber starts the host service from the manifest.
4. Add the Gemini API key in the panel's settings, or use the **Google Gemini** integration exposed by the extension.
5. Set the voice-window origin. In `guest-storage/chambervoice.json` under your OpenChamber data directory, add:

   ```json
   { "live_origin": "https://voice.example.com" }
   ```

   Point that origin at the live listener (default port `3009`). For a local trial, `"live_origin": "http://localhost:3009"` works because browsers treat localhost as a secure origin. The service reads this setting at startup.
6. Click **Open Voice Window** in the panel and allow microphone access.

The voice link carries a single-use token and is valid for one window at a time. Keep the origin behind HTTPS; do not expose the live listener port directly to the public internet.

## Data and cost

- Microphone audio is streamed to Google's Gemini Live API at `generativelanguage.googleapis.com`. Google's terms and data policies apply to that audio.
- The extension can read OpenChamber session data and act on it within the capabilities declared in the manifest: `sessions`, `prompt`, and `files`. It can create sessions, send prompts, answer questions, and approve or deny permissions when you ask it to.
- Spoken transcript text and service events are written to a local rotating log at `logs/chambervoice/chambervoice.log` under your OpenChamber data directory (1 MB per file, 5 files). Raw audio chunks are replaced with size markers in that log.
- Cost figures are **local estimates** based on the rate table in `service/cost.ts`. They are not a bill; check current Gemini pricing before relying on them.
- If the optional GitHub Task Board is configured, task operations call `api.github.com`.
- No third-party analytics or tracking is included in this snapshot.

## Project layout

| Path | Purpose |
| --- | --- |
| [`panel/`](panel/) | OpenChamber panel: settings, call setup, transcript, cost display |
| [`live/`](live/) | Standalone voice window: microphone capture, playback, orb, controls |
| [`service/`](service/) | Host service: Gemini Live session, OpenChamber host client, tools, cost, logging |
| [`shared/`](shared/) | Transcript, duration, model, and session-request helpers |
| [`test/`](test/) | Node test suite for the service, protocol, and UI contracts |

## Status and license

This branch is the source snapshot described by this page (package version `1.1.0`). No release artifacts or license file are present in the repository. Add a license before redistributing.

ChamberVoice is built for [OpenChamber](https://github.com/openchamber/openchamber).
