# ChamberVoice Architecture Scratchpad

## 1. Hands-Free Voice Question Answering Protocol

### Problem
When autonomous OpenCode agents in OpenChamber invoke the `question` tool or ask for user decisions, their state transition enters `waiting-question` (or `waiting-permission`). 
Currently, ChamberVoice notifies the developer but tells them to "open OpenChamber on their computer to approve/answer", or misclassifies the session. In a mobile PWA or hands-free setting, the developer cannot teleport to the desktop.

### Target Architecture
1. **Question Inspection API:**
   - Query the host API (`/api/session/:id/message` or session state) for the pending question envelope:
     - `question`: Complete prompt text.
     - `header`: Short label.
     - `options`: List of candidate choices (`label`, `description`).
     - `multiple`: Boolean.
2. **Conversational Voice Delivery:**
   - The voice supervisor proactively presents the blocker:
     *"The auth session is blocked with a question: [question]. The choices are: [option 1] or [option 2]. How should it proceed?"*
3. **Hands-Free Answer Dispatch:**
   - Add tool `answer_session_question(session_id, answer)` (or action on `openchamber`).
   - The tool posts the user's answer directly to the session's prompt queue or question resolution endpoint, unblocking the agent without touching a desktop.

---

## 2. Mobile PWA Background Audio & Screen-Off Lifecycle

### Why Safari Reports "Older Audio Path"
`AudioWorklet.addModule(blobUrl)` fails in WebKit/iOS Safari when loaded from a dynamic Blob URL on certain origins due to CSP and WebKit module isolation. It falls back to `ScriptProcessorNode`, which is throttled when backgrounded.
- **Fix:** Serve `/live/worklet.js` directly as a static JS file from `live-server.ts` with proper MIME type `application/javascript`, allowing mobile Safari to register the `AudioWorkletProcessor` natively.

### Why Screen-Off Kills Audio on iOS
iOS WebKit halts `AudioContext` processing and microphone capture when the device screen locks unless the page has an active HTML5 audio session in playback mode.
- **Fix:**
  1. Play a looping silent `<audio src="..." loop playsinline>` element alongside Web Audio.
  2. Register `navigator.mediaSession.metadata` (title: "ChamberVoice Live", artist: "OpenChamber").
  3. This flags the iOS media category as continuous background VoIP/Playback, keeping microphone streaming and audio playback alive even when the phone screen is turned off.

---

## 3. PWA UI Ergonomics & Component Upgrades

1. **Call Controls Centering & Conditional Elements:**
   - Visible buttons must be dynamically centered using clean flexbox without ghost/hidden elements altering alignment.
   - Remove the conditional "Stop" button that toggles during speech; interruption is handled by speaking naturally or tapping the orb.
   - Add dedicated "Reset Conversation" (clears turns and cost counters) and "Resume Call" buttons when paused/disconnected.
2. **Resizable Bottom Sheets:**
   - Replace fixed-height drawers with touch-draggable bottom sheets supporting gesture snap points (`35dvh`, `75dvh`, `95dvh`).
3. **Rich Task Board Cards:**
   - Upgrade `#taskList` items to mirror the GitHub Task Board extension: colorful tag chips, priority indicators, repository pill, and clean markdown rendering.
