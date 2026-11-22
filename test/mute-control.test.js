/**
 * Mute must reach the microphone, or not claim to.
 *
 * The microphone lives behind the host SDK, outside the panel's frame. The v1
 * panel nevertheless toggled a local AudioRecorder that was never started -
 * `start()` had no callers anywhere - relabelled itself to "Unmute", set the
 * caption to "Microphone muted", and sent nothing to the service. The
 * microphone stayed live while the UI said it was off.
 *
 * On a tool for supervising agents by voice that is the worst class of defect:
 * someone trusts the indicator and keeps talking. These tests pin the panel
 * half of the control path against the v2 sources.
 *
 * The v1 file also drove the service's relay and scanned the phone page. The
 * phone page is deleted (§13.2 G5) and the v2 service is exercised by bundling
 * `service/server.ts`, which this file does not do; what remains here is the
 * part a panel test can prove from source, and every assertion of it.
 */

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

describe('the panel does not claim to mute a microphone it does not hold', () => {
  // The panel is no longer one file. `session.ts` owns the control and the
  // gate; `main.ts` owns only what the gate renders.
  const panelSrc = (file) => fs.readFileSync(path.join(root, 'panel', file), 'utf8');
  const panel = () => `${panelSrc('session.ts')}\n${panelSrc('main.ts')}`;

  test('the panel sends a mute control to the service', () => {
    assert.match(
      panel(),
      /action:\s*'mute'/,
      'the panel mute button must send a control, not just change its own label'
    );
    assert.match(
      panelSrc('session.ts'),
      /payload:\s*\{\s*muted,\s*\.\.\.this\.callBinding\(\)\s*\}/,
      'the control must carry the requested mute state and name the call it is for'
    );
  });

  test('the panel no longer instantiates a recorder it can never start', () => {
    const src = panel();
    assert.ok(
      !/new AudioRecorder\(/.test(src),
      'the panel cannot open a microphone, so an AudioRecorder there is dead code that misleads readers'
    );
  });

  test('the dead audio-recorder module is gone', () => {
    assert.ok(
      !fs.existsSync(path.join(root, 'panel', 'audio-recorder.ts')),
      'panel/audio-recorder.ts is unreachable: its start() had no callers'
    );
  });

  test('panel mute state is driven by the service, not assumed locally', () => {
    // The truth lives where the microphone lives. Two service paths must set
    // the gate: the broadcast `microphone` record, and the `mute` reply's
    // `micGate` (F5: the reply wins over any predicted state).
    assert.match(
      panelSrc('session.ts'),
      /setMicGate\(event\.gate\)/,
      'the panel must follow the broadcast mic gate'
    );
    assert.match(
      panelSrc('session.ts'),
      /setMicGate\(reply\.micGate\)/,
      'the panel must render the gate the mute reply reports'
    );
    assert.match(
      panelSrc('session.ts'),
      /mic\?\.setGate\(reply\.micGate\)/,
      'the capture graph must be gated by the service gate, not by the click'
    );
    assert.match(
      panelSrc('main.ts'),
      /elMuteLabel\.textContent\s*=\s*muted\s*\?\s*'Unmute'\s*:\s*'Mute'/,
      'the button label must be derived from the rendered gate'
    );
  });

  test('the mute button reaches the controller, not only its own label', () => {
    // §R2 M4: everything above is true of a panel whose mute button has no
    // handler at all — the control, the gate and the label all still exist.
    // The wiring is the part that can be, and here is, asserted from source.
    const main = panelSrc('main.ts');
    assert.match(
      main,
      /elBtnMute\.onclick\s*=\s*\(\)\s*=>\s*\{[\s\S]{0,240}?setMuted\(/,
      'the mute button must call the controller, or one press changes a label and nothing else'
    );
    assert.match(
      main,
      /const next\s*=\s*micGate\s*===\s*'open'/,
      'the button must send the inverse of the rendered gate, so one press is one change'
    );
  });
});
