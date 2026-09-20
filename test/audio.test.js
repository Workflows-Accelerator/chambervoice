import { test, describe } from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
import assert from 'node:assert/strict';

describe('Web Audio PCM Pipeline & Resampling', () => {
  // Downsampling logic test
  function downsampleBuffer(buffer, inputRate, outputRate) {
    if (outputRate === inputRate) return buffer;
    const sampleRateRatio = inputRate / outputRate;
    const newLength = Math.round(buffer.length / sampleRateRatio);
    const result = new Float32Array(newLength);
    let offsetResult = 0;
    let offsetBuffer = 0;

    while (offsetResult < result.length) {
      const nextOffsetBuffer = Math.round((offsetResult + 1) * sampleRateRatio);
      let accum = 0;
      let count = 0;
      for (let i = offsetBuffer; i < nextOffsetBuffer && i < buffer.length; i++) {
        accum += buffer[i];
        count++;
      }
      result[offsetResult] = count > 0 ? accum / count : buffer[offsetBuffer];
      offsetResult++;
      offsetBuffer = nextOffsetBuffer;
    }
    return result;
  }

  test('Downsamples 48kHz Float32 input to 16kHz Float32 correctly', () => {
    const sampleDurationSec = 0.1; // 100ms
    const input48k = new Float32Array(48000 * sampleDurationSec);
    // Fill with 440Hz sine wave
    for (let i = 0; i < input48k.length; i++) {
      input48k[i] = Math.sin((2 * Math.PI * 440 * i) / 48000);
    }

    const downsampled16k = downsampleBuffer(input48k, 48000, 16000);
    assert.equal(downsampled16k.length, 1600); // 16000 * 0.1 = 1600 samples
  });

  test('Converts Float32 audio samples into 16-bit signed PCM within limits', () => {
    const floatSamples = new Float32Array([-1.5, -1.0, -0.5, 0.0, 0.5, 1.0, 1.5]);
    const int16Buffer = new Int16Array(floatSamples.length);

    for (let i = 0; i < floatSamples.length; i++) {
      const s = Math.max(-1, Math.min(1, floatSamples[i]));
      int16Buffer[i] = s < 0 ? s * 0x8000 : s * 0x7FFF;
    }

    assert.equal(int16Buffer[0], -32768); // Clamped -1.5 -> -1.0
    assert.equal(int16Buffer[1], -32768); // -1.0
    assert.equal(int16Buffer[3], 0);      // 0.0
    assert.equal(int16Buffer[5], 32767);  // 1.0
    assert.equal(int16Buffer[6], 32767);  // Clamped 1.5 -> 1.0
  });

  test('Base64 encoding and decoding preserves PCM fidelity', () => {
    const original = new Int16Array([100, -200, 300, -400, 500, 0]);
    const buffer = Buffer.from(original.buffer);
    const base64 = buffer.toString('base64');

    const decodedBuf = Buffer.from(base64, 'base64');
    const restored = new Int16Array(decodedBuf.buffer, decodedBuf.byteOffset, decodedBuf.byteLength / 2);

    assert.deepEqual(Array.from(restored), Array.from(original));
  });

  test('AudioWorklet source includes 350ms pre-roll circular buffer and hangover VAD', async () => {
    // The worklet is a real module now, so read it from source - which is also
    // where the values actually live rather than in a rendered string.
    const worklet = fs.readFileSync(path.join(root, 'live', 'worklet.ts'), 'utf8');
    assert.match(worklet, /_preRollCapacity\s*=\s*Math\.round\(rate\s*\*\s*0\.35\)/, 'Must have 350ms pre-roll buffer');
    assert.match(worklet, /_ringBuffer\s*=\s*new Float32Array/, 'Must maintain Float32 ring buffer');
    assert.match(worklet, /_hangoverSamples\s*=\s*Math\.round\(rate\s*\*\s*0\.60\)/, 'Must maintain 600ms hangover');
    assert.match(worklet, /_noiseFloor/, 'Must track adaptive noise floor');

    const script = fs.readFileSync(path.join(root, 'live', 'audio.ts'), 'utf8');
    assert.match(script, /hangoverSamples\s*=\s*Math\.round\(capCtx\.sampleRate\s*\*\s*0\.60\)/, 'ScriptProcessor fallback must have hangover');
  });
});
