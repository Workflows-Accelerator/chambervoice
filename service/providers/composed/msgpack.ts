/**
 * The smallest MessagePack codec Fish Audio needs.
 *
 * Fish speaks MessagePack on both sockets it gives us: realtime ASR rejects
 * JSON frames outright, and the live TTS socket ignores text frames. The
 * project has no MessagePack dependency and adding one is out of scope, so
 * this file implements the subset the contract uses — nil, bool, integer,
 * float, string, binary, array and map — and throws on everything else.
 *
 * It is deliberately not a general-purpose codec: extension types, float32
 * and the 64-bit integer forms beyond the safe-integer range are refused
 * rather than silently mangled. If Fish ever sends one, the error names it.
 *
 * UNVERIFIED against a live Fish socket: no key is available in this
 * worktree. The shapes come from R3 §2.2–2.3; a live smoke test is what
 * turns this into fact.
 */

/** A value this codec can encode or decode. */
export type MessagePackValue =
  | null
  | boolean
  | number
  | string
  | Uint8Array
  | MessagePackValue[]
  | { [key: string]: MessagePackValue };

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder('utf-8', { fatal: false });

/** Encodes one value. Binary payloads are `Uint8Array` (Node's `Buffer` is one). */
export function encodeMessagePack(value: MessagePackValue): Uint8Array {
  const parts: Uint8Array[] = [];
  encodeValue(value, parts);
  return concat(parts);
}

/** Decodes exactly one value; trailing bytes are ignored, as a frame is one value. */
export function decodeMessagePack(bytes: Uint8Array): MessagePackValue {
  return new Reader(bytes).readValue();
}

function encodeValue(value: MessagePackValue, parts: Uint8Array[]): void {
  if (value === null) {
    parts.push(Uint8Array.of(0xc0));
    return;
  }
  if (typeof value === 'boolean') {
    parts.push(Uint8Array.of(value ? 0xc3 : 0xc2));
    return;
  }
  if (typeof value === 'number') {
    encodeNumber(value, parts);
    return;
  }
  if (typeof value === 'string') {
    const bytes = textEncoder.encode(value);
    if (bytes.length <= 31) {
      parts.push(Uint8Array.of(0xa0 | bytes.length));
    } else if (bytes.length <= 0xff) {
      parts.push(Uint8Array.of(0xd9, bytes.length));
    } else if (bytes.length <= 0xffff) {
      parts.push(Uint8Array.of(0xda, bytes.length >>> 8, bytes.length & 0xff));
    } else {
      parts.push(Uint8Array.of(0xdb, (bytes.length >>> 24) & 0xff, (bytes.length >>> 16) & 0xff, (bytes.length >>> 8) & 0xff, bytes.length & 0xff));
    }
    parts.push(bytes);
    return;
  }
  if (value instanceof Uint8Array) {
    const length = value.length;
    if (length <= 0xff) {
      parts.push(Uint8Array.of(0xc4, length));
    } else if (length <= 0xffff) {
      parts.push(Uint8Array.of(0xc5, length >>> 8, length & 0xff));
    } else {
      parts.push(Uint8Array.of(0xc6, (length >>> 24) & 0xff, (length >>> 16) & 0xff, (length >>> 8) & 0xff, length & 0xff));
    }
    parts.push(value);
    return;
  }
  if (Array.isArray(value)) {
    encodeLength(value.length, 0x90, 0xdc, 0xdd, parts);
    for (const entry of value) encodeValue(entry, parts);
    return;
  }
  if (typeof value === 'object') {
    const entries = Object.entries(value);
    encodeLength(entries.length, 0x80, 0xde, 0xdf, parts);
    for (const [key, entry] of entries) {
      encodeValue(key, parts);
      encodeValue(entry, parts);
    }
    return;
  }
  throw new TypeError(`Cannot MessagePack-encode a ${typeof value}.`);
}

function encodeNumber(value: number, parts: Uint8Array[]): void {
  if (!Number.isFinite(value)) {
    // NaN and ±Infinity have no integer form; float64 is the defined answer.
    const bytes = new Uint8Array(9);
    bytes[0] = 0xcb;
    new DataView(bytes.buffer).setFloat64(1, value);
    parts.push(bytes);
    return;
  }
  if (Number.isInteger(value)) {
    if (value >= 0 && value <= 0x7f) {
      parts.push(Uint8Array.of(value));
      return;
    }
    if (value < 0 && value >= -32) {
      parts.push(Uint8Array.of(0x100 + value));
      return;
    }
    if (value >= 0 && value <= 0xff) {
      parts.push(Uint8Array.of(0xcc, value));
      return;
    }
    if (value >= 0 && value <= 0xffff) {
      parts.push(Uint8Array.of(0xcd, value >>> 8, value & 0xff));
      return;
    }
    if (value >= 0 && value <= 0xffffffff) {
      parts.push(Uint8Array.of(0xce, (value >>> 24) & 0xff, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff));
      return;
    }
    if (value >= -0x80 && value < 0) {
      parts.push(Uint8Array.of(0xd0, value & 0xff));
      return;
    }
    if (value >= -0x8000 && value < 0) {
      parts.push(Uint8Array.of(0xd1, (value >>> 8) & 0xff, value & 0xff));
      return;
    }
    if (value >= -0x80000000 && value < 0) {
      parts.push(Uint8Array.of(0xd2, (value >>> 24) & 0xff, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff));
      return;
    }
  }
  const bytes = new Uint8Array(9);
  bytes[0] = 0xcb;
  new DataView(bytes.buffer).setFloat64(1, value);
  parts.push(bytes);
}

