/**
 * A silent WAV for background playback.
 *
 * iOS WebKit halts web-audio processing the moment the screen locks. Looping an
 * `<audio>` element with this file marks the page as continuous playback, which
 * keeps both audio and microphone capture alive - the loop is what buys that,
 * so it must be a real playable file, not an empty buffer.
 *
 * Kept as a service module because it is generated and served at
 * /live/silence.wav; the voice window references it from live/audio.ts.
 */

/**
 * Generate a valid mono PCM WAV buffer of pure silence.
 */
export function generateSilentWav(durationSeconds = 1): Buffer {
  const sampleRate = 8000;
  const numChannels = 1;
  const bitsPerSample = 16;
  const bytesPerSample = bitsPerSample / 8;
  const numSamples = Math.max(80, Math.round(sampleRate * durationSeconds));
  const dataSize = numSamples * numChannels * bytesPerSample;
  const buffer = Buffer.alloc(44 + dataSize);

  // RIFF header
  buffer.write('RIFF', 0);
  buffer.writeUInt32LE(36 + dataSize, 4);
  buffer.write('WAVE', 8);

  // fmt chunk
  buffer.write('fmt ', 12);
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20); // PCM
  buffer.writeUInt16LE(numChannels, 22);
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(sampleRate * numChannels * bytesPerSample, 28);
  buffer.writeUInt16LE(numChannels * bytesPerSample, 32);
  buffer.writeUInt16LE(bitsPerSample, 34);

  // data chunk
  buffer.write('data', 36);
  buffer.writeUInt32LE(dataSize, 40);
  // data bytes are already 0x00 (silence)

  return buffer;
}
