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
  <img src="docs/media/live-desktop.png" alt="ChamberVoice Live desktop preview with sample data: a blue voice orb, a spoken transcript, call controls, and a session sidebar" width="100%">
</p>

<p align="center">
  <img src="docs/media/live-mobile.png" alt="ChamberVoice Live phone preview with sample data: the voice orb, transcript, and thumb-reachable call controls" width="320">
</p>

<p align="center">
  <sub><strong>Preview with sample data.</strong> Rendered offline from the checked-in <code>live/index.html</code>, <code>live/styles.css</code>, and <code>live/orb.ts</code>. Not a live account or a real call.</sub>
</p>

## Try it by voice

- "What are my sessions doing?"
- "Which session needs me?"
- "The migration session is blocked — what are the options?"
- "Apply it to staging and approve the permission."
- "Start a worktree for the flaky audio test and tell me when it is green."

## How it works

ChamberVoice has three parts:

- **`panel/`** is the OpenChamber extension panel. It holds settings and requests a single-use link to the call window.
- **`live/`** is the phone-first voice window. It runs on a routable origin because a sandboxed extension iframe cannot get microphone access. It streams microphone audio to the service and plays the model's voice.
- **`service/`** is the host-run supervisor. It connects to the Gemini Live API and to OpenChamber's host API, runs tool calls against sessions, and reports transcripts and cost.

The service is declared in `package.json` with `runtime: "host"`, so OpenChamber starts it from the extension manifest. There is no separate daemon to launch.

## Requirements

- **OpenChamber 1.22 or newer.** The extension manifest declares `openchamber >=1.22.0`; a current release is recommended. The host runtime must provide Node.js 22.13 or newer.
- **A Gemini API key with Live API access.** The extension defaults to `models/gemini-3.8-live`; set a model and voice your key can use.
- **Node.js 22.13 or newer and npm**, to build. The host service imports `node:sqlite`, which Node 20 does not provide.
- **A browser with microphone support.** The voice window needs an HTTPS origin (or `localhost` during local development).
- **Optional:** the GitHub Task Board extension, for the task-board tools.

## Build

```bash
npm ci
npm run build
npm run typecheck
```

`npm run build` produces the four shipped bundles: `panel/main.js`, `live/main.js`, `live/worklet.js`, and `service/main.js`. They are checked in, so after `npm ci` you can install and run without rebuilding; rebuild after changing any TypeScript source. The host service keeps `ws` external, so keep `node_modules` in the checkout you install.

## Install and run

1. Build the checkout with the commands above.
2. In OpenChamber, choose **Add extension from a folder** and select the absolute path of this checkout. The installer registers that path, so keep the folder in place. `package.json` carries the OpenChamber manifest.
3. Open the **ChamberVoice** panel. OpenChamber starts the host service from the manifest.
4. Add the Gemini API key in the panel's settings, or use the **Google Gemini** integration exposed by the extension.
5. Add the service settings described in [Service settings](#service-settings) below.
6. Click **Open Voice Window** in the panel and allow microphone access.

The voice link carries a single-use token and is valid for one window at a time. Keep the origin behind HTTPS; do not expose the live listener port directly to the public internet.

### Service settings

Put `guest-storage/chambervoice.json` in the directory the service resolves as its data directory. On a normal desktop install that is `~/.openchamber/guest-storage/chambervoice.json`; in a `/workspace` container the service may use `/workspace/.openchamber-data/guest-storage/chambervoice.json` instead. Merge these keys into the existing object rather than replacing other settings:

```json
{
  "live_origin": "https://voice.test",
  "host_password": "your-password"
}
```

- `live_origin` is the public HTTPS origin that fronts the live listener (default port `3009`); replace `voice.test` with your origin. Give the origin only; the service appends `/live`. For a trial on the same machine, `"live_origin": "http://localhost:3009"` works because browsers treat localhost as a secure origin. A phone needs a routable HTTPS origin.
- `host_password` is the OpenChamber UI password; replace `your-password`. The service uses it to call OpenChamber's local API for sessions and tools. If OpenChamber is not at `http://127.0.0.1:3000`, also set `host_origin` to its URL.
- Set `live_port` as a string, such as `"3009"`, only if the listener uses a non-default port.

The service checks `OPENCHAMBER_DATA_DIR`, then a `.openchamber-data` folder in its working directory (the extension folder), then `/workspace/.openchamber-data`, then `~/.openchamber`. This can differ from OpenChamber's own config directory (for example, `~/.config/openchamber` on Linux). The service reads these values at startup, so reload the extension or restart OpenChamber after editing the file.

## Data and cost

- Microphone audio and the conversation context, including session details and messages returned by tools, are sent to Google's Gemini Live API at `generativelanguage.googleapis.com`. Google's terms and data policies apply. Do not point it at sessions whose contents you would not share with Google.
- The extension can read OpenChamber session data and act on it within the capabilities declared in the manifest: `sessions`, `prompt`, and `files`. It can create sessions, send prompts, answer questions, and approve or deny permissions when you ask it to.
- Spoken transcript text, tool arguments, and service events are written to a local rotating log at `logs/chambervoice/chambervoice.log` under the service's data directory (1 MB per file, 5 files). Raw audio chunks are replaced with size markers in that log.
- Settings, including the Gemini API key, `host_password`, and `live_origin`, are stored in local guest storage files. Keep those files private and out of version control.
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
| [`test/`](test/) | Internal Node test suite for the service, protocol, and UI contracts |

## Status and license

This repository snapshot describes package version `1.1.0`. No published release, package, or license file is present. Add a license before redistributing.

ChamberVoice is built for [OpenChamber](https://github.com/openchamber/openchamber).