function encodeLength(length: number, fixedBase: number, marker16: number, marker32: number, parts: Uint8Array[]): void {
  if (length <= 15) {
    parts.push(Uint8Array.of(fixedBase | length));
    return;
  }
  if (length <= 0xffff) {
    parts.push(Uint8Array.of(marker16, length >>> 8, length & 0xff));
    return;
  }
  parts.push(Uint8Array.of(marker32, (length >>> 24) & 0xff, (length >>> 16) & 0xff, (length >>> 8) & 0xff, length & 0xff));
}

function concat(parts: Uint8Array[]): Uint8Array {
  let total = 0;
  for (const part of parts) total += part.length;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

class Reader {
  private readonly view: DataView;
  private offset = 0;

  constructor(private readonly bytes: Uint8Array) {
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }

  readValue(): MessagePackValue {
    const marker = this.u8();
    if (marker <= 0x7f) return marker;
    if (marker >= 0xe0) return marker - 0x100;
    if ((marker & 0xf0) === 0x80) return this.readMap(marker & 0x0f);
    if ((marker & 0xf0) === 0x90) return this.readArray(marker & 0x0f);
    if ((marker & 0xe0) === 0xa0) return this.readString(marker & 0x1f);
    switch (marker) {
      case 0xc0:
        return null;
      case 0xc2:
        return false;
      case 0xc3:
        return true;
      case 0xc4:
        return this.readBytes(this.u8());
      case 0xc5:
        return this.readBytes(this.u16());
      case 0xc6:
        return this.readBytes(this.u32());
      case 0xca:
        return this.view.getFloat32(this.take(4), false);
      case 0xcb:
        return this.view.getFloat64(this.take(8), false);
      case 0xcc:
        return this.u8();
      case 0xcd:
        return this.u16();
      case 0xce:
        return this.u32();
      case 0xcf: {
        const value = this.u64();
        if (!Number.isSafeInteger(value)) {
          throw new RangeError('MessagePack uint64 exceeds the safe integer range.');
        }
        return value;
      }
      case 0xd0:
        return this.view.getInt8(this.take(1));
      case 0xd1:
        return this.view.getInt16(this.take(2), false);
      case 0xd2:
        return this.view.getInt32(this.take(4), false);
      case 0xd3: {
        const value = this.i64();
        if (!Number.isSafeInteger(value)) {
          throw new RangeError('MessagePack int64 exceeds the safe integer range.');
        }
        return value;
      }
      case 0xd9:
        return this.readString(this.u8());
      case 0xda:
        return this.readString(this.u16());
      case 0xdb:
        return this.readString(this.u32());
      case 0xdc:
        return this.readArray(this.u16());
      case 0xdd:
        return this.readArray(this.u32());
      case 0xde:
        return this.readMap(this.u16());
      case 0xdf:
        return this.readMap(this.u32());
      default:
        throw new TypeError(`Unsupported MessagePack marker 0x${marker.toString(16)} (extension and reserved types are not used by Fish).`);
    }
  }

  private readArray(length: number): MessagePackValue[] {
    const out: MessagePackValue[] = [];
    for (let index = 0; index < length; index += 1) out.push(this.readValue());
    return out;
  }

  private readMap(length: number): { [key: string]: MessagePackValue } {
    const out: { [key: string]: MessagePackValue } = {};
    for (let index = 0; index < length; index += 1) {
      const key = this.readValue();
      if (typeof key !== 'string') {
        throw new TypeError('Fish sends map keys as strings; refusing a non-string key.');
      }
      out[key] = this.readValue();
    }
    return out;
  }

  private readString(length: number): string {
    return textDecoder.decode(this.readBytes(length));
  }

  private readBytes(length: number): Uint8Array {
    const start = this.take(length);
    return this.bytes.subarray(start, start + length);
  }

  private take(length: number): number {
    if (this.offset + length > this.bytes.length) {
      throw new RangeError('MessagePack frame ended in the middle of a value.');
    }
    const start = this.offset;
    this.offset += length;
    return start;
  }

  private u8(): number {
    return this.view.getUint8(this.take(1));
  }

  private u16(): number {
    return this.view.getUint16(this.take(2), false);
  }

  private u32(): number {
    return this.view.getUint32(this.take(4), false);
  }

  private u64(): number {
    return this.view.getUint32(this.take(4), false) * 0x100000000 + this.view.getUint32(this.take(4), false);
  }

  private i64(): number {
    const high = this.view.getInt32(this.take(4), false);
    const low = this.view.getUint32(this.take(4), false);
    return high * 0x100000000 + low;
  }
}
