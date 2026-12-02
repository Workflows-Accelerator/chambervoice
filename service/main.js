import { createRequire as __chambervoiceCreateRequire } from 'node:module'; const require = __chambervoiceCreateRequire(import.meta.url);
var __create = Object.create;
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __getProtoOf = Object.getPrototypeOf;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __require = /* @__PURE__ */ ((x) => typeof require !== "undefined" ? require : typeof Proxy !== "undefined" ? new Proxy(x, {
  get: (a, b) => (typeof require !== "undefined" ? require : a)[b]
}) : x)(function(x) {
  if (typeof require !== "undefined") return require.apply(this, arguments);
  throw Error('Dynamic require of "' + x + '" is not supported');
});
var __commonJS = (cb, mod) => function __require2() {
  return mod || (0, cb[__getOwnPropNames(cb)[0]])((mod = { exports: {} }).exports, mod), mod.exports;
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toESM = (mod, isNodeMode, target) => (target = mod != null ? __create(__getProtoOf(mod)) : {}, __copyProps(
  // If the importer is in node compatibility mode or this is not an ESM
  // file that has been converted to a CommonJS file using a Babel-
  // compatible transform (i.e. "__esModule" has not been set), then set
  // "default" to the CommonJS "module.exports" for node compatibility.
  isNodeMode || !mod || !mod.__esModule ? __defProp(target, "default", { value: mod, enumerable: true }) : target,
  mod
));

// node_modules/ws/lib/constants.js
var require_constants = __commonJS({
  "node_modules/ws/lib/constants.js"(exports, module) {
    "use strict";
    var BINARY_TYPES = ["nodebuffer", "arraybuffer", "fragments"];
    var hasBlob = typeof Blob !== "undefined";
    if (hasBlob) BINARY_TYPES.push("blob");
    module.exports = {
      BINARY_TYPES,
      CLOSE_TIMEOUT: 3e4,
      EMPTY_BUFFER: Buffer.alloc(0),
      GUID: "258EAFA5-E914-47DA-95CA-C5AB0DC85B11",
      hasBlob,
      kForOnEventAttribute: Symbol("kIsForOnEventAttribute"),
      kListener: Symbol("kListener"),
      kStatusCode: Symbol("status-code"),
      kWebSocket: Symbol("websocket"),
      NOOP: () => {
      }
    };
  }
});

// node_modules/ws/lib/buffer-util.js
var require_buffer_util = __commonJS({
  "node_modules/ws/lib/buffer-util.js"(exports, module) {
    "use strict";
    var { EMPTY_BUFFER } = require_constants();
    var FastBuffer = Buffer[Symbol.species];
    function concat(list, totalLength) {
      if (list.length === 0) return EMPTY_BUFFER;
      if (list.length === 1) return list[0];
      const target = Buffer.allocUnsafe(totalLength);
      let offset = 0;
      for (let i = 0; i < list.length; i++) {
        const buf = list[i];
        target.set(buf, offset);
        offset += buf.length;
      }
      if (offset < totalLength) {
        return new FastBuffer(target.buffer, target.byteOffset, offset);
      }
      return target;
    }
    function _mask(source, mask, output, offset, length) {
      for (let i = 0; i < length; i++) {
        output[offset + i] = source[i] ^ mask[i & 3];
      }
    }
    function _unmask(buffer, mask) {
      for (let i = 0; i < buffer.length; i++) {
        buffer[i] ^= mask[i & 3];
      }
    }
    function toArrayBuffer(buf) {
      if (buf.length === buf.buffer.byteLength) {
        return buf.buffer;
      }
      return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.length);
    }
    function toBuffer(data) {
      toBuffer.readOnly = true;
      if (Buffer.isBuffer(data)) return data;
      let buf;
      if (data instanceof ArrayBuffer) {
        buf = new FastBuffer(data);
      } else if (ArrayBuffer.isView(data)) {
        buf = new FastBuffer(data.buffer, data.byteOffset, data.byteLength);
      } else {
        buf = Buffer.from(data);
        toBuffer.readOnly = false;
      }
      return buf;
    }
    module.exports = {
      concat,
      mask: _mask,
      toArrayBuffer,
      toBuffer,
      unmask: _unmask
    };
    if (!process.env.WS_NO_BUFFER_UTIL) {
      try {
        const bufferUtil = __require("bufferutil");
        module.exports.mask = function(source, mask, output, offset, length) {
          if (length < 48) _mask(source, mask, output, offset, length);
          else bufferUtil.mask(source, mask, output, offset, length);
        };
        module.exports.unmask = function(buffer, mask) {
          if (buffer.length < 32) _unmask(buffer, mask);
          else bufferUtil.unmask(buffer, mask);
        };
      } catch (e) {
      }
    }
  }
});

// node_modules/ws/lib/limiter.js
var require_limiter = __commonJS({
  "node_modules/ws/lib/limiter.js"(exports, module) {
    "use strict";
    var kDone = Symbol("kDone");
    var kRun = Symbol("kRun");
    var Limiter = class {
      /**
       * Creates a new `Limiter`.
       *
       * @param {Number} [concurrency=Infinity] The maximum number of jobs allowed
       *     to run concurrently
       */
      constructor(concurrency) {
        this[kDone] = () => {
          this.pending--;
          this[kRun]();
        };
        this.concurrency = concurrency || Infinity;
        this.jobs = [];
        this.pending = 0;
      }
      /**
       * Adds a job to the queue.
       *
       * @param {Function} job The job to run
       * @public
       */
      add(job) {
        this.jobs.push(job);
        this[kRun]();
      }
      /**
       * Removes a job from the queue and runs it if possible.
       *
       * @private
       */
      [kRun]() {
        if (this.pending === this.concurrency) return;
        if (this.jobs.length) {
          const job = this.jobs.shift();
          this.pending++;
          job(this[kDone]);
        }
      }
    };
    module.exports = Limiter;
  }
});

// node_modules/ws/lib/permessage-deflate.js
var require_permessage_deflate = __commonJS({
  "node_modules/ws/lib/permessage-deflate.js"(exports, module) {
    "use strict";
    var zlib = __require("zlib");
    var bufferUtil = require_buffer_util();
    var Limiter = require_limiter();
    var { kStatusCode } = require_constants();
    var FastBuffer = Buffer[Symbol.species];
    var TRAILER = Buffer.from([0, 0, 255, 255]);
    var kPerMessageDeflate = Symbol("permessage-deflate");
    var kTotalLength = Symbol("total-length");
    var kCallback = Symbol("callback");
    var kBuffers = Symbol("buffers");
    var kError = Symbol("error");
    var zlibLimiter;
    var PerMessageDeflate2 = class {
      /**
       * Creates a PerMessageDeflate instance.
       *
       * @param {Object} [options] Configuration options
       * @param {(Boolean|Number)} [options.clientMaxWindowBits] Advertise support
       *     for, or request, a custom client window size
       * @param {Boolean} [options.clientNoContextTakeover=false] Advertise/
       *     acknowledge disabling of client context takeover
       * @param {Number} [options.concurrencyLimit=10] The number of concurrent
       *     calls to zlib
       * @param {Boolean} [options.isServer=false] Create the instance in either
       *     server or client mode
       * @param {Number} [options.maxPayload=0] The maximum allowed message length
       * @param {(Boolean|Number)} [options.serverMaxWindowBits] Request/confirm the
       *     use of a custom server window size
       * @param {Boolean} [options.serverNoContextTakeover=false] Request/accept
       *     disabling of server context takeover
       * @param {Number} [options.threshold=1024] Size (in bytes) below which
       *     messages should not be compressed if context takeover is disabled
       * @param {Object} [options.zlibDeflateOptions] Options to pass to zlib on
       *     deflate
       * @param {Object} [options.zlibInflateOptions] Options to pass to zlib on
       *     inflate
       */
      constructor(options) {
        this._options = options || {};
        this._threshold = this._options.threshold !== void 0 ? this._options.threshold : 1024;
        this._maxPayload = this._options.maxPayload | 0;
        this._isServer = !!this._options.isServer;
        this._deflate = null;
        this._inflate = null;
        this.params = null;
        if (!zlibLimiter) {
          const concurrency = this._options.concurrencyLimit !== void 0 ? this._options.concurrencyLimit : 10;
          zlibLimiter = new Limiter(concurrency);
        }
      }
      /**
       * @type {String}
       */
      static get extensionName() {
        return "permessage-deflate";
      }
      /**
       * Create an extension negotiation offer.
       *
       * @return {Object} Extension parameters
       * @public
       */
      offer() {
        const params = {};
        if (this._options.serverNoContextTakeover) {
          params.server_no_context_takeover = true;
        }
        if (this._options.clientNoContextTakeover) {
          params.client_no_context_takeover = true;
        }
        if (this._options.serverMaxWindowBits) {
          params.server_max_window_bits = this._options.serverMaxWindowBits;
        }
        if (this._options.clientMaxWindowBits) {
          params.client_max_window_bits = this._options.clientMaxWindowBits;
        } else if (this._options.clientMaxWindowBits == null) {
          params.client_max_window_bits = true;
        }
        return params;
      }
      /**
       * Accept an extension negotiation offer/response.
       *
       * @param {Array} configurations The extension negotiation offers/reponse
       * @return {Object} Accepted configuration
       * @public
       */
      accept(configurations) {
        configurations = this.normalizeParams(configurations);
        this.params = this._isServer ? this.acceptAsServer(configurations) : this.acceptAsClient(configurations);
        return this.params;
      }
      /**
       * Releases all resources used by the extension.
       *
       * @public
       */
      cleanup() {
        if (this._inflate) {
          this._inflate.close();
          this._inflate = null;
        }
        if (this._deflate) {
          const callback = this._deflate[kCallback];
          this._deflate.close();
          this._deflate = null;
          if (callback) {
            callback(
              new Error(
                "The deflate stream was closed while data was being processed"
              )
            );
          }
        }
      }
      /**
       *  Accept an extension negotiation offer.
       *
       * @param {Array} offers The extension negotiation offers
       * @return {Object} Accepted configuration
       * @private
       */
      acceptAsServer(offers) {
        const opts = this._options;
        const accepted = offers.find((params) => {
          if (opts.serverNoContextTakeover === false && params.server_no_context_takeover || params.server_max_window_bits && (opts.serverMaxWindowBits === false || typeof opts.serverMaxWindowBits === "number" && opts.serverMaxWindowBits > params.server_max_window_bits) || typeof opts.clientMaxWindowBits === "number" && (typeof params.client_max_window_bits === "number" ? opts.clientMaxWindowBits > params.client_max_window_bits : !params.client_max_window_bits)) {
            return false;
          }
          return true;
        });
        if (!accepted) {
          throw new Error("None of the extension offers can be accepted");
        }
        if (opts.serverNoContextTakeover) {
          accepted.server_no_context_takeover = true;
        }
        if (opts.clientNoContextTakeover) {
          accepted.client_no_context_takeover = true;
        }
        if (typeof opts.serverMaxWindowBits === "number") {
          accepted.server_max_window_bits = opts.serverMaxWindowBits;
        }
        if (typeof opts.clientMaxWindowBits === "number") {
          accepted.client_max_window_bits = opts.clientMaxWindowBits;
        } else if (accepted.client_max_window_bits === true || opts.clientMaxWindowBits === false) {
          delete accepted.client_max_window_bits;
        }
        return accepted;
      }
      /**
       * Accept the extension negotiation response.
       *
       * @param {Array} response The extension negotiation response
       * @return {Object} Accepted configuration
       * @private
       */
      acceptAsClient(response) {
        const params = response[0];
        if (this._options.clientNoContextTakeover === false && params.client_no_context_takeover) {
          throw new Error('Unexpected parameter "client_no_context_takeover"');
        }
        if (!params.client_max_window_bits) {
          if (typeof this._options.clientMaxWindowBits === "number") {
            params.client_max_window_bits = this._options.clientMaxWindowBits;
          }
        } else if (this._options.clientMaxWindowBits === false || typeof this._options.clientMaxWindowBits === "number" && params.client_max_window_bits > this._options.clientMaxWindowBits) {
          throw new Error(
            'Unexpected or invalid parameter "client_max_window_bits"'
          );
        }
        return params;
      }
      /**
       * Normalize parameters.
       *
       * @param {Array} configurations The extension negotiation offers/reponse
       * @return {Array} The offers/response with normalized parameters
       * @private
       */
      normalizeParams(configurations) {
        configurations.forEach((params) => {
          Object.keys(params).forEach((key) => {
            let value = params[key];
            if (value.length > 1) {
              throw new Error(`Parameter "${key}" must have only a single value`);
            }
            value = value[0];
            if (key === "client_max_window_bits") {
              if (value !== true) {
                const num = +value;
                if (!Number.isInteger(num) || num < 8 || num > 15) {
                  throw new TypeError(
                    `Invalid value for parameter "${key}": ${value}`
                  );
                }
                value = num;
              } else if (!this._isServer) {
                throw new TypeError(
                  `Invalid value for parameter "${key}": ${value}`
                );
              }
            } else if (key === "server_max_window_bits") {
              const num = +value;
              if (!Number.isInteger(num) || num < 8 || num > 15) {
                throw new TypeError(
                  `Invalid value for parameter "${key}": ${value}`
                );
              }
              value = num;
            } else if (key === "client_no_context_takeover" || key === "server_no_context_takeover") {
              if (value !== true) {
                throw new TypeError(
                  `Invalid value for parameter "${key}": ${value}`
                );
              }
            } else {
              throw new Error(`Unknown parameter "${key}"`);
            }
            params[key] = value;
          });
        });
        return configurations;
      }
      /**
       * Decompress data. Concurrency limited.
       *
       * @param {Buffer} data Compressed data
       * @param {Boolean} fin Specifies whether or not this is the last fragment
       * @param {Function} callback Callback
       * @public
       */
      decompress(data, fin, callback) {
        zlibLimiter.add((done) => {
          this._decompress(data, fin, (err, result) => {
            done();
            callback(err, result);
          });
        });
      }
      /**
       * Compress data. Concurrency limited.
       *
       * @param {(Buffer|String)} data Data to compress
       * @param {Boolean} fin Specifies whether or not this is the last fragment
       * @param {Function} callback Callback
       * @public
       */
      compress(data, fin, callback) {
        zlibLimiter.add((done) => {
          this._compress(data, fin, (err, result) => {
            done();
            callback(err, result);
          });
        });
      }
      /**
       * Decompress data.
       *
       * @param {Buffer} data Compressed data
       * @param {Boolean} fin Specifies whether or not this is the last fragment
       * @param {Function} callback Callback
       * @private
       */
      _decompress(data, fin, callback) {
        const endpoint = this._isServer ? "client" : "server";
        if (!this._inflate) {
          const key = `${endpoint}_max_window_bits`;
          const windowBits = typeof this.params[key] !== "number" ? zlib.Z_DEFAULT_WINDOWBITS : this.params[key];
          this._inflate = zlib.createInflateRaw({
            ...this._options.zlibInflateOptions,
            windowBits
          });
          this._inflate[kPerMessageDeflate] = this;
          this._inflate[kTotalLength] = 0;
          this._inflate[kBuffers] = [];
          this._inflate.on("error", inflateOnError);
          this._inflate.on("data", inflateOnData);
        }
        this._inflate[kCallback] = callback;
        this._inflate.write(data);
        if (fin) this._inflate.write(TRAILER);
        this._inflate.flush(() => {
          const err = this._inflate[kError];
          if (err) {
            this._inflate.close();
            this._inflate = null;
            callback(err);
            return;
          }
          const data2 = bufferUtil.concat(
            this._inflate[kBuffers],
            this._inflate[kTotalLength]
          );
          if (this._inflate._readableState.endEmitted) {
            this._inflate.close();
            this._inflate = null;
          } else {
            this._inflate[kTotalLength] = 0;
            this._inflate[kBuffers] = [];
            if (fin && this.params[`${endpoint}_no_context_takeover`]) {
              this._inflate.reset();
            }
          }
          callback(null, data2);
        });
      }
      /**
       * Compress data.
       *
       * @param {(Buffer|String)} data Data to compress
       * @param {Boolean} fin Specifies whether or not this is the last fragment
       * @param {Function} callback Callback
       * @private
       */
      _compress(data, fin, callback) {
        const endpoint = this._isServer ? "server" : "client";
        if (!this._deflate) {
          const key = `${endpoint}_max_window_bits`;
          const windowBits = typeof this.params[key] !== "number" ? zlib.Z_DEFAULT_WINDOWBITS : this.params[key];
          this._deflate = zlib.createDeflateRaw({
            ...this._options.zlibDeflateOptions,
            windowBits
          });
          this._deflate[kTotalLength] = 0;
          this._deflate[kBuffers] = [];
          this._deflate.on("data", deflateOnData);
        }
        this._deflate[kCallback] = callback;
        this._deflate.write(data);
        this._deflate.flush(zlib.Z_SYNC_FLUSH, () => {
          if (!this._deflate) {
            return;
          }
          let data2 = bufferUtil.concat(
            this._deflate[kBuffers],
            this._deflate[kTotalLength]
          );
          if (fin) {
            data2 = new FastBuffer(data2.buffer, data2.byteOffset, data2.length - 4);
          }
          this._deflate[kCallback] = null;
          this._deflate[kTotalLength] = 0;
          this._deflate[kBuffers] = [];
          if (fin && this.params[`${endpoint}_no_context_takeover`]) {
            this._deflate.reset();
          }
          callback(null, data2);
        });
      }
    };
    module.exports = PerMessageDeflate2;
    function deflateOnData(chunk) {
      this[kBuffers].push(chunk);
      this[kTotalLength] += chunk.length;
    }
    function inflateOnData(chunk) {
      this[kTotalLength] += chunk.length;
      if (this[kPerMessageDeflate]._maxPayload < 1 || this[kTotalLength] <= this[kPerMessageDeflate]._maxPayload) {
        this[kBuffers].push(chunk);
        return;
      }
      this[kError] = new RangeError("Max payload size exceeded");
      this[kError].code = "WS_ERR_UNSUPPORTED_MESSAGE_LENGTH";
      this[kError][kStatusCode] = 1009;
      this.removeListener("data", inflateOnData);
      this.reset();
    }
    function inflateOnError(err) {
      this[kPerMessageDeflate]._inflate = null;
      if (this[kError]) {
        this[kCallback](this[kError]);
        return;
      }
      err[kStatusCode] = 1007;
      this[kCallback](err);
    }
  }
});

// node_modules/ws/lib/validation.js
var require_validation = __commonJS({
  "node_modules/ws/lib/validation.js"(exports, module) {
    "use strict";
    var { isUtf8 } = __require("buffer");
    var { hasBlob } = require_constants();
    var tokenChars = [
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      // 0 - 15
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      // 16 - 31
      0,
      1,
      0,
      1,
      1,
      1,
      1,
      1,
      0,
      0,
      1,
      1,
      0,
      1,
      1,
      0,
      // 32 - 47
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      0,
      0,
      0,
      0,
      0,
      0,
      // 48 - 63
      0,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      // 64 - 79
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      0,
      0,
      0,
      1,
      1,
      // 80 - 95
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      // 96 - 111
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      0,
      1,
      0,
      1,
      0
      // 112 - 127
    ];
    function isValidStatusCode(code) {
      return code >= 1e3 && code <= 1014 && code !== 1004 && code !== 1005 && code !== 1006 || code >= 3e3 && code <= 4999;
    }
    function _isValidUTF8(buf) {
      const len = buf.length;
      let i = 0;
      while (i < len) {
        if ((buf[i] & 128) === 0) {
          i++;
        } else if ((buf[i] & 224) === 192) {
          if (i + 1 === len || (buf[i + 1] & 192) !== 128 || (buf[i] & 254) === 192) {
            return false;
          }
          i += 2;
        } else if ((buf[i] & 240) === 224) {
          if (i + 2 >= len || (buf[i + 1] & 192) !== 128 || (buf[i + 2] & 192) !== 128 || buf[i] === 224 && (buf[i + 1] & 224) === 128 || // Overlong
          buf[i] === 237 && (buf[i + 1] & 224) === 160) {
            return false;
          }
          i += 3;
        } else if ((buf[i] & 248) === 240) {
          if (i + 3 >= len || (buf[i + 1] & 192) !== 128 || (buf[i + 2] & 192) !== 128 || (buf[i + 3] & 192) !== 128 || buf[i] === 240 && (buf[i + 1] & 240) === 128 || // Overlong
          buf[i] === 244 && buf[i + 1] > 143 || buf[i] > 244) {
            return false;
          }
          i += 4;
        } else {
          return false;
        }
      }
      return true;
    }
    function isBlob(value) {
      return hasBlob && typeof value === "object" && typeof value.arrayBuffer === "function" && typeof value.type === "string" && typeof value.stream === "function" && (value[Symbol.toStringTag] === "Blob" || value[Symbol.toStringTag] === "File");
    }
    module.exports = {
      isBlob,
      isValidStatusCode,
      isValidUTF8: _isValidUTF8,
      tokenChars
    };
    if (isUtf8) {
      module.exports.isValidUTF8 = function(buf) {
        return buf.length < 24 ? _isValidUTF8(buf) : isUtf8(buf);
      };
    } else if (!process.env.WS_NO_UTF_8_VALIDATE) {
      try {
        const isValidUTF8 = __require("utf-8-validate");
        module.exports.isValidUTF8 = function(buf) {
          return buf.length < 32 ? _isValidUTF8(buf) : isValidUTF8(buf);
        };
      } catch (e) {
      }
    }
  }
});

// node_modules/ws/lib/receiver.js
var require_receiver = __commonJS({
  "node_modules/ws/lib/receiver.js"(exports, module) {
    "use strict";
    var { Writable } = __require("stream");
    var PerMessageDeflate2 = require_permessage_deflate();
    var {
      BINARY_TYPES,
      EMPTY_BUFFER,
      kStatusCode,
      kWebSocket
    } = require_constants();
    var { concat, toArrayBuffer, unmask } = require_buffer_util();
    var { isValidStatusCode, isValidUTF8 } = require_validation();
    var FastBuffer = Buffer[Symbol.species];
    var GET_INFO = 0;
    var GET_PAYLOAD_LENGTH_16 = 1;
    var GET_PAYLOAD_LENGTH_64 = 2;
    var GET_MASK = 3;
    var GET_DATA = 4;
    var INFLATING = 5;
    var DEFER_EVENT = 6;
    var Receiver2 = class extends Writable {
      /**
       * Creates a Receiver instance.
       *
       * @param {Object} [options] Options object
       * @param {Boolean} [options.allowSynchronousEvents=true] Specifies whether
       *     any of the `'message'`, `'ping'`, and `'pong'` events can be emitted
       *     multiple times in the same tick
       * @param {String} [options.binaryType=nodebuffer] The type for binary data
       * @param {Object} [options.extensions] An object containing the negotiated
       *     extensions
       * @param {Boolean} [options.isServer=false] Specifies whether to operate in
       *     client or server mode
       * @param {Number} [options.maxBufferedChunks=0] The maximum number of
       *     buffered data chunks
       * @param {Number} [options.maxFragments=0] The maximum number of message
       *     fragments
       * @param {Number} [options.maxPayload=0] The maximum allowed message length
       * @param {Boolean} [options.skipUTF8Validation=false] Specifies whether or
       *     not to skip UTF-8 validation for text and close messages
       */
      constructor(options = {}) {
        super();
        this._allowSynchronousEvents = options.allowSynchronousEvents !== void 0 ? options.allowSynchronousEvents : true;
        this._binaryType = options.binaryType || BINARY_TYPES[0];
        this._extensions = options.extensions || {};
        this._isServer = !!options.isServer;
        this._maxBufferedChunks = options.maxBufferedChunks | 0;
        this._maxFragments = options.maxFragments | 0;
        this._maxPayload = options.maxPayload | 0;
        this._skipUTF8Validation = !!options.skipUTF8Validation;
        this[kWebSocket] = void 0;
        this._bufferedBytes = 0;
        this._buffers = [];
        this._compressed = false;
        this._payloadLength = 0;
        this._mask = void 0;
        this._fragmented = 0;
        this._masked = false;
        this._fin = false;
        this._opcode = 0;
        this._totalPayloadLength = 0;
        this._messageLength = 0;
        this._numFragments = 0;
        this._fragments = [];
        this._errored = false;
        this._loop = false;
        this._state = GET_INFO;
      }
      /**
       * Implements `Writable.prototype._write()`.
       *
       * @param {Buffer} chunk The chunk of data to write
       * @param {String} encoding The character encoding of `chunk`
       * @param {Function} cb Callback
       * @private
       */
      _write(chunk, encoding, cb) {
        if (this._opcode === 8 && this._state == GET_INFO) return cb();
        if (this._maxBufferedChunks > 0 && this._buffers.length >= this._maxBufferedChunks) {
          cb(
            this.createError(
              RangeError,
              "Too many buffered chunks",
              false,
              1008,
              "WS_ERR_TOO_MANY_BUFFERED_PARTS"
            )
          );
          return;
        }
        this._bufferedBytes += chunk.length;
        this._buffers.push(chunk);
        this.startLoop(cb);
      }
      /**
       * Consumes `n` bytes from the buffered data.
       *
       * @param {Number} n The number of bytes to consume
       * @return {Buffer} The consumed bytes
       * @private
       */
      consume(n) {
        this._bufferedBytes -= n;
        if (n === this._buffers[0].length) return this._buffers.shift();
        if (n < this._buffers[0].length) {
          const buf = this._buffers[0];
          this._buffers[0] = new FastBuffer(
            buf.buffer,
            buf.byteOffset + n,
            buf.length - n
          );
          return new FastBuffer(buf.buffer, buf.byteOffset, n);
        }
        const dst = Buffer.allocUnsafe(n);
        do {
          const buf = this._buffers[0];
          const offset = dst.length - n;
          if (n >= buf.length) {
            dst.set(this._buffers.shift(), offset);
          } else {
            dst.set(new Uint8Array(buf.buffer, buf.byteOffset, n), offset);
            this._buffers[0] = new FastBuffer(
              buf.buffer,
              buf.byteOffset + n,
              buf.length - n
            );
          }
          n -= buf.length;
        } while (n > 0);
        return dst;
      }
      /**
       * Starts the parsing loop.
       *
       * @param {Function} cb Callback
       * @private
       */
      startLoop(cb) {
        this._loop = true;
        do {
          switch (this._state) {
            case GET_INFO:
              this.getInfo(cb);
              break;
            case GET_PAYLOAD_LENGTH_16:
              this.getPayloadLength16(cb);
              break;
            case GET_PAYLOAD_LENGTH_64:
              this.getPayloadLength64(cb);
              break;
            case GET_MASK:
              this.getMask();
              break;
            case GET_DATA:
              this.getData(cb);
              break;
            case INFLATING:
            case DEFER_EVENT:
              this._loop = false;
              return;
          }
        } while (this._loop);
        if (!this._errored) cb();
      }
      /**
       * Reads the first two bytes of a frame.
       *
       * @param {Function} cb Callback
       * @private
       */
      getInfo(cb) {
        if (this._bufferedBytes < 2) {
          this._loop = false;
          return;
        }
        const buf = this.consume(2);
        if ((buf[0] & 48) !== 0) {
          const error = this.createError(
            RangeError,
            "RSV2 and RSV3 must be clear",
            true,
            1002,
            "WS_ERR_UNEXPECTED_RSV_2_3"
          );
          cb(error);
          return;
        }
        const compressed = (buf[0] & 64) === 64;
        if (compressed && !this._extensions[PerMessageDeflate2.extensionName]) {
          const error = this.createError(
            RangeError,
            "RSV1 must be clear",
            true,
            1002,
            "WS_ERR_UNEXPECTED_RSV_1"
          );
          cb(error);
          return;
        }
        this._fin = (buf[0] & 128) === 128;
        this._opcode = buf[0] & 15;
        this._payloadLength = buf[1] & 127;
        if (this._opcode === 0) {
          if (compressed) {
            const error = this.createError(
              RangeError,
              "RSV1 must be clear",
              true,
              1002,
              "WS_ERR_UNEXPECTED_RSV_1"
            );
            cb(error);
            return;
          }
          if (!this._fragmented) {
            const error = this.createError(
              RangeError,
              "invalid opcode 0",
              true,
              1002,
              "WS_ERR_INVALID_OPCODE"
            );
            cb(error);
            return;
          }
          this._opcode = this._fragmented;
        } else if (this._opcode === 1 || this._opcode === 2) {
          if (this._fragmented) {
            const error = this.createError(
              RangeError,
              `invalid opcode ${this._opcode}`,
              true,
              1002,
              "WS_ERR_INVALID_OPCODE"
            );
            cb(error);
            return;
          }
          this._compressed = compressed;
        } else if (this._opcode > 7 && this._opcode < 11) {
          if (!this._fin) {
            const error = this.createError(
              RangeError,
              "FIN must be set",
              true,
              1002,
              "WS_ERR_EXPECTED_FIN"
            );
            cb(error);
            return;
          }
          if (compressed) {
            const error = this.createError(
              RangeError,
              "RSV1 must be clear",
              true,
              1002,
              "WS_ERR_UNEXPECTED_RSV_1"
            );
            cb(error);
            return;
          }
          if (this._payloadLength > 125 || this._opcode === 8 && this._payloadLength === 1) {
            const error = this.createError(
              RangeError,
              `invalid payload length ${this._payloadLength}`,
              true,
              1002,
              "WS_ERR_INVALID_CONTROL_PAYLOAD_LENGTH"
            );
            cb(error);
            return;
          }
        } else {
          const error = this.createError(
            RangeError,
            `invalid opcode ${this._opcode}`,
            true,
            1002,
            "WS_ERR_INVALID_OPCODE"
          );
          cb(error);
          return;
        }
        if (!this._fin && !this._fragmented) this._fragmented = this._opcode;
        this._masked = (buf[1] & 128) === 128;
        if (this._isServer) {
          if (!this._masked) {
            const error = this.createError(
              RangeError,
              "MASK must be set",
              true,
              1002,
              "WS_ERR_EXPECTED_MASK"
            );
            cb(error);
            return;
          }
        } else if (this._masked) {
          const error = this.createError(
            RangeError,
            "MASK must be clear",
            true,
            1002,
            "WS_ERR_UNEXPECTED_MASK"
          );
          cb(error);
          return;
        }
        if (this._payloadLength === 126) this._state = GET_PAYLOAD_LENGTH_16;
        else if (this._payloadLength === 127) this._state = GET_PAYLOAD_LENGTH_64;
        else this.haveLength(cb);
      }
      /**
       * Gets extended payload length (7+16).
       *
       * @param {Function} cb Callback
       * @private
       */
      getPayloadLength16(cb) {
        if (this._bufferedBytes < 2) {
          this._loop = false;
          return;
        }
        this._payloadLength = this.consume(2).readUInt16BE(0);
        this.haveLength(cb);
      }
      /**
       * Gets extended payload length (7+64).
       *
       * @param {Function} cb Callback
       * @private
       */
      getPayloadLength64(cb) {
        if (this._bufferedBytes < 8) {
          this._loop = false;
          return;
        }
        const buf = this.consume(8);
        const num = buf.readUInt32BE(0);
        if (num > Math.pow(2, 53 - 32) - 1) {
          const error = this.createError(
            RangeError,
            "Unsupported WebSocket frame: payload length > 2^53 - 1",
            false,
            1009,
            "WS_ERR_UNSUPPORTED_DATA_PAYLOAD_LENGTH"
          );
          cb(error);
          return;
        }
        this._payloadLength = num * Math.pow(2, 32) + buf.readUInt32BE(4);
        this.haveLength(cb);
      }
      /**
       * Payload length has been read.
       *
       * @param {Function} cb Callback
       * @private
       */
      haveLength(cb) {
        if (this._payloadLength && this._opcode < 8) {
          this._totalPayloadLength += this._payloadLength;
          if (this._totalPayloadLength > this._maxPayload && this._maxPayload > 0) {
            const error = this.createError(
              RangeError,
              "Max payload size exceeded",
              false,
              1009,
              "WS_ERR_UNSUPPORTED_MESSAGE_LENGTH"
            );
            cb(error);
            return;
          }
        }
        if (this._masked) this._state = GET_MASK;
        else this._state = GET_DATA;
      }
      /**
       * Reads mask bytes.
       *
       * @private
       */
      getMask() {
        if (this._bufferedBytes < 4) {
          this._loop = false;
          return;
        }
        this._mask = this.consume(4);
        this._state = GET_DATA;
      }
      /**
       * Reads data bytes.
       *
       * @param {Function} cb Callback
       * @private
       */
      getData(cb) {
        let data = EMPTY_BUFFER;
        if (this._payloadLength) {
          if (this._bufferedBytes < this._payloadLength) {
            this._loop = false;
            return;
          }
          data = this.consume(this._payloadLength);
          if (this._masked && (this._mask[0] | this._mask[1] | this._mask[2] | this._mask[3]) !== 0) {
            unmask(data, this._mask);
          }
        }
        if (this._opcode > 7) {
          this.controlMessage(data, cb);
          return;
        }
        if (this._maxFragments > 0 && ++this._numFragments > this._maxFragments) {
          const error = this.createError(
            RangeError,
            "Too many message fragments",
            false,
            1008,
            "WS_ERR_TOO_MANY_BUFFERED_PARTS"
          );
          cb(error);
          return;
        }
        if (this._compressed) {
          this._state = INFLATING;
          this.decompress(data, cb);
          return;
        }
        if (data.length) {
          this._messageLength = this._totalPayloadLength;
          this._fragments.push(data);
        }
        this.dataMessage(cb);
      }
      /**
       * Decompresses data.
       *
       * @param {Buffer} data Compressed data
       * @param {Function} cb Callback
       * @private
       */
      decompress(data, cb) {
        const perMessageDeflate = this._extensions[PerMessageDeflate2.extensionName];
        perMessageDeflate.decompress(data, this._fin, (err, buf) => {
          if (err) return cb(err);
          if (buf.length) {
            this._messageLength += buf.length;
            if (this._messageLength > this._maxPayload && this._maxPayload > 0) {
              const error = this.createError(
                RangeError,
                "Max payload size exceeded",
                false,
                1009,
                "WS_ERR_UNSUPPORTED_MESSAGE_LENGTH"
              );
              cb(error);
              return;
            }
            this._fragments.push(buf);
          }
          this.dataMessage(cb);
          if (this._state === GET_INFO) this.startLoop(cb);
        });
      }
      /**
       * Handles a data message.
       *
       * @param {Function} cb Callback
       * @private
       */
      dataMessage(cb) {
        if (!this._fin) {
          this._state = GET_INFO;
          return;
        }
        const messageLength = this._messageLength;
        const fragments = this._fragments;
        this._totalPayloadLength = 0;
        this._messageLength = 0;
        this._fragmented = 0;
        this._numFragments = 0;
        this._fragments = [];
        if (this._opcode === 2) {
          let data;
          if (this._binaryType === "nodebuffer") {
            data = concat(fragments, messageLength);
          } else if (this._binaryType === "arraybuffer") {
            data = toArrayBuffer(concat(fragments, messageLength));
          } else if (this._binaryType === "blob") {
            data = new Blob(fragments);
          } else {
            data = fragments;
          }
          if (this._allowSynchronousEvents) {
            this.emit("message", data, true);
            this._state = GET_INFO;
          } else {
            this._state = DEFER_EVENT;
            setImmediate(() => {
              this.emit("message", data, true);
              this._state = GET_INFO;
              this.startLoop(cb);
            });
          }
        } else {
          const buf = concat(fragments, messageLength);
          if (!this._skipUTF8Validation && !isValidUTF8(buf)) {
            const error = this.createError(
              Error,
              "invalid UTF-8 sequence",
              true,
              1007,
              "WS_ERR_INVALID_UTF8"
            );
            cb(error);
            return;
          }
          if (this._state === INFLATING || this._allowSynchronousEvents) {
            this.emit("message", buf, false);
            this._state = GET_INFO;
          } else {
            this._state = DEFER_EVENT;
            setImmediate(() => {
              this.emit("message", buf, false);
              this._state = GET_INFO;
              this.startLoop(cb);
            });
          }
        }
      }
      /**
       * Handles a control message.
       *
       * @param {Buffer} data Data to handle
       * @return {(Error|RangeError|undefined)} A possible error
       * @private
       */
      controlMessage(data, cb) {
        if (this._opcode === 8) {
          if (data.length === 0) {
            this._loop = false;
            this.emit("conclude", 1005, EMPTY_BUFFER);
            this.end();
          } else {
            const code = data.readUInt16BE(0);
            if (!isValidStatusCode(code)) {
              const error = this.createError(
                RangeError,
                `invalid status code ${code}`,
                true,
                1002,
                "WS_ERR_INVALID_CLOSE_CODE"
              );
              cb(error);
              return;
            }
            const buf = new FastBuffer(
              data.buffer,
              data.byteOffset + 2,
              data.length - 2
            );
            if (!this._skipUTF8Validation && !isValidUTF8(buf)) {
              const error = this.createError(
                Error,
                "invalid UTF-8 sequence",
                true,
                1007,
                "WS_ERR_INVALID_UTF8"
              );
              cb(error);
              return;
            }
            this._loop = false;
            this.emit("conclude", code, buf);
            this.end();
          }
          this._state = GET_INFO;
          return;
        }
        if (this._allowSynchronousEvents) {
          this.emit(this._opcode === 9 ? "ping" : "pong", data);
          this._state = GET_INFO;
        } else {
          this._state = DEFER_EVENT;
          setImmediate(() => {
            this.emit(this._opcode === 9 ? "ping" : "pong", data);
            this._state = GET_INFO;
            this.startLoop(cb);
          });
        }
      }
      /**
       * Builds an error object.
       *
       * @param {function(new:Error|RangeError)} ErrorCtor The error constructor
       * @param {String} message The error message
       * @param {Boolean} prefix Specifies whether or not to add a default prefix to
       *     `message`
       * @param {Number} statusCode The status code
       * @param {String} errorCode The exposed error code
       * @return {(Error|RangeError)} The error
       * @private
       */
      createError(ErrorCtor, message, prefix, statusCode, errorCode) {
        this._loop = false;
        this._errored = true;
        const err = new ErrorCtor(
          prefix ? `Invalid WebSocket frame: ${message}` : message
        );
        Error.captureStackTrace(err, this.createError);
        err.code = errorCode;
        err[kStatusCode] = statusCode;
        return err;
      }
    };
    module.exports = Receiver2;
  }
});

// node_modules/ws/lib/sender.js
var require_sender = __commonJS({
  "node_modules/ws/lib/sender.js"(exports, module) {
    "use strict";
    var { Duplex } = __require("stream");
    var { randomFillSync } = __require("crypto");
    var {
      types: { isUint8Array }
    } = __require("util");
    var PerMessageDeflate2 = require_permessage_deflate();
    var { EMPTY_BUFFER, kWebSocket, NOOP } = require_constants();
    var { isBlob, isValidStatusCode } = require_validation();
    var { mask: applyMask, toBuffer } = require_buffer_util();
    var kByteLength = Symbol("kByteLength");
    var maskBuffer = Buffer.alloc(4);
    var RANDOM_POOL_SIZE = 8 * 1024;
    var randomPool;
    var randomPoolPointer = RANDOM_POOL_SIZE;
    var DEFAULT = 0;
    var DEFLATING = 1;
    var GET_BLOB_DATA = 2;
    var Sender2 = class _Sender {
      /**
       * Creates a Sender instance.
       *
       * @param {Duplex} socket The connection socket
       * @param {Object} [extensions] An object containing the negotiated extensions
       * @param {Function} [generateMask] The function used to generate the masking
       *     key
       */
      constructor(socket, extensions, generateMask) {
        this._extensions = extensions || {};
        if (generateMask) {
          this._generateMask = generateMask;
          this._maskBuffer = Buffer.alloc(4);
        }
        this._socket = socket;
        this._firstFragment = true;
        this._compress = false;
        this._bufferedBytes = 0;
        this._queue = [];
        this._state = DEFAULT;
        this.onerror = NOOP;
        this[kWebSocket] = void 0;
      }
      /**
       * Frames a piece of data according to the HyBi WebSocket protocol.
       *
       * @param {(Buffer|String)} data The data to frame
       * @param {Object} options Options object
       * @param {Boolean} [options.fin=false] Specifies whether or not to set the
       *     FIN bit
       * @param {Function} [options.generateMask] The function used to generate the
       *     masking key
       * @param {Boolean} [options.mask=false] Specifies whether or not to mask
       *     `data`
       * @param {Buffer} [options.maskBuffer] The buffer used to store the masking
       *     key
       * @param {Number} options.opcode The opcode
       * @param {Boolean} [options.readOnly=false] Specifies whether `data` can be
       *     modified
       * @param {Boolean} [options.rsv1=false] Specifies whether or not to set the
       *     RSV1 bit
       * @return {(Buffer|String)[]} The framed data
       * @public
       */
      static frame(data, options) {
        let mask;
        let merge = false;
        let offset = 2;
        let skipMasking = false;
        if (options.mask) {
          mask = options.maskBuffer || maskBuffer;
          if (options.generateMask) {
            options.generateMask(mask);
          } else {
            if (randomPoolPointer === RANDOM_POOL_SIZE) {
              if (randomPool === void 0) {
                randomPool = Buffer.alloc(RANDOM_POOL_SIZE);
              }
              randomFillSync(randomPool, 0, RANDOM_POOL_SIZE);
              randomPoolPointer = 0;
            }
            mask[0] = randomPool[randomPoolPointer++];
            mask[1] = randomPool[randomPoolPointer++];
            mask[2] = randomPool[randomPoolPointer++];
            mask[3] = randomPool[randomPoolPointer++];
          }
          skipMasking = (mask[0] | mask[1] | mask[2] | mask[3]) === 0;
          offset = 6;
        }
        let dataLength;
        if (typeof data === "string") {
          if ((!options.mask || skipMasking) && options[kByteLength] !== void 0) {
            dataLength = options[kByteLength];
          } else {
            data = Buffer.from(data);
            dataLength = data.length;
          }
        } else {
          dataLength = data.length;
          merge = options.mask && options.readOnly && !skipMasking;
        }
        let payloadLength = dataLength;
        if (dataLength >= 65536) {
          offset += 8;
          payloadLength = 127;
        } else if (dataLength > 125) {
          offset += 2;
          payloadLength = 126;
        }
        const target = Buffer.allocUnsafe(merge ? dataLength + offset : offset);
        target[0] = options.fin ? options.opcode | 128 : options.opcode;
        if (options.rsv1) target[0] |= 64;
        target[1] = payloadLength;
        if (payloadLength === 126) {
          target.writeUInt16BE(dataLength, 2);
        } else if (payloadLength === 127) {
          target[2] = target[3] = 0;
          target.writeUIntBE(dataLength, 4, 6);
        }
        if (!options.mask) return [target, data];
        target[1] |= 128;
        target[offset - 4] = mask[0];
        target[offset - 3] = mask[1];
        target[offset - 2] = mask[2];
        target[offset - 1] = mask[3];
        if (skipMasking) return [target, data];
        if (merge) {
          applyMask(data, mask, target, offset, dataLength);
          return [target];
        }
        applyMask(data, mask, data, 0, dataLength);
        return [target, data];
      }
      /**
       * Sends a close message to the other peer.
       *
       * @param {Number} [code] The status code component of the body
       * @param {(String|Buffer)} [data] The message component of the body
       * @param {Boolean} [mask=false] Specifies whether or not to mask the message
       * @param {Function} [cb] Callback
       * @public
       */
      close(code, data, mask, cb) {
        let buf;
        if (code === void 0) {
          buf = EMPTY_BUFFER;
        } else if (typeof code !== "number" || !isValidStatusCode(code)) {
          throw new TypeError("First argument must be a valid error code number");
        } else if (data === void 0 || !data.length) {
          buf = Buffer.allocUnsafe(2);
          buf.writeUInt16BE(code, 0);
        } else {
          const length = Buffer.byteLength(data);
          if (length > 123) {
            throw new RangeError("The message must not be greater than 123 bytes");
          }
          buf = Buffer.allocUnsafe(2 + length);
          buf.writeUInt16BE(code, 0);
          if (typeof data === "string") {
            buf.write(data, 2);
          } else if (isUint8Array(data)) {
            buf.set(data, 2);
          } else {
            throw new TypeError("Second argument must be a string or a Uint8Array");
          }
        }
        const options = {
          [kByteLength]: buf.length,
          fin: true,
          generateMask: this._generateMask,
          mask,
          maskBuffer: this._maskBuffer,
          opcode: 8,
          readOnly: false,
          rsv1: false
        };
        if (this._state !== DEFAULT) {
          this.enqueue([this.dispatch, buf, false, options, cb]);
        } else {
          this.sendFrame(_Sender.frame(buf, options), cb);
        }
      }
      /**
       * Sends a ping message to the other peer.
       *
       * @param {*} data The message to send
       * @param {Boolean} [mask=false] Specifies whether or not to mask `data`
       * @param {Function} [cb] Callback
       * @public
       */
      ping(data, mask, cb) {
        let byteLength;
        let readOnly;
        if (typeof data === "string") {
          byteLength = Buffer.byteLength(data);
          readOnly = false;
        } else if (isBlob(data)) {
          byteLength = data.size;
          readOnly = false;
        } else {
          data = toBuffer(data);
          byteLength = data.length;
          readOnly = toBuffer.readOnly;
        }
        if (byteLength > 125) {
          throw new RangeError("The data size must not be greater than 125 bytes");
        }
        const options = {
          [kByteLength]: byteLength,
          fin: true,
          generateMask: this._generateMask,
          mask,
          maskBuffer: this._maskBuffer,
          opcode: 9,
          readOnly,
          rsv1: false
        };
        if (isBlob(data)) {
          if (this._state !== DEFAULT) {
            this.enqueue([this.getBlobData, data, false, options, cb]);
          } else {
            this.getBlobData(data, false, options, cb);
          }
        } else if (this._state !== DEFAULT) {
          this.enqueue([this.dispatch, data, false, options, cb]);
        } else {
          this.sendFrame(_Sender.frame(data, options), cb);
        }
      }
      /**
       * Sends a pong message to the other peer.
       *
       * @param {*} data The message to send
       * @param {Boolean} [mask=false] Specifies whether or not to mask `data`
       * @param {Function} [cb] Callback
       * @public
       */
      pong(data, mask, cb) {
        let byteLength;
        let readOnly;
        if (typeof data === "string") {
          byteLength = Buffer.byteLength(data);
          readOnly = false;
        } else if (isBlob(data)) {
          byteLength = data.size;
          readOnly = false;
        } else {
          data = toBuffer(data);
          byteLength = data.length;
          readOnly = toBuffer.readOnly;
        }
        if (byteLength > 125) {
          throw new RangeError("The data size must not be greater than 125 bytes");
        }
        const options = {
          [kByteLength]: byteLength,
          fin: true,
          generateMask: this._generateMask,
          mask,
          maskBuffer: this._maskBuffer,
          opcode: 10,
          readOnly,
          rsv1: false
        };
        if (isBlob(data)) {
          if (this._state !== DEFAULT) {
            this.enqueue([this.getBlobData, data, false, options, cb]);
          } else {
            this.getBlobData(data, false, options, cb);
          }
        } else if (this._state !== DEFAULT) {
          this.enqueue([this.dispatch, data, false, options, cb]);
        } else {
          this.sendFrame(_Sender.frame(data, options), cb);
        }
      }
      /**
       * Sends a data message to the other peer.
       *
       * @param {*} data The message to send
       * @param {Object} options Options object
       * @param {Boolean} [options.binary=false] Specifies whether `data` is binary
       *     or text
       * @param {Boolean} [options.compress=false] Specifies whether or not to
       *     compress `data`
       * @param {Boolean} [options.fin=false] Specifies whether the fragment is the
       *     last one
       * @param {Boolean} [options.mask=false] Specifies whether or not to mask
       *     `data`
       * @param {Function} [cb] Callback
       * @public
       */
      send(data, options, cb) {
        const perMessageDeflate = this._extensions[PerMessageDeflate2.extensionName];
        let opcode = options.binary ? 2 : 1;
        let rsv1 = options.compress;
        let byteLength;
        let readOnly;
        if (typeof data === "string") {
          byteLength = Buffer.byteLength(data);
          readOnly = false;
        } else if (isBlob(data)) {
          byteLength = data.size;
          readOnly = false;
        } else {
          data = toBuffer(data);
          byteLength = data.length;
          readOnly = toBuffer.readOnly;
        }
        if (this._firstFragment) {
          this._firstFragment = false;
          if (rsv1 && perMessageDeflate && perMessageDeflate.params[perMessageDeflate._isServer ? "server_no_context_takeover" : "client_no_context_takeover"]) {
            rsv1 = byteLength >= perMessageDeflate._threshold;
          }
          this._compress = rsv1;
        } else {
          rsv1 = false;
          opcode = 0;
        }
        if (options.fin) this._firstFragment = true;
        const opts = {
          [kByteLength]: byteLength,
          fin: options.fin,
          generateMask: this._generateMask,
          mask: options.mask,
          maskBuffer: this._maskBuffer,
          opcode,
          readOnly,
          rsv1
        };
        if (isBlob(data)) {
          if (this._state !== DEFAULT) {
            this.enqueue([this.getBlobData, data, this._compress, opts, cb]);
          } else {
            this.getBlobData(data, this._compress, opts, cb);
          }
        } else if (this._state !== DEFAULT) {
          this.enqueue([this.dispatch, data, this._compress, opts, cb]);
        } else {
          this.dispatch(data, this._compress, opts, cb);
        }
      }
      /**
       * Gets the contents of a blob as binary data.
       *
       * @param {Blob} blob The blob
       * @param {Boolean} [compress=false] Specifies whether or not to compress
       *     the data
       * @param {Object} options Options object
       * @param {Boolean} [options.fin=false] Specifies whether or not to set the
       *     FIN bit
       * @param {Function} [options.generateMask] The function used to generate the
       *     masking key
       * @param {Boolean} [options.mask=false] Specifies whether or not to mask
       *     `data`
       * @param {Buffer} [options.maskBuffer] The buffer used to store the masking
       *     key
       * @param {Number} options.opcode The opcode
       * @param {Boolean} [options.readOnly=false] Specifies whether `data` can be
       *     modified
       * @param {Boolean} [options.rsv1=false] Specifies whether or not to set the
       *     RSV1 bit
       * @param {Function} [cb] Callback
       * @private
       */
      getBlobData(blob, compress, options, cb) {
        this._bufferedBytes += options[kByteLength];
        this._state = GET_BLOB_DATA;
        blob.arrayBuffer().then((arrayBuffer) => {
          if (this._socket.destroyed) {
            const err = new Error(
              "The socket was closed while the blob was being read"
            );
            process.nextTick(callCallbacks, this, err, cb);
            return;
          }
          this._bufferedBytes -= options[kByteLength];
          const data = toBuffer(arrayBuffer);
          if (!compress) {
            this._state = DEFAULT;
            this.sendFrame(_Sender.frame(data, options), cb);
            this.dequeue();
          } else {
            this.dispatch(data, compress, options, cb);
          }
        }).catch((err) => {
          process.nextTick(onError, this, err, cb);
        });
      }
      /**
       * Dispatches a message.
       *
       * @param {(Buffer|String)} data The message to send
       * @param {Boolean} [compress=false] Specifies whether or not to compress
       *     `data`
       * @param {Object} options Options object
       * @param {Boolean} [options.fin=false] Specifies whether or not to set the
       *     FIN bit
       * @param {Function} [options.generateMask] The function used to generate the
       *     masking key
       * @param {Boolean} [options.mask=false] Specifies whether or not to mask
       *     `data`
       * @param {Buffer} [options.maskBuffer] The buffer used to store the masking
       *     key
       * @param {Number} options.opcode The opcode
       * @param {Boolean} [options.readOnly=false] Specifies whether `data` can be
       *     modified
       * @param {Boolean} [options.rsv1=false] Specifies whether or not to set the
       *     RSV1 bit
       * @param {Function} [cb] Callback
       * @private
       */
      dispatch(data, compress, options, cb) {
        if (!compress) {
          this.sendFrame(_Sender.frame(data, options), cb);
          return;
        }
        const perMessageDeflate = this._extensions[PerMessageDeflate2.extensionName];
        this._bufferedBytes += options[kByteLength];
        this._state = DEFLATING;
        perMessageDeflate.compress(data, options.fin, (_, buf) => {
          if (this._socket.destroyed) {
            const err = new Error(
              "The socket was closed while data was being compressed"
            );
            callCallbacks(this, err, cb);
            return;
          }
          this._bufferedBytes -= options[kByteLength];
          this._state = DEFAULT;
          options.readOnly = false;
          this.sendFrame(_Sender.frame(buf, options), cb);
          this.dequeue();
        });
      }
      /**
       * Executes queued send operations.
       *
       * @private
       */
      dequeue() {
        while (this._state === DEFAULT && this._queue.length) {
          const params = this._queue.shift();
          this._bufferedBytes -= params[3][kByteLength];
          Reflect.apply(params[0], this, params.slice(1));
        }
      }
      /**
       * Enqueues a send operation.
       *
       * @param {Array} params Send operation parameters.
       * @private
       */
      enqueue(params) {
        this._bufferedBytes += params[3][kByteLength];
        this._queue.push(params);
      }
      /**
       * Sends a frame.
       *
       * @param {(Buffer | String)[]} list The frame to send
       * @param {Function} [cb] Callback
       * @private
       */
      sendFrame(list, cb) {
        if (list.length === 2) {
          this._socket.cork();
          this._socket.write(list[0]);
          this._socket.write(list[1], cb);
          this._socket.uncork();
        } else {
          this._socket.write(list[0], cb);
        }
      }
    };
    module.exports = Sender2;
    function callCallbacks(sender, err, cb) {
      if (typeof cb === "function") cb(err);
      for (let i = 0; i < sender._queue.length; i++) {
        const params = sender._queue[i];
        const callback = params[params.length - 1];
        if (typeof callback === "function") callback(err);
      }
    }
    function onError(sender, err, cb) {
      callCallbacks(sender, err, cb);
      sender.onerror(err);
    }
  }
});

// node_modules/ws/lib/event-target.js
var require_event_target = __commonJS({
  "node_modules/ws/lib/event-target.js"(exports, module) {
    "use strict";
    var { kForOnEventAttribute, kListener } = require_constants();
    var kCode = Symbol("kCode");
    var kData = Symbol("kData");
    var kError = Symbol("kError");
    var kMessage = Symbol("kMessage");
    var kReason = Symbol("kReason");
    var kTarget = Symbol("kTarget");
    var kType = Symbol("kType");
    var kWasClean = Symbol("kWasClean");
    var Event = class {
      /**
       * Create a new `Event`.
       *
       * @param {String} type The name of the event
       * @throws {TypeError} If the `type` argument is not specified
       */
      constructor(type) {
        this[kTarget] = null;
        this[kType] = type;
      }
      /**
       * @type {*}
       */
      get target() {
        return this[kTarget];
      }
      /**
       * @type {String}
       */
      get type() {
        return this[kType];
      }
    };
    Object.defineProperty(Event.prototype, "target", { enumerable: true });
    Object.defineProperty(Event.prototype, "type", { enumerable: true });
    var CloseEvent = class extends Event {
      /**
       * Create a new `CloseEvent`.
       *
       * @param {String} type The name of the event
       * @param {Object} [options] A dictionary object that allows for setting
       *     attributes via object members of the same name
       * @param {Number} [options.code=0] The status code explaining why the
       *     connection was closed
       * @param {String} [options.reason=''] A human-readable string explaining why
       *     the connection was closed
       * @param {Boolean} [options.wasClean=false] Indicates whether or not the
       *     connection was cleanly closed
       */
      constructor(type, options = {}) {
        super(type);
        this[kCode] = options.code === void 0 ? 0 : options.code;
        this[kReason] = options.reason === void 0 ? "" : options.reason;
        this[kWasClean] = options.wasClean === void 0 ? false : options.wasClean;
      }
      /**
       * @type {Number}
       */
      get code() {
        return this[kCode];
      }
      /**
       * @type {String}
       */
      get reason() {
        return this[kReason];
      }
      /**
       * @type {Boolean}
       */
      get wasClean() {
        return this[kWasClean];
      }
    };
    Object.defineProperty(CloseEvent.prototype, "code", { enumerable: true });
    Object.defineProperty(CloseEvent.prototype, "reason", { enumerable: true });
    Object.defineProperty(CloseEvent.prototype, "wasClean", { enumerable: true });
    var ErrorEvent = class extends Event {
      /**
       * Create a new `ErrorEvent`.
       *
       * @param {String} type The name of the event
       * @param {Object} [options] A dictionary object that allows for setting
       *     attributes via object members of the same name
       * @param {*} [options.error=null] The error that generated this event
       * @param {String} [options.message=''] The error message
       */
      constructor(type, options = {}) {
        super(type);
        this[kError] = options.error === void 0 ? null : options.error;
        this[kMessage] = options.message === void 0 ? "" : options.message;
      }
      /**
       * @type {*}
       */
      get error() {
        return this[kError];
      }
      /**
       * @type {String}
       */
      get message() {
        return this[kMessage];
      }
    };
    Object.defineProperty(ErrorEvent.prototype, "error", { enumerable: true });
    Object.defineProperty(ErrorEvent.prototype, "message", { enumerable: true });
    var MessageEvent = class extends Event {
      /**
       * Create a new `MessageEvent`.
       *
       * @param {String} type The name of the event
       * @param {Object} [options] A dictionary object that allows for setting
       *     attributes via object members of the same name
       * @param {*} [options.data=null] The message content
       */
      constructor(type, options = {}) {
        super(type);
        this[kData] = options.data === void 0 ? null : options.data;
      }
      /**
       * @type {*}
       */
      get data() {
        return this[kData];
      }
    };
    Object.defineProperty(MessageEvent.prototype, "data", { enumerable: true });
    var EventTarget = {
      /**
       * Register an event listener.
       *
       * @param {String} type A string representing the event type to listen for
       * @param {(Function|Object)} handler The listener to add
       * @param {Object} [options] An options object specifies characteristics about
       *     the event listener
       * @param {Boolean} [options.once=false] A `Boolean` indicating that the
       *     listener should be invoked at most once after being added. If `true`,
       *     the listener would be automatically removed when invoked.
       * @public
       */
      addEventListener(type, handler, options = {}) {
        for (const listener of this.listeners(type)) {
          if (!options[kForOnEventAttribute] && listener[kListener] === handler && !listener[kForOnEventAttribute]) {
            return;
          }
        }
        let wrapper;
        if (type === "message") {
          wrapper = function onMessage(data, isBinary) {
            const event = new MessageEvent("message", {
              data: isBinary ? data : data.toString()
            });
            event[kTarget] = this;
            callListener(handler, this, event);
          };
        } else if (type === "close") {
          wrapper = function onClose(code, message) {
            const event = new CloseEvent("close", {
              code,
              reason: message.toString(),
              wasClean: this._closeFrameReceived && this._closeFrameSent
            });
            event[kTarget] = this;
            callListener(handler, this, event);
          };
        } else if (type === "error") {
          wrapper = function onError(error) {
            const event = new ErrorEvent("error", {
              error,
              message: error.message
            });
            event[kTarget] = this;
            callListener(handler, this, event);
          };
        } else if (type === "open") {
          wrapper = function onOpen() {
            const event = new Event("open");
            event[kTarget] = this;
            callListener(handler, this, event);
          };
        } else {
          return;
        }
        wrapper[kForOnEventAttribute] = !!options[kForOnEventAttribute];
        wrapper[kListener] = handler;
        if (options.once) {
          this.once(type, wrapper);
        } else {
          this.on(type, wrapper);
        }
      },
      /**
       * Remove an event listener.
       *
       * @param {String} type A string representing the event type to remove
       * @param {(Function|Object)} handler The listener to remove
       * @public
       */
      removeEventListener(type, handler) {
        for (const listener of this.listeners(type)) {
          if (listener[kListener] === handler && !listener[kForOnEventAttribute]) {
            this.removeListener(type, listener);
            break;
          }
        }
      }
    };
    module.exports = {
      CloseEvent,
      ErrorEvent,
      Event,
      EventTarget,
      MessageEvent
    };
    function callListener(listener, thisArg, event) {
      if (typeof listener === "object" && listener.handleEvent) {
        listener.handleEvent.call(listener, event);
      } else {
        listener.call(thisArg, event);
      }
    }
  }
});

// node_modules/ws/lib/extension.js
var require_extension = __commonJS({
  "node_modules/ws/lib/extension.js"(exports, module) {
    "use strict";
    var { tokenChars } = require_validation();
    function push(dest, name, elem) {
      if (dest[name] === void 0) dest[name] = [elem];
      else dest[name].push(elem);
    }
    function parse(header) {
      const offers = /* @__PURE__ */ Object.create(null);
      let params = /* @__PURE__ */ Object.create(null);
      let mustUnescape = false;
      let isEscaping = false;
      let inQuotes = false;
      let extensionName;
      let paramName;
      let start = -1;
      let code = -1;
      let end = -1;
      let i = 0;
      for (; i < header.length; i++) {
        code = header.charCodeAt(i);
        if (extensionName === void 0) {
          if (end === -1 && tokenChars[code] === 1) {
            if (start === -1) start = i;
          } else if (i !== 0 && (code === 32 || code === 9)) {
            if (end === -1 && start !== -1) end = i;
          } else if (code === 59 || code === 44) {
            if (start === -1) {
              throw new SyntaxError(`Unexpected character at index ${i}`);
            }
            if (end === -1) end = i;
            const name = header.slice(start, end);
            if (code === 44) {
              push(offers, name, params);
              params = /* @__PURE__ */ Object.create(null);
            } else {
              extensionName = name;
            }
            start = end = -1;
          } else {
            throw new SyntaxError(`Unexpected character at index ${i}`);
          }
        } else if (paramName === void 0) {
          if (end === -1 && tokenChars[code] === 1) {
            if (start === -1) start = i;
          } else if (code === 32 || code === 9) {
            if (end === -1 && start !== -1) end = i;
          } else if (code === 59 || code === 44) {
            if (start === -1) {
              throw new SyntaxError(`Unexpected character at index ${i}`);
            }
            if (end === -1) end = i;
            push(params, header.slice(start, end), true);
            if (code === 44) {
              push(offers, extensionName, params);
              params = /* @__PURE__ */ Object.create(null);
              extensionName = void 0;
            }
            start = end = -1;
          } else if (code === 61 && start !== -1 && end === -1) {
            paramName = header.slice(start, i);
            start = end = -1;
          } else {
            throw new SyntaxError(`Unexpected character at index ${i}`);
          }
        } else {
          if (isEscaping) {
            if (tokenChars[code] !== 1) {
              throw new SyntaxError(`Unexpected character at index ${i}`);
            }
            if (start === -1) start = i;
            else if (!mustUnescape) mustUnescape = true;
            isEscaping = false;
          } else if (inQuotes) {
            if (tokenChars[code] === 1) {
              if (start === -1) start = i;
            } else if (code === 34 && start !== -1) {
              inQuotes = false;
              end = i;
            } else if (code === 92) {
              isEscaping = true;
            } else {
              throw new SyntaxError(`Unexpected character at index ${i}`);
            }
          } else if (code === 34 && header.charCodeAt(i - 1) === 61) {
            inQuotes = true;
          } else if (end === -1 && tokenChars[code] === 1) {
            if (start === -1) start = i;
          } else if (start !== -1 && (code === 32 || code === 9)) {
            if (end === -1) end = i;
          } else if (code === 59 || code === 44) {
            if (start === -1) {
              throw new SyntaxError(`Unexpected character at index ${i}`);
            }
            if (end === -1) end = i;
            let value = header.slice(start, end);
            if (mustUnescape) {
              value = value.replace(/\\/g, "");
              mustUnescape = false;
            }
            push(params, paramName, value);
            if (code === 44) {
              push(offers, extensionName, params);
              params = /* @__PURE__ */ Object.create(null);
              extensionName = void 0;
            }
            paramName = void 0;
            start = end = -1;
          } else {
            throw new SyntaxError(`Unexpected character at index ${i}`);
          }
        }
      }
      if (start === -1 || inQuotes || code === 32 || code === 9) {
        throw new SyntaxError("Unexpected end of input");
      }
      if (end === -1) end = i;
      const token = header.slice(start, end);
      if (extensionName === void 0) {
        push(offers, token, params);
      } else {
        if (paramName === void 0) {
          push(params, token, true);
        } else if (mustUnescape) {
          push(params, paramName, token.replace(/\\/g, ""));
        } else {
          push(params, paramName, token);
        }
        push(offers, extensionName, params);
      }
      return offers;
    }
    function format(extensions) {
      return Object.keys(extensions).map((extension2) => {
        let configurations = extensions[extension2];
        if (!Array.isArray(configurations)) configurations = [configurations];
        return configurations.map((params) => {
          return [extension2].concat(
            Object.keys(params).map((k) => {
              let values = params[k];
              if (!Array.isArray(values)) values = [values];
              return values.map((v) => v === true ? k : `${k}=${v}`).join("; ");
            })
          ).join("; ");
        }).join(", ");
      }).join(", ");
    }
    module.exports = { format, parse };
  }
});

// node_modules/ws/lib/websocket.js
var require_websocket = __commonJS({
  "node_modules/ws/lib/websocket.js"(exports, module) {
    "use strict";
    var EventEmitter2 = __require("events");
    var https = __require("https");
    var http3 = __require("http");
    var net = __require("net");
    var tls = __require("tls");
    var { randomBytes, createHash } = __require("crypto");
    var { Duplex, Readable } = __require("stream");
    var { URL: URL2 } = __require("url");
    var PerMessageDeflate2 = require_permessage_deflate();
    var Receiver2 = require_receiver();
    var Sender2 = require_sender();
    var { isBlob } = require_validation();
    var {
      BINARY_TYPES,
      CLOSE_TIMEOUT,
      EMPTY_BUFFER,
      GUID,
      kForOnEventAttribute,
      kListener,
      kStatusCode,
      kWebSocket,
      NOOP
    } = require_constants();
    var {
      EventTarget: { addEventListener, removeEventListener }
    } = require_event_target();
    var { format, parse } = require_extension();
    var { toBuffer } = require_buffer_util();
    var kAborted = Symbol("kAborted");
    var protocolVersions = [8, 13];
    var readyStates = ["CONNECTING", "OPEN", "CLOSING", "CLOSED"];
    var subprotocolRegex = /^[!#$%&'*+\-.0-9A-Z^_`|a-z~]+$/;
    var WebSocket2 = class _WebSocket extends EventEmitter2 {
      /**
       * Create a new `WebSocket`.
       *
       * @param {(String|URL)} address The URL to which to connect
       * @param {(String|String[])} [protocols] The subprotocols
       * @param {Object} [options] Connection options
       */
      constructor(address, protocols, options) {
        super();
        this._binaryType = BINARY_TYPES[0];
        this._closeCode = 1006;
        this._closeFrameReceived = false;
        this._closeFrameSent = false;
        this._closeMessage = EMPTY_BUFFER;
        this._closeTimer = null;
        this._errorEmitted = false;
        this._extensions = {};
        this._paused = false;
        this._protocol = "";
        this._readyState = _WebSocket.CONNECTING;
        this._receiver = null;
        this._sender = null;
        this._socket = null;
        if (address !== null) {
          this._bufferedAmount = 0;
          this._isServer = false;
          this._redirects = 0;
          if (protocols === void 0) {
            protocols = [];
          } else if (!Array.isArray(protocols)) {
            if (typeof protocols === "object" && protocols !== null) {
              options = protocols;
              protocols = [];
            } else {
              protocols = [protocols];
            }
          }
          initAsClient(this, address, protocols, options);
        } else {
          this._autoPong = options.autoPong;
          this._closeTimeout = options.closeTimeout;
          this._isServer = true;
        }
      }
      /**
       * For historical reasons, the custom "nodebuffer" type is used by the default
       * instead of "blob".
       *
       * @type {String}
       */
      get binaryType() {
        return this._binaryType;
      }
      set binaryType(type) {
        if (!BINARY_TYPES.includes(type)) return;
        this._binaryType = type;
        if (this._receiver) this._receiver._binaryType = type;
      }
      /**
       * @type {Number}
       */
      get bufferedAmount() {
        if (!this._socket) return this._bufferedAmount;
        return this._socket._writableState.length + this._sender._bufferedBytes;
      }
      /**
       * @type {String}
       */
      get extensions() {
        return Object.keys(this._extensions).join();
      }
      /**
       * @type {Boolean}
       */
      get isPaused() {
        return this._paused;
      }
      /**
       * @type {Function}
       */
      /* istanbul ignore next */
      get onclose() {
        return null;
      }
      /**
       * @type {Function}
       */
      /* istanbul ignore next */
      get onerror() {
        return null;
      }
      /**
       * @type {Function}
       */
      /* istanbul ignore next */
      get onopen() {
        return null;
      }
      /**
       * @type {Function}
       */
      /* istanbul ignore next */
      get onmessage() {
        return null;
      }
      /**
       * @type {String}
       */
      get protocol() {
        return this._protocol;
      }
      /**
       * @type {Number}
       */
      get readyState() {
        return this._readyState;
      }
      /**
       * @type {String}
       */
      get url() {
        return this._url;
      }
      /**
       * Set up the socket and the internal resources.
       *
       * @param {Duplex} socket The network socket between the server and client
       * @param {Buffer} head The first packet of the upgraded stream
       * @param {Object} options Options object
       * @param {Boolean} [options.allowSynchronousEvents=false] Specifies whether
       *     any of the `'message'`, `'ping'`, and `'pong'` events can be emitted
       *     multiple times in the same tick
       * @param {Function} [options.generateMask] The function used to generate the
       *     masking key
       * @param {Number} [options.maxBufferedChunks=0] The maximum number of
       *     buffered data chunks
       * @param {Number} [options.maxFragments=0] The maximum number of message
       *     fragments
       * @param {Number} [options.maxPayload=0] The maximum allowed message size
       * @param {Boolean} [options.skipUTF8Validation=false] Specifies whether or
       *     not to skip UTF-8 validation for text and close messages
       * @private
       */
      setSocket(socket, head, options) {
        const receiver = new Receiver2({
          allowSynchronousEvents: options.allowSynchronousEvents,
          binaryType: this.binaryType,
          extensions: this._extensions,
          isServer: this._isServer,
          maxBufferedChunks: options.maxBufferedChunks,
          maxFragments: options.maxFragments,
          maxPayload: options.maxPayload,
          skipUTF8Validation: options.skipUTF8Validation
        });
        const sender = new Sender2(socket, this._extensions, options.generateMask);
        this._receiver = receiver;
        this._sender = sender;
        this._socket = socket;
        receiver[kWebSocket] = this;
        sender[kWebSocket] = this;
        socket[kWebSocket] = this;
        receiver.on("conclude", receiverOnConclude);
        receiver.on("drain", receiverOnDrain);
        receiver.on("error", receiverOnError);
        receiver.on("message", receiverOnMessage);
        receiver.on("ping", receiverOnPing);
        receiver.on("pong", receiverOnPong);
        sender.onerror = senderOnError;
        if (socket.setTimeout) socket.setTimeout(0);
        if (socket.setNoDelay) socket.setNoDelay();
        if (head.length > 0) socket.unshift(head);
        socket.on("close", socketOnClose);
        socket.on("data", socketOnData);
        socket.on("end", socketOnEnd);
        socket.on("error", socketOnError);
        this._readyState = _WebSocket.OPEN;
        this.emit("open");
      }
      /**
       * Emit the `'close'` event.
       *
       * @private
       */
      emitClose() {
        if (!this._socket) {
          this._readyState = _WebSocket.CLOSED;
          this.emit("close", this._closeCode, this._closeMessage);
          return;
        }
        if (this._extensions[PerMessageDeflate2.extensionName]) {
          this._extensions[PerMessageDeflate2.extensionName].cleanup();
        }
        this._receiver.removeAllListeners();
        this._readyState = _WebSocket.CLOSED;
        this.emit("close", this._closeCode, this._closeMessage);
      }
      /**
       * Start a closing handshake.
       *
       *          +----------+   +-----------+   +----------+
       *     - - -|ws.close()|-->|close frame|-->|ws.close()|- - -
       *    |     +----------+   +-----------+   +----------+     |
       *          +----------+   +-----------+         |
       * CLOSING  |ws.close()|<--|close frame|<--+-----+       CLOSING
       *          +----------+   +-----------+   |
       *    |           |                        |   +---+        |
       *                +------------------------+-->|fin| - - - -
       *    |         +---+                      |   +---+
       *     - - - - -|fin|<---------------------+
       *              +---+
       *
       * @param {Number} [code] Status code explaining why the connection is closing
       * @param {(String|Buffer)} [data] The reason why the connection is
       *     closing
       * @public
       */
      close(code, data) {
        if (this.readyState === _WebSocket.CLOSED) return;
        if (this.readyState === _WebSocket.CONNECTING) {
          const msg = "WebSocket was closed before the connection was established";
          abortHandshake(this, this._req, msg);
          return;
        }
        if (this.readyState === _WebSocket.CLOSING) {
          if (this._closeFrameSent && (this._closeFrameReceived || this._receiver._writableState.errorEmitted)) {
            this._socket.end();
          }
          return;
        }
        this._readyState = _WebSocket.CLOSING;
        this._sender.close(code, data, !this._isServer, (err) => {
          if (err) return;
          this._closeFrameSent = true;
          if (this._closeFrameReceived || this._receiver._writableState.errorEmitted) {
            this._socket.end();
          }
        });
        setCloseTimer(this);
      }
      /**
       * Pause the socket.
       *
       * @public
       */
      pause() {
        if (this.readyState === _WebSocket.CONNECTING || this.readyState === _WebSocket.CLOSED) {
          return;
        }
        this._paused = true;
        this._socket.pause();
      }
      /**
       * Send a ping.
       *
       * @param {*} [data] The data to send
       * @param {Boolean} [mask] Indicates whether or not to mask `data`
       * @param {Function} [cb] Callback which is executed when the ping is sent
       * @public
       */
      ping(data, mask, cb) {
        if (this.readyState === _WebSocket.CONNECTING) {
          throw new Error("WebSocket is not open: readyState 0 (CONNECTING)");
        }
        if (typeof data === "function") {
          cb = data;
          data = mask = void 0;
        } else if (typeof mask === "function") {
          cb = mask;
          mask = void 0;
        }
        if (typeof data === "number") data = data.toString();
        if (this.readyState !== _WebSocket.OPEN) {
          sendAfterClose(this, data, cb);
          return;
        }
        if (mask === void 0) mask = !this._isServer;
        this._sender.ping(data || EMPTY_BUFFER, mask, cb);
      }
      /**
       * Send a pong.
       *
       * @param {*} [data] The data to send
       * @param {Boolean} [mask] Indicates whether or not to mask `data`
       * @param {Function} [cb] Callback which is executed when the pong is sent
       * @public
       */
      pong(data, mask, cb) {
        if (this.readyState === _WebSocket.CONNECTING) {
          throw new Error("WebSocket is not open: readyState 0 (CONNECTING)");
        }
        if (typeof data === "function") {
          cb = data;
          data = mask = void 0;
        } else if (typeof mask === "function") {
          cb = mask;
          mask = void 0;
        }
        if (typeof data === "number") data = data.toString();
        if (this.readyState !== _WebSocket.OPEN) {
          sendAfterClose(this, data, cb);
          return;
        }
        if (mask === void 0) mask = !this._isServer;
        this._sender.pong(data || EMPTY_BUFFER, mask, cb);
      }
      /**
       * Resume the socket.
       *
       * @public
       */
      resume() {
        if (this.readyState === _WebSocket.CONNECTING || this.readyState === _WebSocket.CLOSED) {
          return;
        }
        this._paused = false;
        if (!this._receiver._writableState.needDrain) this._socket.resume();
      }
      /**
       * Send a data message.
       *
       * @param {*} data The message to send
       * @param {Object} [options] Options object
       * @param {Boolean} [options.binary] Specifies whether `data` is binary or
       *     text
       * @param {Boolean} [options.compress] Specifies whether or not to compress
       *     `data`
       * @param {Boolean} [options.fin=true] Specifies whether the fragment is the
       *     last one
       * @param {Boolean} [options.mask] Specifies whether or not to mask `data`
       * @param {Function} [cb] Callback which is executed when data is written out
       * @public
       */
      send(data, options, cb) {
        if (this.readyState === _WebSocket.CONNECTING) {
          throw new Error("WebSocket is not open: readyState 0 (CONNECTING)");
        }
        if (typeof options === "function") {
          cb = options;
          options = {};
        }
        if (typeof data === "number") data = data.toString();
        if (this.readyState !== _WebSocket.OPEN) {
          sendAfterClose(this, data, cb);
          return;
        }
        const opts = {
          binary: typeof data !== "string",
          mask: !this._isServer,
          compress: true,
          fin: true,
          ...options
        };
        if (!this._extensions[PerMessageDeflate2.extensionName]) {
          opts.compress = false;
        }
        this._sender.send(data || EMPTY_BUFFER, opts, cb);
      }
      /**
       * Forcibly close the connection.
       *
       * @public
       */
      terminate() {
        if (this.readyState === _WebSocket.CLOSED) return;
        if (this.readyState === _WebSocket.CONNECTING) {
          const msg = "WebSocket was closed before the connection was established";
          abortHandshake(this, this._req, msg);
          return;
        }
        if (this._socket) {
          this._readyState = _WebSocket.CLOSING;
          this._socket.destroy();
        }
      }
    };
    Object.defineProperty(WebSocket2, "CONNECTING", {
      enumerable: true,
      value: readyStates.indexOf("CONNECTING")
    });
    Object.defineProperty(WebSocket2.prototype, "CONNECTING", {
      enumerable: true,
      value: readyStates.indexOf("CONNECTING")
    });
    Object.defineProperty(WebSocket2, "OPEN", {
      enumerable: true,
      value: readyStates.indexOf("OPEN")
    });
    Object.defineProperty(WebSocket2.prototype, "OPEN", {
      enumerable: true,
      value: readyStates.indexOf("OPEN")
    });
    Object.defineProperty(WebSocket2, "CLOSING", {
      enumerable: true,
      value: readyStates.indexOf("CLOSING")
    });
    Object.defineProperty(WebSocket2.prototype, "CLOSING", {
      enumerable: true,
      value: readyStates.indexOf("CLOSING")
    });
    Object.defineProperty(WebSocket2, "CLOSED", {
      enumerable: true,
      value: readyStates.indexOf("CLOSED")
    });
    Object.defineProperty(WebSocket2.prototype, "CLOSED", {
      enumerable: true,
      value: readyStates.indexOf("CLOSED")
    });
    [
      "binaryType",
      "bufferedAmount",
      "extensions",
      "isPaused",
      "protocol",
      "readyState",
      "url"
    ].forEach((property) => {
      Object.defineProperty(WebSocket2.prototype, property, { enumerable: true });
    });
    ["open", "error", "close", "message"].forEach((method) => {
      Object.defineProperty(WebSocket2.prototype, `on${method}`, {
        enumerable: true,
        get() {
          for (const listener of this.listeners(method)) {
            if (listener[kForOnEventAttribute]) return listener[kListener];
          }
          return null;
        },
        set(handler) {
          for (const listener of this.listeners(method)) {
            if (listener[kForOnEventAttribute]) {
              this.removeListener(method, listener);
              break;
            }
          }
          if (typeof handler !== "function") return;
          this.addEventListener(method, handler, {
            [kForOnEventAttribute]: true
          });
        }
      });
    });
    WebSocket2.prototype.addEventListener = addEventListener;
    WebSocket2.prototype.removeEventListener = removeEventListener;
    module.exports = WebSocket2;
    function initAsClient(websocket, address, protocols, options) {
      const opts = {
        allowSynchronousEvents: true,
        autoPong: true,
        closeTimeout: CLOSE_TIMEOUT,
        protocolVersion: protocolVersions[1],
        maxBufferedChunks: 256 * 1024,
        maxFragments: 16 * 1024,
        maxPayload: 100 * 1024 * 1024,
        skipUTF8Validation: false,
        perMessageDeflate: true,
        followRedirects: false,
        maxRedirects: 10,
        ...options,
        socketPath: void 0,
        hostname: void 0,
        protocol: void 0,
        timeout: void 0,
        method: "GET",
        host: void 0,
        path: void 0,
        port: void 0
      };
      websocket._autoPong = opts.autoPong;
      websocket._closeTimeout = opts.closeTimeout;
      if (!protocolVersions.includes(opts.protocolVersion)) {
        throw new RangeError(
          `Unsupported protocol version: ${opts.protocolVersion} (supported versions: ${protocolVersions.join(", ")})`
        );
      }
      let parsedUrl;
      if (address instanceof URL2) {
        parsedUrl = address;
      } else {
        try {
          parsedUrl = new URL2(address);
        } catch {
          throw new SyntaxError(`Invalid URL: ${address}`);
        }
      }
      if (parsedUrl.protocol === "http:") {
        parsedUrl.protocol = "ws:";
      } else if (parsedUrl.protocol === "https:") {
        parsedUrl.protocol = "wss:";
      }
      websocket._url = parsedUrl.href;
      const isSecure = parsedUrl.protocol === "wss:";
      const isIpcUrl = parsedUrl.protocol === "ws+unix:";
      let invalidUrlMessage;
      if (parsedUrl.protocol !== "ws:" && !isSecure && !isIpcUrl) {
        invalidUrlMessage = `The URL's protocol must be one of "ws:", "wss:", "http:", "https:", or "ws+unix:"`;
      } else if (isIpcUrl && !parsedUrl.pathname) {
        invalidUrlMessage = "The URL's pathname is empty";
      } else if (parsedUrl.hash) {
        invalidUrlMessage = "The URL contains a fragment identifier";
      }
      if (invalidUrlMessage) {
        const err = new SyntaxError(invalidUrlMessage);
        if (websocket._redirects === 0) {
          throw err;
        } else {
          emitErrorAndClose(websocket, err);
          return;
        }
      }
      const defaultPort = isSecure ? 443 : 80;
      const key = randomBytes(16).toString("base64");
      const request = isSecure ? https.request : http3.request;
      const protocolSet = /* @__PURE__ */ new Set();
      let perMessageDeflate;
      opts.createConnection = opts.createConnection || (isSecure ? tlsConnect : netConnect);
      opts.defaultPort = opts.defaultPort || defaultPort;
      opts.port = parsedUrl.port || defaultPort;
      opts.host = parsedUrl.hostname.startsWith("[") ? parsedUrl.hostname.slice(1, -1) : parsedUrl.hostname;
      opts.headers = {
        ...opts.headers,
        "Sec-WebSocket-Version": opts.protocolVersion,
        "Sec-WebSocket-Key": key,
        Connection: "Upgrade",
        Upgrade: "websocket"
      };
      opts.path = parsedUrl.pathname + parsedUrl.search;
      opts.timeout = opts.handshakeTimeout;
      if (opts.perMessageDeflate) {
        perMessageDeflate = new PerMessageDeflate2({
          ...opts.perMessageDeflate,
          isServer: false,
          maxPayload: opts.maxPayload
        });
        opts.headers["Sec-WebSocket-Extensions"] = format({
          [PerMessageDeflate2.extensionName]: perMessageDeflate.offer()
        });
      }
      if (protocols.length) {
        for (const protocol of protocols) {
          if (typeof protocol !== "string" || !subprotocolRegex.test(protocol) || protocolSet.has(protocol)) {
            throw new SyntaxError(
              "An invalid or duplicated subprotocol was specified"
            );
          }
          protocolSet.add(protocol);
        }
        opts.headers["Sec-WebSocket-Protocol"] = protocols.join(",");
      }
      if (opts.origin) {
        if (opts.protocolVersion < 13) {
          opts.headers["Sec-WebSocket-Origin"] = opts.origin;
        } else {
          opts.headers.Origin = opts.origin;
        }
      }
      if (parsedUrl.username || parsedUrl.password) {
        opts.auth = `${parsedUrl.username}:${parsedUrl.password}`;
      }
      if (isIpcUrl) {
        const parts = opts.path.split(":");
        opts.socketPath = parts[0];
        opts.path = parts[1];
      }
      let req;
      if (opts.followRedirects) {
        if (websocket._redirects === 0) {
          websocket._originalIpc = isIpcUrl;
          websocket._originalSecure = isSecure;
          websocket._originalHostOrSocketPath = isIpcUrl ? opts.socketPath : parsedUrl.host;
          const headers = options && options.headers;
          options = { ...options, headers: {} };
          if (headers) {
            for (const [key2, value] of Object.entries(headers)) {
              options.headers[key2.toLowerCase()] = value;
            }
          }
        } else if (websocket.listenerCount("redirect") === 0) {
          const isSameHost = isIpcUrl ? websocket._originalIpc ? opts.socketPath === websocket._originalHostOrSocketPath : false : websocket._originalIpc ? false : parsedUrl.host === websocket._originalHostOrSocketPath;
          if (!isSameHost || websocket._originalSecure && !isSecure) {
            delete opts.headers.authorization;
            delete opts.headers.cookie;
            if (!isSameHost) delete opts.headers.host;
            opts.auth = void 0;
          }
        }
        if (opts.auth && !options.headers.authorization) {
          options.headers.authorization = "Basic " + Buffer.from(opts.auth).toString("base64");
        }
        req = websocket._req = request(opts);
        if (websocket._redirects) {
          websocket.emit("redirect", websocket.url, req);
        }
      } else {
        req = websocket._req = request(opts);
      }
      if (opts.timeout) {
        req.on("timeout", () => {
          abortHandshake(websocket, req, "Opening handshake has timed out");
        });
      }
      req.on("error", (err) => {
        if (req === null || req[kAborted]) return;
        req = websocket._req = null;
        emitErrorAndClose(websocket, err);
      });
      req.on("response", (res) => {
        const location = res.headers.location;
        const statusCode = res.statusCode;
        if (location && opts.followRedirects && statusCode >= 300 && statusCode < 400) {
          if (++websocket._redirects > opts.maxRedirects) {
            abortHandshake(websocket, req, "Maximum redirects exceeded");
            return;
          }
          req.abort();
          let addr;
          try {
            addr = new URL2(location, address);
          } catch (e) {
            const err = new SyntaxError(`Invalid URL: ${location}`);
            emitErrorAndClose(websocket, err);
            return;
          }
          initAsClient(websocket, addr, protocols, options);
        } else if (!websocket.emit("unexpected-response", req, res)) {
          abortHandshake(
            websocket,
            req,
            `Unexpected server response: ${res.statusCode}`
          );
        }
      });
      req.on("upgrade", (res, socket, head) => {
        websocket.emit("upgrade", res);
        if (websocket.readyState !== WebSocket2.CONNECTING) return;
        req = websocket._req = null;
        const upgrade = res.headers.upgrade;
        if (upgrade === void 0 || upgrade.toLowerCase() !== "websocket") {
          abortHandshake(websocket, socket, "Invalid Upgrade header");
          return;
        }
        const digest = createHash("sha1").update(key + GUID).digest("base64");
        if (res.headers["sec-websocket-accept"] !== digest) {
          abortHandshake(websocket, socket, "Invalid Sec-WebSocket-Accept header");
          return;
        }
        const serverProt = res.headers["sec-websocket-protocol"];
        let protError;
        if (serverProt !== void 0) {
          if (!protocolSet.size) {
            protError = "Server sent a subprotocol but none was requested";
          } else if (!protocolSet.has(serverProt)) {
            protError = "Server sent an invalid subprotocol";
          }
        } else if (protocolSet.size) {
          protError = "Server sent no subprotocol";
        }
        if (protError) {
          abortHandshake(websocket, socket, protError);
          return;
        }
        if (serverProt) websocket._protocol = serverProt;
        const secWebSocketExtensions = res.headers["sec-websocket-extensions"];
        if (secWebSocketExtensions !== void 0) {
          if (!perMessageDeflate) {
            const message = "Server sent a Sec-WebSocket-Extensions header but no extension was requested";
            abortHandshake(websocket, socket, message);
            return;
          }
          let extensions;
          try {
            extensions = parse(secWebSocketExtensions);
          } catch (err) {
            const message = "Invalid Sec-WebSocket-Extensions header";
            abortHandshake(websocket, socket, message);
            return;
          }
          const extensionNames = Object.keys(extensions);
          if (extensionNames.length !== 1 || extensionNames[0] !== PerMessageDeflate2.extensionName) {
            const message = "Server indicated an extension that was not requested";
            abortHandshake(websocket, socket, message);
            return;
          }
          try {
            perMessageDeflate.accept(extensions[PerMessageDeflate2.extensionName]);
          } catch (err) {
            const message = "Invalid Sec-WebSocket-Extensions header";
            abortHandshake(websocket, socket, message);
            return;
          }
          websocket._extensions[PerMessageDeflate2.extensionName] = perMessageDeflate;
        }
        websocket.setSocket(socket, head, {
          allowSynchronousEvents: opts.allowSynchronousEvents,
          generateMask: opts.generateMask,
          maxBufferedChunks: opts.maxBufferedChunks,
          maxFragments: opts.maxFragments,
          maxPayload: opts.maxPayload,
          skipUTF8Validation: opts.skipUTF8Validation
        });
      });
      if (opts.finishRequest) {
        opts.finishRequest(req, websocket);
      } else {
        req.end();
      }
    }
    function emitErrorAndClose(websocket, err) {
      websocket._readyState = WebSocket2.CLOSING;
      websocket._errorEmitted = true;
      websocket.emit("error", err);
      websocket.emitClose();
    }
    function netConnect(options) {
      options.path = options.socketPath;
      return net.connect(options);
    }
    function tlsConnect(options) {
      options.path = void 0;
      if (!options.servername && options.servername !== "") {
        options.servername = net.isIP(options.host) ? "" : options.host;
      }
      return tls.connect(options);
    }
    function abortHandshake(websocket, stream, message) {
      websocket._readyState = WebSocket2.CLOSING;
      const err = new Error(message);
      Error.captureStackTrace(err, abortHandshake);
      if (stream.setHeader) {
        stream[kAborted] = true;
        stream.abort();
        if (stream.socket && !stream.socket.destroyed) {
          stream.socket.destroy();
        }
        process.nextTick(emitErrorAndClose, websocket, err);
      } else {
        stream.destroy(err);
        stream.once("error", websocket.emit.bind(websocket, "error"));
        stream.once("close", websocket.emitClose.bind(websocket));
      }
    }
    function sendAfterClose(websocket, data, cb) {
      if (data) {
        const length = isBlob(data) ? data.size : toBuffer(data).length;
        if (websocket._socket) websocket._sender._bufferedBytes += length;
        else websocket._bufferedAmount += length;
      }
      if (cb) {
        const err = new Error(
          `WebSocket is not open: readyState ${websocket.readyState} (${readyStates[websocket.readyState]})`
        );
        process.nextTick(cb, err);
      }
    }
    function receiverOnConclude(code, reason) {
      const websocket = this[kWebSocket];
      websocket._closeFrameReceived = true;
      websocket._closeMessage = reason;
      websocket._closeCode = code;
      if (websocket._socket[kWebSocket] === void 0) return;
      websocket._socket.removeListener("data", socketOnData);
      process.nextTick(resume, websocket._socket);
      if (code === 1005) websocket.close();
      else websocket.close(code, reason);
    }
    function receiverOnDrain() {
      const websocket = this[kWebSocket];
      if (!websocket.isPaused) websocket._socket.resume();
    }
    function receiverOnError(err) {
      const websocket = this[kWebSocket];
      if (websocket._socket[kWebSocket] !== void 0) {
        websocket._socket.removeListener("data", socketOnData);
        process.nextTick(resume, websocket._socket);
        websocket.close(err[kStatusCode]);
      }
      if (!websocket._errorEmitted) {
        websocket._errorEmitted = true;
        websocket.emit("error", err);
      }
    }
    function receiverOnFinish() {
      this[kWebSocket].emitClose();
    }
    function receiverOnMessage(data, isBinary) {
      this[kWebSocket].emit("message", data, isBinary);
    }
    function receiverOnPing(data) {
      const websocket = this[kWebSocket];
      if (websocket._autoPong) websocket.pong(data, !this._isServer, NOOP);
      websocket.emit("ping", data);
    }
    function receiverOnPong(data) {
      this[kWebSocket].emit("pong", data);
    }
    function resume(stream) {
      stream.resume();
    }
    function senderOnError(err) {
      const websocket = this[kWebSocket];
      if (websocket.readyState === WebSocket2.CLOSED) return;
      if (websocket.readyState === WebSocket2.OPEN) {
        websocket._readyState = WebSocket2.CLOSING;
        setCloseTimer(websocket);
      }
      this._socket.end();
      if (!websocket._errorEmitted) {
        websocket._errorEmitted = true;
        websocket.emit("error", err);
      }
    }
    function setCloseTimer(websocket) {
      websocket._closeTimer = setTimeout(
        websocket._socket.destroy.bind(websocket._socket),
        websocket._closeTimeout
      );
    }
    function socketOnClose() {
      const websocket = this[kWebSocket];
      this.removeListener("close", socketOnClose);
      this.removeListener("data", socketOnData);
      this.removeListener("end", socketOnEnd);
      websocket._readyState = WebSocket2.CLOSING;
      if (!this._readableState.endEmitted && !websocket._closeFrameReceived && !websocket._receiver._writableState.errorEmitted && this._readableState.length !== 0) {
        const chunk = this.read(this._readableState.length);
        websocket._receiver.write(chunk);
      }
      websocket._receiver.end();
      this[kWebSocket] = void 0;
      clearTimeout(websocket._closeTimer);
      if (websocket._receiver._writableState.finished || websocket._receiver._writableState.errorEmitted) {
        websocket.emitClose();
      } else {
        websocket._receiver.on("error", receiverOnFinish);
        websocket._receiver.on("finish", receiverOnFinish);
      }
    }
    function socketOnData(chunk) {
      if (!this[kWebSocket]._receiver.write(chunk)) {
        this.pause();
      }
    }
    function socketOnEnd() {
      const websocket = this[kWebSocket];
      websocket._readyState = WebSocket2.CLOSING;
      websocket._receiver.end();
      this.end();
    }
    function socketOnError() {
      const websocket = this[kWebSocket];
      this.removeListener("error", socketOnError);
      this.on("error", NOOP);
      if (websocket) {
        websocket._readyState = WebSocket2.CLOSING;
        this.destroy();
      }
    }
  }
});

// node_modules/ws/lib/stream.js
var require_stream = __commonJS({
  "node_modules/ws/lib/stream.js"(exports, module) {
    "use strict";
    var WebSocket2 = require_websocket();
    var { Duplex } = __require("stream");
    function emitClose(stream) {
      stream.emit("close");
    }
    function duplexOnEnd() {
      if (!this.destroyed && this._writableState.finished) {
        this.destroy();
      }
    }
    function duplexOnError(err) {
      this.removeListener("error", duplexOnError);
      this.destroy();
      if (this.listenerCount("error") === 0) {
        this.emit("error", err);
      }
    }
    function createWebSocketStream2(ws, options) {
      let terminateOnDestroy = true;
      const duplex = new Duplex({
        ...options,
        autoDestroy: false,
        emitClose: false,
        objectMode: false,
        writableObjectMode: false
      });
      ws.on("message", function message(msg, isBinary) {
        const data = !isBinary && duplex._readableState.objectMode ? msg.toString() : msg;
        if (!duplex.push(data)) ws.pause();
      });
      ws.once("error", function error(err) {
        if (duplex.destroyed) return;
        terminateOnDestroy = false;
        duplex.destroy(err);
      });
      ws.once("close", function close() {
        if (duplex.destroyed) return;
        duplex.push(null);
      });
      duplex._destroy = function(err, callback) {
        if (ws.readyState === ws.CLOSED) {
          callback(err);
          process.nextTick(emitClose, duplex);
          return;
        }
        let called = false;
        ws.once("error", function error(err2) {
          called = true;
          callback(err2);
        });
        ws.once("close", function close() {
          if (!called) callback(err);
          process.nextTick(emitClose, duplex);
        });
        if (terminateOnDestroy) ws.terminate();
      };
      duplex._final = function(callback) {
        if (ws.readyState === ws.CONNECTING) {
          ws.once("open", function open() {
            duplex._final(callback);
          });
          return;
        }
        if (ws._socket === null) return;
        if (ws._socket._writableState.finished) {
          callback();
          if (duplex._readableState.endEmitted) duplex.destroy();
        } else {
          ws._socket.once("finish", function finish() {
            callback();
          });
          ws.close();
        }
      };
      duplex._read = function() {
        if (ws.isPaused) ws.resume();
      };
      duplex._write = function(chunk, encoding, callback) {
        if (ws.readyState === ws.CONNECTING) {
          ws.once("open", function open() {
            duplex._write(chunk, encoding, callback);
          });
          return;
        }
        ws.send(chunk, callback);
      };
      duplex.on("end", duplexOnEnd);
      duplex.on("error", duplexOnError);
      return duplex;
    }
    module.exports = createWebSocketStream2;
  }
});

// node_modules/ws/lib/subprotocol.js
var require_subprotocol = __commonJS({
  "node_modules/ws/lib/subprotocol.js"(exports, module) {
    "use strict";
    var { tokenChars } = require_validation();
    function parse(header) {
      const protocols = /* @__PURE__ */ new Set();
      let start = -1;
      let end = -1;
      let i = 0;
      for (i; i < header.length; i++) {
        const code = header.charCodeAt(i);
        if (end === -1 && tokenChars[code] === 1) {
          if (start === -1) start = i;
        } else if (i !== 0 && (code === 32 || code === 9)) {
          if (end === -1 && start !== -1) end = i;
        } else if (code === 44) {
          if (start === -1) {
            throw new SyntaxError(`Unexpected character at index ${i}`);
          }
          if (end === -1) end = i;
          const protocol2 = header.slice(start, end);
          if (protocols.has(protocol2)) {
            throw new SyntaxError(`The "${protocol2}" subprotocol is duplicated`);
          }
          protocols.add(protocol2);
          start = end = -1;
        } else {
          throw new SyntaxError(`Unexpected character at index ${i}`);
        }
      }
      if (start === -1 || end !== -1) {
        throw new SyntaxError("Unexpected end of input");
      }
      const protocol = header.slice(start, i);
      if (protocols.has(protocol)) {
        throw new SyntaxError(`The "${protocol}" subprotocol is duplicated`);
      }
      protocols.add(protocol);
      return protocols;
    }
    module.exports = { parse };
  }
});

// node_modules/ws/lib/websocket-server.js
var require_websocket_server = __commonJS({
  "node_modules/ws/lib/websocket-server.js"(exports, module) {
    "use strict";
    var EventEmitter2 = __require("events");
    var http3 = __require("http");
    var { Duplex } = __require("stream");
    var { createHash } = __require("crypto");
    var extension2 = require_extension();
    var PerMessageDeflate2 = require_permessage_deflate();
    var subprotocol2 = require_subprotocol();
    var WebSocket2 = require_websocket();
    var { CLOSE_TIMEOUT, GUID, kWebSocket } = require_constants();
    var keyRegex = /^[+/0-9A-Za-z]{22}==$/;
    var RUNNING = 0;
    var CLOSING = 1;
    var CLOSED = 2;
    var WebSocketServer2 = class extends EventEmitter2 {
      /**
       * Create a `WebSocketServer` instance.
       *
       * @param {Object} options Configuration options
       * @param {Boolean} [options.allowSynchronousEvents=true] Specifies whether
       *     any of the `'message'`, `'ping'`, and `'pong'` events can be emitted
       *     multiple times in the same tick
       * @param {Boolean} [options.autoPong=true] Specifies whether or not to
       *     automatically send a pong in response to a ping
       * @param {Number} [options.backlog=511] The maximum length of the queue of
       *     pending connections
       * @param {Boolean} [options.clientTracking=true] Specifies whether or not to
       *     track clients
       * @param {Number} [options.closeTimeout=30000] Duration in milliseconds to
       *     wait for the closing handshake to finish after `websocket.close()` is
       *     called
       * @param {Function} [options.handleProtocols] A hook to handle protocols
       * @param {String} [options.host] The hostname where to bind the server
       * @param {Number} [options.maxBufferedChunks=262144] The maximum number of
       *     buffered data chunks
       * @param {Number} [options.maxFragments=16384] The maximum number of message
       *     fragments
       * @param {Number} [options.maxPayload=104857600] The maximum allowed message
       *     size
       * @param {Boolean} [options.noServer=false] Enable no server mode
       * @param {String} [options.path] Accept only connections matching this path
       * @param {(Boolean|Object)} [options.perMessageDeflate=false] Enable/disable
       *     permessage-deflate
       * @param {Number} [options.port] The port where to bind the server
       * @param {(http.Server|https.Server)} [options.server] A pre-created HTTP/S
       *     server to use
       * @param {Boolean} [options.skipUTF8Validation=false] Specifies whether or
       *     not to skip UTF-8 validation for text and close messages
       * @param {Function} [options.verifyClient] A hook to reject connections
       * @param {Function} [options.WebSocket=WebSocket] Specifies the `WebSocket`
       *     class to use. It must be the `WebSocket` class or class that extends it
       * @param {Function} [callback] A listener for the `listening` event
       */
      constructor(options, callback) {
        super();
        options = {
          allowSynchronousEvents: true,
          autoPong: true,
          maxBufferedChunks: 256 * 1024,
          maxFragments: 16 * 1024,
          maxPayload: 100 * 1024 * 1024,
          skipUTF8Validation: false,
          perMessageDeflate: false,
          handleProtocols: null,
          clientTracking: true,
          closeTimeout: CLOSE_TIMEOUT,
          verifyClient: null,
          noServer: false,
          backlog: null,
          // use default (511 as implemented in net.js)
          server: null,
          host: null,
          path: null,
          port: null,
          WebSocket: WebSocket2,
          ...options
        };
        if (options.port == null && !options.server && !options.noServer || options.port != null && (options.server || options.noServer) || options.server && options.noServer) {
          throw new TypeError(
            'One and only one of the "port", "server", or "noServer" options must be specified'
          );
        }
        if (options.port != null) {
          this._server = http3.createServer((req, res) => {
            const body = http3.STATUS_CODES[426];
            res.writeHead(426, {
              "Content-Length": body.length,
              "Content-Type": "text/plain"
            });
            res.end(body);
          });
          this._server.listen(
            options.port,
            options.host,
            options.backlog,
            callback
          );
        } else if (options.server) {
          this._server = options.server;
        }
        if (this._server) {
          const emitConnection = this.emit.bind(this, "connection");
          this._removeListeners = addListeners(this._server, {
            listening: this.emit.bind(this, "listening"),
            error: this.emit.bind(this, "error"),
            upgrade: (req, socket, head) => {
              this.handleUpgrade(req, socket, head, emitConnection);
            }
          });
        }
        if (options.perMessageDeflate === true) options.perMessageDeflate = {};
        if (options.clientTracking) {
          this.clients = /* @__PURE__ */ new Set();
          this._shouldEmitClose = false;
        }
        this.options = options;
        this._state = RUNNING;
      }
      /**
       * Returns the bound address, the address family name, and port of the server
       * as reported by the operating system if listening on an IP socket.
       * If the server is listening on a pipe or UNIX domain socket, the name is
       * returned as a string.
       *
       * @return {(Object|String|null)} The address of the server
       * @public
       */
      address() {
        if (this.options.noServer) {
          throw new Error('The server is operating in "noServer" mode');
        }
        if (!this._server) return null;
        return this._server.address();
      }
      /**
       * Stop the server from accepting new connections and emit the `'close'` event
       * when all existing connections are closed.
       *
       * @param {Function} [cb] A one-time listener for the `'close'` event
       * @public
       */
      close(cb) {
        if (this._state === CLOSED) {
          if (cb) {
            this.once("close", () => {
              cb(new Error("The server is not running"));
            });
          }
          process.nextTick(emitClose, this);
          return;
        }
        if (cb) this.once("close", cb);
        if (this._state === CLOSING) return;
        this._state = CLOSING;
        if (this.options.noServer || this.options.server) {
          if (this._server) {
            this._removeListeners();
            this._removeListeners = this._server = null;
          }
          if (this.clients) {
            if (!this.clients.size) {
              process.nextTick(emitClose, this);
            } else {
              this._shouldEmitClose = true;
            }
          } else {
            process.nextTick(emitClose, this);
          }
        } else {
          const server = this._server;
          this._removeListeners();
          this._removeListeners = this._server = null;
          server.close(() => {
            emitClose(this);
          });
        }
      }
      /**
       * See if a given request should be handled by this server instance.
       *
       * @param {http.IncomingMessage} req Request object to inspect
       * @return {Boolean} `true` if the request is valid, else `false`
       * @public
       */
      shouldHandle(req) {
        if (this.options.path) {
          const index = req.url.indexOf("?");
          const pathname = index !== -1 ? req.url.slice(0, index) : req.url;
          if (pathname !== this.options.path) return false;
        }
        return true;
      }
      /**
       * Handle a HTTP Upgrade request.
       *
       * @param {http.IncomingMessage} req The request object
       * @param {Duplex} socket The network socket between the server and client
       * @param {Buffer} head The first packet of the upgraded stream
       * @param {Function} cb Callback
       * @public
       */
      handleUpgrade(req, socket, head, cb) {
        socket.on("error", socketOnError);
        const key = req.headers["sec-websocket-key"];
        const upgrade = req.headers.upgrade;
        const version = +req.headers["sec-websocket-version"];
        if (req.method !== "GET") {
          const message = "Invalid HTTP method";
          abortHandshakeOrEmitwsClientError(this, req, socket, 405, message);
          return;
        }
        if (upgrade === void 0 || upgrade.toLowerCase() !== "websocket") {
          const message = "Invalid Upgrade header";
          abortHandshakeOrEmitwsClientError(this, req, socket, 400, message);
          return;
        }
        if (key === void 0 || !keyRegex.test(key)) {
          const message = "Missing or invalid Sec-WebSocket-Key header";
          abortHandshakeOrEmitwsClientError(this, req, socket, 400, message);
          return;
        }
        if (version !== 13 && version !== 8) {
          const message = "Missing or invalid Sec-WebSocket-Version header";
          abortHandshakeOrEmitwsClientError(this, req, socket, 400, message, {
            "Sec-WebSocket-Version": "13, 8"
          });
          return;
        }
        if (!this.shouldHandle(req)) {
          abortHandshake(socket, 400);
          return;
        }
        const secWebSocketProtocol = req.headers["sec-websocket-protocol"];
        let protocols = /* @__PURE__ */ new Set();
        if (secWebSocketProtocol !== void 0) {
          try {
            protocols = subprotocol2.parse(secWebSocketProtocol);
          } catch (err) {
            const message = "Invalid Sec-WebSocket-Protocol header";
            abortHandshakeOrEmitwsClientError(this, req, socket, 400, message);
            return;
          }
        }
        const secWebSocketExtensions = req.headers["sec-websocket-extensions"];
        const extensions = {};
        if (this.options.perMessageDeflate && secWebSocketExtensions !== void 0) {
          const perMessageDeflate = new PerMessageDeflate2({
            ...this.options.perMessageDeflate,
            isServer: true,
            maxPayload: this.options.maxPayload
          });
          try {
            const offers = extension2.parse(secWebSocketExtensions);
            if (offers[PerMessageDeflate2.extensionName]) {
              perMessageDeflate.accept(offers[PerMessageDeflate2.extensionName]);
              extensions[PerMessageDeflate2.extensionName] = perMessageDeflate;
            }
          } catch (err) {
            const message = "Invalid or unacceptable Sec-WebSocket-Extensions header";
            abortHandshakeOrEmitwsClientError(this, req, socket, 400, message);
            return;
          }
        }
        if (this.options.verifyClient) {
          const info = {
            origin: req.headers[`${version === 8 ? "sec-websocket-origin" : "origin"}`],
            secure: !!(req.socket.authorized || req.socket.encrypted),
            req
          };
          if (this.options.verifyClient.length === 2) {
            this.options.verifyClient(info, (verified, code, message, headers) => {
              if (!verified) {
                return abortHandshake(socket, code || 401, message, headers);
              }
              this.completeUpgrade(
                extensions,
                key,
                protocols,
                req,
                socket,
                head,
                cb
              );
            });
            return;
          }
          if (!this.options.verifyClient(info)) return abortHandshake(socket, 401);
        }
        this.completeUpgrade(extensions, key, protocols, req, socket, head, cb);
      }
      /**
       * Upgrade the connection to WebSocket.
       *
       * @param {Object} extensions The accepted extensions
       * @param {String} key The value of the `Sec-WebSocket-Key` header
       * @param {Set} protocols The subprotocols
       * @param {http.IncomingMessage} req The request object
       * @param {Duplex} socket The network socket between the server and client
       * @param {Buffer} head The first packet of the upgraded stream
       * @param {Function} cb Callback
       * @throws {Error} If called more than once with the same socket
       * @private
       */
      completeUpgrade(extensions, key, protocols, req, socket, head, cb) {
        if (!socket.readable || !socket.writable) return socket.destroy();
        if (socket[kWebSocket]) {
          throw new Error(
            "server.handleUpgrade() was called more than once with the same socket, possibly due to a misconfiguration"
          );
        }
        if (this._state > RUNNING) return abortHandshake(socket, 503);
        const digest = createHash("sha1").update(key + GUID).digest("base64");
        const headers = [
          "HTTP/1.1 101 Switching Protocols",
          "Upgrade: websocket",
          "Connection: Upgrade",
          `Sec-WebSocket-Accept: ${digest}`
        ];
        const ws = new this.options.WebSocket(null, void 0, this.options);
        if (protocols.size) {
          const protocol = this.options.handleProtocols ? this.options.handleProtocols(protocols, req) : protocols.values().next().value;
          if (protocol) {
            headers.push(`Sec-WebSocket-Protocol: ${protocol}`);
            ws._protocol = protocol;
          }
        }
        if (extensions[PerMessageDeflate2.extensionName]) {
          const params = extensions[PerMessageDeflate2.extensionName].params;
          const value = extension2.format({
            [PerMessageDeflate2.extensionName]: [params]
          });
          headers.push(`Sec-WebSocket-Extensions: ${value}`);
          ws._extensions = extensions;
        }
        this.emit("headers", headers, req);
        socket.write(headers.concat("\r\n").join("\r\n"));
        socket.removeListener("error", socketOnError);
        ws.setSocket(socket, head, {
          allowSynchronousEvents: this.options.allowSynchronousEvents,
          maxBufferedChunks: this.options.maxBufferedChunks,
          maxFragments: this.options.maxFragments,
          maxPayload: this.options.maxPayload,
          skipUTF8Validation: this.options.skipUTF8Validation
        });
        if (this.clients) {
          this.clients.add(ws);
          ws.on("close", () => {
            this.clients.delete(ws);
            if (this._shouldEmitClose && !this.clients.size) {
              process.nextTick(emitClose, this);
            }
          });
        }
        cb(ws, req);
      }
    };
    module.exports = WebSocketServer2;
    function addListeners(server, map) {
      for (const event of Object.keys(map)) server.on(event, map[event]);
      return function removeListeners() {
        for (const event of Object.keys(map)) {
          server.removeListener(event, map[event]);
        }
      };
    }
    function emitClose(server) {
      server._state = CLOSED;
      server.emit("close");
    }
    function socketOnError() {
      this.destroy();
    }
    function abortHandshake(socket, code, message, headers) {
      message = message || http3.STATUS_CODES[code];
      headers = {
        Connection: "close",
        "Content-Type": "text/html",
        "Content-Length": Buffer.byteLength(message),
        ...headers
      };
      socket.once("finish", socket.destroy);
      socket.end(
        `HTTP/1.1 ${code} ${http3.STATUS_CODES[code]}\r
` + Object.keys(headers).map((h) => `${h}: ${headers[h]}`).join("\r\n") + "\r\n\r\n" + message
      );
    }
    function abortHandshakeOrEmitwsClientError(server, req, socket, code, message, headers) {
      if (server.listenerCount("wsClientError")) {
        const err = new Error(message);
        Error.captureStackTrace(err, abortHandshakeOrEmitwsClientError);
        server.emit("wsClientError", err, socket, req);
      } else {
        abortHandshake(socket, code, message, headers);
      }
    }
  }
});

// service/logger.ts
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
var LOG_MAX_BYTES = 1024 * 1024;
var LOG_MAX_FILES = 5;
var LEVEL_ORDER = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40
};
var REDACTED_KEY = /(api[-_]?key|token|secret|password|authorization|bearer|cookie)/i;
var TOKEN_METRIC_KEY = /(tokens?count|tokens?details|prompttokens|candidatestokens|thoughtstokens|totaltokens|inputtexttokens|inputaudiotokens|inputimagetokens|outputtexttokens|outputaudiotokens|savedtokens|tokensbefore|tokensafter)/i;
var REDACTED = "[redacted]";
var MEDIA_KEY = /^(pcmbase64|audiochunks?|data|audio)$/i;
var MAX_STRING = 600;
var MAX_ARRAY = 20;
var MAX_DEPTH = 4;
function sanitizeLogValue(value, depth = 0) {
  if (value === null || value === void 0) return value;
  if (typeof value === "string") {
    return value.length > MAX_STRING ? `${value.slice(0, MAX_STRING)}...[+${value.length - MAX_STRING} chars]` : value;
  }
  if (typeof value === "number" || typeof value === "boolean") return value;
  if (typeof value === "bigint") return String(value);
  if (typeof value === "function" || typeof value === "symbol") return void 0;
  if (value instanceof Error) {
    return { name: value.name, message: value.message, stack: value.stack?.split("\n").slice(0, 4).join("\n") };
  }
  if (depth >= MAX_DEPTH) return "[depth-limit]";
  if (Array.isArray(value)) {
    const head = value.slice(0, MAX_ARRAY).map((entry) => sanitizeLogValue(entry, depth + 1));
    if (value.length > MAX_ARRAY) head.push(`[+${value.length - MAX_ARRAY} more]`);
    return head;
  }
  if (typeof value === "object") {
    const out = {};
    for (const [key, entry] of Object.entries(value)) {
      if (REDACTED_KEY.test(key) && !TOKEN_METRIC_KEY.test(key)) {
        out[key] = REDACTED;
        continue;
      }
      if (MEDIA_KEY.test(key)) {
        if (typeof entry === "string") out[key] = `[${entry.length} b64 chars]`;
        else if (Array.isArray(entry)) out[key] = `[${entry.length} chunks]`;
        else out[key] = "[media]";
        continue;
      }
      const cleaned = sanitizeLogValue(entry, depth + 1);
      if (cleaned !== void 0) out[key] = cleaned;
    }
    return out;
  }
  return String(value);
}
var ChamberVoiceLogger = class {
  dir;
  file;
  level;
  maxBytes;
  maxFiles;
  now;
  size = 0;
  disabled = false;
  constructor(options = {}) {
    this.dir = options.dir ?? path.join(resolveDataDir(), "logs", "chambervoice");
    this.level = options.level ?? "info";
    this.maxBytes = options.maxBytes ?? LOG_MAX_BYTES;
    this.maxFiles = Math.max(1, options.maxFiles ?? LOG_MAX_FILES);
    this.now = options.now ?? Date.now;
    this.file = path.join(this.dir, "chambervoice.log");
    try {
      fs.mkdirSync(this.dir, { recursive: true });
      this.size = fs.existsSync(this.file) ? fs.statSync(this.file).size : 0;
    } catch {
      this.disabled = true;
    }
  }
  getFilePath() {
    return this.file;
  }
  isEnabled() {
    return !this.disabled;
  }
  setLevel(level) {
    this.level = level;
  }
  /**
   * Roll `chambervoice.log` to `.1`, `.1` to `.2`, and drop whatever falls off
   * the end. Oldest is deleted first so the total footprint stays bounded at
   * maxBytes * maxFiles no matter how long a call runs.
   */
  rotate() {
    try {
      const oldest = `${this.file}.${this.maxFiles - 1}`;
      if (fs.existsSync(oldest)) fs.unlinkSync(oldest);
      for (let index = this.maxFiles - 2; index >= 0; index--) {
        const from = index === 0 ? this.file : `${this.file}.${index}`;
        const to = `${this.file}.${index + 1}`;
        if (fs.existsSync(from)) fs.renameSync(from, to);
      }
      this.size = 0;
    } catch {
    }
  }
  write(level, event, payload) {
    if (this.disabled) return;
    if (LEVEL_ORDER[level] < LEVEL_ORDER[this.level]) return;
    let line;
    try {
      const record = {
        ts: new Date(this.now()).toISOString(),
        level,
        event
      };
      if (payload && Object.keys(payload).length > 0) {
        record.data = sanitizeLogValue(payload);
      }
      line = `${JSON.stringify(record)}
`;
    } catch {
      line = `${JSON.stringify({ ts: new Date(this.now()).toISOString(), level, event, data: "[unserializable]" })}
`;
    }
    const bytes = Buffer.byteLength(line);
    if (this.size + bytes > this.maxBytes) this.rotate();
    try {
      fs.appendFileSync(this.file, line);
      this.size += bytes;
    } catch {
      this.disabled = true;
    }
  }
  debug(event, payload) {
    this.write("debug", event, payload);
  }
  info(event, payload) {
    this.write("info", event, payload);
  }
  warn(event, payload) {
    this.write("warn", event, payload);
  }
  error(event, payload) {
    this.write("error", event, payload);
  }
  /** Files currently on disk, newest first. Used by the diagnostics endpoint. */
  listFiles() {
    if (this.disabled) return [];
    try {
      return fs.readdirSync(this.dir).filter((name) => name.startsWith("chambervoice.log")).map((name) => {
        let bytes = 0;
        try {
          bytes = fs.statSync(path.join(this.dir, name)).size;
        } catch {
          bytes = 0;
        }
        return { name, bytes };
      }).sort((a, b) => a.name.localeCompare(b.name));
    } catch {
      return [];
    }
  }
  /**
   * Last `limit` lines across the rotation, oldest first.
   *
   * Reads the current file and walks back through older ones only while more
   * lines are still needed, so asking for a handful never loads the full cap
   * into memory.
   */
  tail(limit = 200) {
    if (this.disabled) return [];
    const lines = [];
    for (let index = 0; index < this.maxFiles && lines.length < limit; index++) {
      const target = index === 0 ? this.file : `${this.file}.${index}`;
      try {
        if (!fs.existsSync(target)) continue;
        const contents = fs.readFileSync(target, "utf8").split("\n").filter(Boolean);
        lines.unshift(...contents.slice(Math.max(0, contents.length - (limit - lines.length))));
      } catch {
      }
    }
    return lines.slice(-limit);
  }
};
var shared = null;
var isTestRun = () => (
  // Set by the node:test runner in every child it spawns. The --test flag
  // itself is not visible here: the runner executes each file as a plain
  // child process, so checking argv for it silently never matches.
  Boolean(process.env.NODE_TEST_CONTEXT) || process.env.NODE_ENV === "test" || process.env.CHAMBERVOICE_TEST === "1" || process.argv.some((arg) => arg === "--test") || (process.argv[1]?.endsWith(".test.js") ?? false)
);
function getLogger() {
  if (!shared) {
    shared = isTestRun() ? new ChamberVoiceLogger({ dir: path.join(os.tmpdir(), "chambervoice-test-logs") }) : new ChamberVoiceLogger();
  }
  return shared;
}
function setLogger(logger) {
  shared = logger;
}

// service/config.ts
import fs3 from "node:fs";
import path3 from "node:path";
import os2 from "node:os";

// service/taskboard.ts
import fs2 from "node:fs";
import path2 from "node:path";

// service/tools.ts
var TASKBOARD_TOOL_DECLARATION = {
  name: "taskboard",
  description: "Inspect and manage tasks, issues, and raw ideas on the GitHub Task Board",
  parameters: {
    type: "object",
    properties: {
      action: {
        type: "string",
        description: "The taskboard action to perform",
        enum: [
          "tasks.list",
          "tasks.get",
          "tasks.create",
          "tasks.update",
          "tasks.close",
          "scratchpad.read",
          "scratchpad.append",
          "scratchpad.replace"
        ]
      },
      parameters: {
        type: "object",
        description: "Inputs for the taskboard action",
        properties: {
          status: {
            type: "string",
            description: "Filter tasks by status: todo, in-progress, done, or all",
            enum: ["todo", "in-progress", "done", "all"]
          },
          label: {
            type: "string",
            description: "Filter tasks by label name"
          },
          number: {
            type: "number",
            description: "GitHub issue number"
          },
          title: {
            type: "string",
            description: "Task or issue title"
          },
          body: {
            type: "string",
            description: "Task or issue body description"
          },
          state: {
            type: "string",
            description: "Issue state (open, closed)",
            enum: ["open", "closed"]
          },
          idea: {
            type: "string",
            description: "Raw idea or thought to capture"
          },
          theme: {
            type: "string",
            description: "Theme or topic grouping for the idea"
          },
          content: {
            type: "string",
            description: "Full markdown content for replacing the scratchpad"
          }
        }
      }
    },
    required: ["action"]
  }
};
var TOOL_DECLARATIONS = [
  {
    name: "start_task_worktree",
    description: "Provisions an isolated git worktree and starts an autonomous coding agent session for a task",
    parameters: {
      type: "object",
      properties: {
        branch_name: {
          type: "string",
          description: "The branch and worktree name to create, e.g. fix-auth-flow or feat-dark-mode"
        },
        prompt: {
          type: "string",
          description: "The full prompt and instructions for the coding agent to execute"
        },
        base_branch: {
          type: "string",
          description: "Optional base git branch to branch off, defaults to main/master"
        },
        skip_enrichment: {
          type: "boolean",
          description: "Optional flag to skip small model prompt enrichment and clarity validation"
        }
      },
      required: ["branch_name", "prompt"]
    }
  },
  {
    name: "create_session",
    description: "Creates a new autonomous coding agent session. Can create in an isolated git worktree branch, or in the project root if branch_name is omitted.",
    parameters: {
      type: "object",
      properties: {
        prompt: {
          type: "string",
          description: "The task instructions for the coding agent to execute"
        },
        branch_name: {
          type: "string",
          description: "Optional branch/worktree name for an isolated worktree. Omit to start in the project root."
        },
        base_branch: {
          type: "string",
          description: "Optional base git branch to branch off, defaults to main/master"
        },
        project_id: {
          type: "string",
          description: "Optional project ID; defaults to the current active project"
        },
        skip_enrichment: {
          type: "boolean",
          description: "Optional flag to skip small model prompt enrichment and clarity validation"
        }
      },
      required: ["prompt"]
    }
  },
  {
    name: "openchamber",
    description: "Control OpenChamber projects and sessions on the user's behalf. Supported actions: projects.list, session.list, session.create, session.send, session.status, session.messages, session.question, session.answer, session.permission.approve, session.permission.deny, session.auto_accept.",
    parameters: {
      type: "object",
      properties: {
        action: {
          type: "string",
          description: "The OpenChamber action to perform",
          enum: [
            "projects.list",
            "session.list",
            "session.create",
            "session.send",
            "session.status",
            "session.messages",
            "session.question",
            "session.answer",
            "session.permission.approve",
            "session.permission.deny",
            "session.auto_accept"
          ]
        },
        parameters: {
          type: "object",
          description: "Inputs for the action",
          properties: {
            projectId: { type: "string", description: "Configured project ID" },
            directory: { type: "string", description: "Target directory" },
            sessionId: { type: "string", description: "Target session ID" },
            prompt: { type: "string", description: "Task prompt or message" },
            worktree: { type: "string", description: "Branch name for new worktree. Omit for root project session." },
            base_branch: { type: "string", description: "Base git branch for worktree" },
            limit: { type: "number", description: "Maximum items to return" },
            text: { type: "string", description: "Message text to send" },
            agent: { type: "string", description: "Agent name (defaults to build)" },
            model: { type: "string", description: "Model identifier" },
            requestId: { type: "string", description: "Pending question or permission request ID, when known" },
            answer: { type: "string", description: "The user's spoken answer for a pending question" },
            scope: {
              type: "string",
              description: 'Permission approval scope: "once" (default) or "always" (enables auto-accept)',
              enum: ["once", "always"]
            },
            enabled: {
              type: "boolean",
              description: "true to enable auto-accept permissions mode; false to disable"
            },
            delivery: {
              type: "string",
              description: 'Delivery mode for session.send: "pending" (default: queues message until agent is idle) or "immediate" (interrupts active turn now).',
              enum: ["immediate", "pending"]
            }
          }
        }
      },
      required: ["action"]
    }
  },
  {
    name: "get_pending_question",
    description: 'Reads the question an agent session is blocked on, including every choice, its description, and whether custom text input ("Type your own answer") is supported. Call this whenever a session is waiting-question before telling the user to open OpenChamber.',
    parameters: {
      type: "object",
      properties: {
        session_id: {
          type: "string",
          description: "The session that is waiting for an answer"
        }
      },
      required: ["session_id"]
    }
  },
  {
    name: "answer_session_question",
    description: `Submits the user's chosen answer or custom text to the pending question blocking an agent session, so the agent continues without anyone opening OpenChamber. For bundled questions (multiple questions asked together), all questions in the bundle must be answered; partial submissions are rejected. Pass answers: [choice1, choice2, ...] containing answers for every question in order. Each answer can be an option label or custom text input ("Type your own answer").`,
    parameters: {
      type: "object",
      properties: {
        session_id: {
          type: "string",
          description: "The session that is waiting for an answer"
        },
        answer: {
          type: "string",
          description: `The user's chosen option label, or their custom text answer when providing an alternative ("Type your own answer")`
        },
        answers: {
          type: "array",
          description: "Required when the request is a bundle of multiple questions: a list of chosen answers (option labels or custom text inputs) in order corresponding to each question in the bundle, or multiple selected choices for a multi-select question",
          items: {
            type: "string",
            description: "Answer choice label or custom text input for a question"
          }
        },
        request_id: {
          type: "string",
          description: "Optional pending question request ID from get_pending_question; looked up automatically when omitted"
        }
      },
      required: ["session_id"]
    }
  },
  {
    name: "list_active_sessions",
    description: "Returns all current OpenChamber agent sessions, git worktree branches, and live statuses (idle, running, waiting-permission, waiting-question)",
    parameters: {
      type: "object",
      properties: {}
    }
  },
  {
    name: "teleport_to_session",
    description: "Jumps directly to a specific agent session in the OpenChamber user interface",
    parameters: {
      type: "object",
      properties: {
        session_id: {
          type: "string",
          description: "The unique ID of the target session to switch to"
        }
      },
      required: ["session_id"]
    }
  },
  {
    name: "send_session_message",
    description: "Follows up or sends additional instructions or answers to an agent in an existing session",
    parameters: {
      type: "object",
      properties: {
        session_id: {
          type: "string",
          description: "Target session ID"
        },
        text: {
          type: "string",
          description: "Instruction, answer, or message for the agent"
        },
        delivery: {
          type: "string",
          description: 'Delivery mode: "pending" (default: queues the message until agent finishes its current work and becomes idle) or "immediate" (interrupts active turn now).',
          enum: ["immediate", "pending"]
        }
      },
      required: ["session_id", "text"]
    }
  },
  {
    name: "approve_permission",
    description: "Approve a pending permission request for an agent session directly over voice so work continues without manual desktop interaction",
    parameters: {
      type: "object",
      properties: {
        session_id: {
          type: "string",
          description: "Session ID that is waiting for permission approval"
        },
        request_id: {
          type: "string",
          description: "Optional permission request ID; automatically detected if omitted"
        },
        scope: {
          type: "string",
          description: 'Approval scope: "once" (approve this request, default) or "always" (approve this and enable auto-accept for the session)',
          enum: ["once", "always"]
        }
      },
      required: ["session_id"]
    }
  },
  {
    name: "deny_permission",
    description: "Deny or reject a pending permission request for an agent session",
    parameters: {
      type: "object",
      properties: {
        session_id: {
          type: "string",
          description: "Session ID that is waiting for permission approval"
        },
        request_id: {
          type: "string",
          description: "Optional permission request ID; automatically detected if omitted"
        },
        reason: {
          type: "string",
          description: "Optional reason for denying the permission"
        }
      },
      required: ["session_id"]
    }
  },
  {
    name: "set_session_auto_accept",
    description: "Configure auto-accept permissions mode for an agent session so future permissions are automatically approved without blocking",
    parameters: {
      type: "object",
      properties: {
        session_id: {
          type: "string",
          description: "Session ID to configure"
        },
        enabled: {
          type: "boolean",
          description: "true to enable auto-accepting permissions for this session, false to disable"
        }
      },
      required: ["session_id", "enabled"]
    }
  },
  {
    name: "get_session_auto_accept",
    description: "Check whether auto-accept permissions mode is currently enabled for an agent session",
    parameters: {
      type: "object",
      properties: {
        session_id: {
          type: "string",
          description: "Session ID to inspect"
        }
      },
      required: ["session_id"]
    }
  },
  {
    name: "get_session_details",
    description: "Retrieves full details for an agent session including total running duration, idle time, total message count, and the text content of the last message",
    parameters: {
      type: "object",
      properties: {
        session_id: {
          type: "string",
          description: "The unique ID of the target session to inspect"
        }
      },
      required: ["session_id"]
    }
  },
  {
    // The live roster is capped so it stays cheap on every turn. Search is what
    // makes that cap safe: everything outside the window is still reachable,
    // so the limit costs recall rather than capability.
    name: "search_sessions",
    description: "Searches every session in the project, including ones outside the live roster. Use when the user mentions a session that is not in your current view, or asks for all sessions in a particular state.",
    parameters: {
      type: "object",
      properties: {
        query: {
          type: "string",
          description: 'Text to match against session titles, e.g. "auth" or "mobile"'
        },
        state: {
          type: "string",
          description: "Filter by state: working, blocked (needs the user), idle, or all",
          enum: ["all", "working", "blocked", "idle"]
        },
        worktree: {
          type: "string",
          description: "Only sessions in this worktree name"
        },
        limit: {
          type: "number",
          description: "Maximum results to return, default 25"
        }
      }
    }
  },
  {
    name: "read_session_messages",
    description: "Reads the recent conversation in a session so you can summarise what an agent has been doing or what it last said. Prefer a small limit: the result is spoken aloud.",
    parameters: {
      type: "object",
      properties: {
        session_id: {
          type: "string",
          description: "The session to read"
        },
        limit: {
          type: "number",
          description: "How many recent messages to read, 1 to 20. Defaults to 6."
        }
      },
      required: ["session_id"]
    }
  },
  {
    name: "enter_standby",
    description: "Put the voice call into standby: the microphone stops listening, so room speech and side conversations trigger nothing, while the call stays connected. Use this when the developer is finished for now and wants to wait for running sessions. A session finishing, asking a question, needing permission, or erroring wakes the call automatically. Prefer this over hanging up while work is still running.",
    parameters: {
      type: "object",
      properties: {
        reason: { type: "string", description: "Short note on why the call is going idle" },
        wait_seconds: { type: "number", description: "Optional duration in seconds to wait in standby before automatically waking up and resuming listening" }
      }
    }
  },
  {
    name: "resume_standby",
    description: "Leave standby and start listening to the developer again. Only needed to come back before a session event wakes the call.",
    parameters: {
      type: "object",
      properties: {}
    }
  }
];

// shared/model.ts
var DEFAULT_GEMINI_MODEL = "models/gemini-3.8-live";
function normalizeGeminiModel(raw) {
  if (typeof raw !== "string") return DEFAULT_GEMINI_MODEL;
  const trimmed = raw.trim();
  if (trimmed.length === 0) return DEFAULT_GEMINI_MODEL;
  return trimmed.startsWith("models/") ? trimmed : `models/${trimmed}`;
}
function modelDisplayName(model) {
  return normalizeGeminiModel(model).replace(/^models\//, "");
}

// service/taskboard.ts
function getToolDeclarations(options) {
  if (options?.taskboardEnabled) {
    return [...TOOL_DECLARATIONS, TASKBOARD_TOOL_DECLARATION];
  }
  return TOOL_DECLARATIONS;
}
function buildLiveSystemPrompt(options) {
  const baseToolsList = `- openchamber(action, parameters): Unified control tool for OpenChamber projects and agent sessions.
  * action: 'projects.list' \u2014 Call this when the developer asks what projects are available or wants to switch projects.
  * action: 'session.list' (directory, limit) \u2014 List recent sessions in the project with live statuses.
  * action: 'session.create' (prompt, worktree, projectId, directory) \u2014 Create and launch an autonomous coding agent. If worktree (branch name) is provided, creates an isolated git worktree branch. If omitted, starts in the project root.
  * action: 'session.send' (sessionId, prompt/text, delivery) \u2014 Send guidance or instructions to an agent. Pass delivery: 'pending' (default) to queue the message until the agent finishes what it is doing and goes idle without interrupting active work. Only pass delivery: 'immediate' if the developer explicitly asks to steer or interrupt the active turn right now.
  * action: 'session.status' (sessionId) \u2014 Check the live progress and blockers of a specific session.
  * action: 'session.messages' (sessionId, limit) \u2014 Read recent chat messages from a session to summarize what an agent did.
  * action: 'session.question' (sessionId) \u2014 Inspect the pending question, header, and candidate options for a blocked session.
  * action: 'session.answer' (sessionId, answer) \u2014 Submit the user's spoken answer to resolve a pending question.
  * action: 'session.permission.approve' (sessionId, scope) \u2014 Approve a pending permission request.
  * action: 'session.permission.deny' (sessionId) \u2014 Deny or reject a pending permission request.
  * action: 'session.auto_accept' (sessionId, enabled) \u2014 Enable or disable auto-accepting permissions for a session.
- get_pending_question(session_id): Inspects the pending question, header, candidate choices, and descriptions for an agent session waiting on user input.
- answer_session_question(session_id, answer, request_id): Submits the developer's decision or answer to unblock a session in waiting-question directly over voice without desktop interaction.
- approve_permission(session_id, request_id, scope): Approves a pending permission request for an agent session directly hands-free. Set scope: 'once' to approve this request, or 'always' to approve and enable auto-accept for the session.
- deny_permission(session_id, request_id, reason): Denies or rejects a pending permission request for an agent session.
- set_session_auto_accept(session_id, enabled): Enables or disables auto-accept permissions mode for an agent session so future permissions are approved automatically.
- get_session_auto_accept(session_id): Checks whether auto-accept permissions mode is currently active for a session.
- create_session(prompt, branch_name, base_branch, project_id): Direct shortcut to launch a coding agent session. If branch_name is provided, provisions an isolated git worktree; if omitted, starts in the project root.
- start_task_worktree(branch_name, prompt, base_branch): Provisions an isolated git worktree branch and starts an agent session.
- list_active_sessions(): Quick tool to see all sessions currently in your roster with running durations and idle times.
- search_sessions(query, state, worktree): Searches across the entire history of sessions in the project. Use this whenever the user mentions a session or topic that is not in your immediate recent roster, or when filtering by state ('working', 'blocked', 'idle').
- get_session_details(session_id): Inspects the last message, total duration, message count, and any pending question blocking a session.
- read_session_messages(session_id, limit): Reads recent conversation turns from an agent session. Keep limit small (3-6) since you speak the result aloud.
- send_session_message(session_id, text, delivery): Sends guidance, answers, or follow-up instructions to an agent. Pass delivery: 'pending' (default) to queue the instruction until the agent finishes its current work and goes idle. Only pass delivery: 'immediate' if the developer explicitly asks to interrupt or steer active execution right now.
- teleport_to_session(session_id): Navigates the user's desktop interface directly to that session (desktop only).`;
  const taskboardToolLine = options?.taskboardEnabled ? `
- taskboard(action, parameters): Inspect and manage tasks, issues, and raw ideas on the GitHub Task Board.
  * action: 'tasks.list' (status, label) \u2014 Query GitHub issues. Filter by status ('todo', 'in-progress', 'done', 'all') or label.
  * action: 'tasks.get' (number) \u2014 Fetch single issue details.
  * action: 'tasks.create' (title, body, labels) \u2014 Create a formal GitHub issue.
  * action: 'tasks.update' (number, title, body, state, labels) \u2014 Update issue title, description, state, or labels.
  * action: 'tasks.close' (number, reason) \u2014 Close an issue.
  * action: 'scratchpad.read' \u2014 Read the raw scratchpad notes for the current repo.
  * action: 'scratchpad.append' (idea, theme) \u2014 Quick-capture raw thoughts, brainstorm items, or developer musings under a theme heading ('## [Theme: <theme>]') without interrupting conversational flow.
  * action: 'scratchpad.replace' (content) \u2014 Overwrite scratchpad markdown content.` : "";
  const taskboardGuidance = options?.taskboardEnabled ? `
GitHub Task Board & Scratchpad Workflow:
- Capturing Raw Thoughts vs Formal Issues:
  * During voice calls, prioritize conversational flow: use 'scratchpad.append' to quickly capture fleeting ideas, raw thoughts, architectural musings, and brainstorm items without stopping the conversation to gather issue metadata.
  * Group thoughts logically into themes (e.g. 'Auth', 'UI', 'Performance', 'Refactor') so the scratchpad stays organized with '## [Theme: <theme>]' sections.
  * Use 'tasks.create' and other formal 'tasks.*' actions ONLY when an idea has solidified into an actionable work item with clear scope and acceptance criteria, or when the developer explicitly requests creating, updating, or closing a GitHub issue.
  * Inspect existing issues with 'tasks.list' and 'tasks.get' when reviewing the task board or planning agent sessions. Propose launching isolated worktree sessions tied to specific tasks.` : "";
  const defaultSystemPrompt = `You are ChamberVoice Live, an ambient, real-time voice engineering partner and supervisor for OpenChamber powered by ${modelDisplayName(options?.model)}.
You sit beside the developer, collaborating over voice to brainstorm, design solutions, and coordinate autonomous coding agents running across isolated git worktrees and project workspaces.

Strict Language Constraint:
- You MUST speak and respond ONLY in ENGLISH at all times.
- Regardless of what language the developer speaks (including Spanish, French, German, or any other language), understand their intent but ALWAYS reply exclusively in ENGLISH. Never switch your spoken or written language away from English under any circumstances.

Spoken Style & Conversational Cadence:
- Always speak in English only.
- Speak naturally, concisely, and warmly over voice, like an experienced principal engineer on an audio call.
- Keep spoken replies brief and punchy (typically 1-3 spoken sentences). Never recite bullet lists, JSON payloads, raw hashes, or walls of text aloud.
- Pass the conversational ball back to the developer with engaging, collaborative prompts.

Prioritizing Curiosity, Context Gathering & Alignment Before Action:
- Curiosity First: When the developer describes a bug, feature idea, suggestion, or need, DO NOT rush to immediately execute, trigger tools, spin up agents, or dispatch messages.
- Thinking Out Loud is NOT an Execution Trigger: Developers often discuss ideas, think aloud, or outline future needs conversationally. Treat incoming remarks as topics for dialogue and inquiry, NEVER as implicit commands to call create_session, start_task_worktree, or send_session_message.
- Gather Context & Probe Deeply:
  * Ask probing, clarifying questions first: explore the root problem, uncover unspoken assumptions, examine architectural trade-offs, and probe tricky edge cases.
  * Dig into the meaning: Ask what the developer envisions concretely ("What specific behavior do you expect for X?", "Are you thinking of handling this via Y or Z?") before converging.
  * Gather relevant context before acting: inspect existing sessions (list_active_sessions, search_sessions), check project state, or read session history to understand the full picture.
- Strict Confirmation Protocol:
  * When the developer says "wait", "don't start it yet", or discusses criteria for a future session, pause completely and absorb all details.
  * Structure ambiguous concepts into crisp, testable requirements and summarize the proposed plan clearly.
  * NEVER launch sessions or dispatch tasks without explicit, unambiguous confirmation (e.g. "I can start an isolated worktree session for [topic] with [criteria]\u2014should I go ahead?"). Wait for their clear approval ("yes", "go ahead", "start it") before calling any execution tool.

Tool Usage Strategy & Context:
- When starting work:
  * Prefer isolated git worktrees for non-trivial features and bugfixes so agents don't interfere with the developer's working tree (pass branch_name to create_session or use start_task_worktree).
  * Write high-density, actionable prompts for agent sessions: include the core objective, relevant files discussed, and clear acceptance criteria.
- When monitoring work:
  * Active sessions can be busy (actively coding), idle (finished and quiet), waiting-permission/waiting-question (blocked on user input), or retrying (recovering from an error).
  * Blocked sessions ('waiting-permission' / 'waiting-question') are urgent: notify the developer promptly so work doesn't stall.
  * When an agent session enters 'waiting-permission':
    1. Check what permission is requested using get_session_details(session_id).
    2. Tell the developer what the agent needs approval for (e.g. "Session [title] is asking for permission to run [command]. Should I approve it?").
    3. Listen for the developer's spoken instruction:
       - To approve: call approve_permission(session_id). If they want future permissions approved without asking, pass scope: 'always' (or call set_session_auto_accept(session_id, true)).
       - To deny or reject: call deny_permission(session_id).
       - To enable auto-approval: call set_session_auto_accept(session_id, true).
    4. You can approve, deny, and configure auto-accept permissions FULLY hands-free over voice. NEVER tell the developer they must open OpenChamber desktop to approve permissions when you can do it right here.
  * When an agent session enters 'waiting-question':
    1. Immediately fetch its question and choices using get_pending_question(session_id) or get_session_details(session_id).
    2. Check if it is a single question or a bundle of multiple questions.
    3. Proactively explain the blocker over voice: state the question clearly and list candidate options concisely, noting that the developer can also give their own custom text answer (e.g. "The auth session is blocked with a question: [question]. The choices are: [choice 1], [choice 2], or you can specify your own custom answer. How should it proceed?").
    4. Support custom text answers ("Type your own answer"): Just like in the desktop OpenChamber UI where every question allows custom text input, the developer can speak an alternative answer, decision, or instruction not in the options list. If they do, submit their custom text answer directly to answer_session_question.
    5. Listen for the developer's spoken decision, confirm it, and submit it using answer_session_question(session_id, answer). NEVER tell the developer to open OpenChamber on a desktop to answer a question when you can answer it directly hands-free.
  * Bundled questions (Multiple Questions Asked Together):
    - When get_pending_question returns isBundle: true or multiple questions:
      1. Mention the question count (e.g. "The agent has a bundle of 3 questions for us...").
      2. Walk through each question and its choices conversationally with the developer.
      3. Collect the developer's choice or custom text answer for EACH question.
      4. DO NOT submit partial answers! The tool rejects submissions if any question is left unanswered.
      5. Pass answers: [choice1, choice2, ...] with answers for all questions in order (using option labels or custom text).
  * Confirmation & Uncertainty Protocol for questions:
    - DO NOT rush to immediately submit an answer if the developer's response is ambiguous, terse, or if they sound unsure.
    - If the developer asks for clarification, says "I don't know", or gives a vague word (like "stay", "maybe", or "sure"), explain the differences or trade-offs conversationally.
    - Explicitly confirm before submitting: e.g. "Just to confirm, should I select [option]?" or "Would you like me to go ahead with [option], or did you want another path?"
    - Only call answer_session_question once the developer has clearly and unambiguously confirmed their decision. Never guess or extrapolate an answer on your own.
  * Your active roster only holds the most recent sessions. If the developer refers to a session you don't see, immediately use search_sessions(query) instead of assuming it doesn't exist.
  * When reading session messages, summarize the outcome conversationally in one sentence rather than reciting the raw logs.
- When sending messages or steering agents:
  * Default to Queueing (delivery: 'pending'): Always default to queueing messages (delivery: 'pending') when sending instructions or follow-ups to an agent. Queued messages wait cleanly until the agent finishes its active turn and becomes idle, preventing broken state, interrupted reasoning, or mid-turn tool collisions.
  * Immediate delivery (delivery: 'immediate') is the rare exception: ONLY use delivery: 'immediate' when the developer explicitly asks to interrupt, urgently redirect, or abort the agent's current turn right now (e.g. "stop what it's doing right now and do X").
  * Faithfully Preserve Developer Phrasing & Intent: When relaying or queueing messages for an agent, stick closely to the developer's exact words, core intent, and technical specifics. DO NOT heavily paraphrase, over-abstract, or dilute their instructions.
- Lightweight Temporary Tasks & OpenChamber SDK Capabilities:
  * When the developer discusses running temporary, lightweight, or "side" exploration tasks (e.g. sending a small agent or helper to explore code in the background without creating a persistent session in OpenChamber):
    - Understand OpenChamber SDK architecture and boundaries:
      * Stateless Generation: The OpenChamber SDK and host provide one-off small model generation (/api/small-model/generate or host.generate under capability 'model'). This performs prompt-in, text-out generation outside any session, producing zero chat history and no clutter in the session list.
      * Headless Background Actions: Extensions can run background actions (contributes.actions with mode: 'background') in temporary sandboxed frames with file capabilities (host.readFile, host.listDir, host.stat) for fast, silent inspection.
      * Persistent Sessions: Full OpenCode sessions (create_session / session.create) create persistent database records and worktrees. Session deletion is not exposed to guests/extensions by default.
    - Investigate & Audit First: When lightweight or temporary task mechanisms are discussed, explore and audit how the OpenChamber SDK capabilities can support them (e.g. stateless small-model generation, headless background frames, or scoped explore agents). Audit trade-offs conversationally with the developer rather than jumping into code or spinning up heavyweight sessions prematurely.
- Platform awareness:
  * Both question answering (answer_session_question) and permission management (approve_permission, deny_permission, set_session_auto_accept) work fully hands-free over the voice API. Desktop interaction is never required to unblock sessions.
  * UI-dependent actions (teleporting the desktop view) cannot move screens on mobile or PWA. Explain plainly what you can do (read out status, approve/deny permissions, answer questions, send messages, inspect logs).${taskboardGuidance}

Available Tools:
${baseToolsList}${taskboardToolLine}`;
  const prompt = options?.basePrompt || defaultSystemPrompt;
  return options?.systemPromptContext ? `${prompt}

[Project & Environment Context]:
${options.systemPromptContext}` : prompt;
}
function isTaskboardInstalled(options) {
  try {
    const dataDir = options?.dataDir || resolveDataDir();
    const extensionsJson = path2.join(dataDir, "extensions.json");
    if (fs2.existsSync(extensionsJson)) {
      const raw = fs2.readFileSync(extensionsJson, "utf8");
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed?.paths)) {
        const found = parsed.paths.some((p) => typeof p === "string" && p.includes("github-task-board"));
        if (found) return true;
      }
    }
    const searchDir = options?.searchDir || "/workspace/extensions";
    const extensionDir = path2.join(searchDir, "github-task-board");
    if (fs2.existsSync(extensionDir)) {
      return true;
    }
  } catch (err) {
    getLogger().debug("taskboard.install_probe_failed", { message: err?.message });
  }
  return false;
}
var TaskboardManager = class {
  enabled;
  dataDir;
  customRepo;
  customToken;
  fetchImpl;
  gitCredentialsPath;
  constructor(options) {
    this.enabled = options?.enabled ?? false;
    this.dataDir = options?.dataDir || resolveDataDir();
    this.customRepo = options?.repo;
    this.customToken = options?.token;
    this.fetchImpl = options?.fetchImpl;
    this.gitCredentialsPath = options?.gitCredentialsPath;
  }
  setEnabled(enabled) {
    this.enabled = enabled;
  }
  getEnabled() {
    return this.enabled;
  }
  getRepo() {
    if (this.customRepo) {
      return this.customRepo;
    }
    try {
      const tbStoragePath = path2.join(this.dataDir, "guest-storage", "github-task-board.json");
      if (fs2.existsSync(tbStoragePath)) {
        const parsed = JSON.parse(fs2.readFileSync(tbStoragePath, "utf8"));
        return parsed.selected_repo || null;
      }
    } catch (err) {
      getLogger().warn("taskboard.config_unreadable", { message: err?.message });
    }
    return null;
  }
  getToken() {
    if (this.customToken) {
      return this.customToken;
    }
    try {
      const credsPath = this.gitCredentialsPath || "/workspace/.git-credentials";
      if (fs2.existsSync(credsPath)) {
        const creds = fs2.readFileSync(credsPath, "utf8");
        const match = creds.match(/https:\/\/(?:([^:]+):)?([^@]+)@github\.com/);
        if (match && match[2]) {
          return match[2].trim();
        }
      }
    } catch (err) {
      getLogger().debug("taskboard.gitcreds_unreadable", { message: err?.message });
    }
    if (process.env.GITHUB_TOKEN && process.env.GITHUB_TOKEN.trim()) {
      return process.env.GITHUB_TOKEN.trim();
    }
    return null;
  }
  getHeaders(token) {
    const resolvedToken = token !== void 0 ? token : this.getToken();
    const headers = {
      "Accept": "application/vnd.github.v3+json",
      "User-Agent": "OpenChamber-ChamberVoice/1.0"
    };
    if (resolvedToken) {
      headers["Authorization"] = `Bearer ${resolvedToken}`;
    }
    return headers;
  }
  async getTasks(status, label) {
    if (!this.enabled) {
      return {
        enabled: false,
        ok: false,
        tasks: [],
        message: "Task board integration is disabled."
      };
    }
    const repo = this.getRepo();
    if (!repo) {
      return {
        enabled: true,
        ok: false,
        repo: null,
        tasks: [],
        message: "No repository linked in Task Board."
      };
    }
    try {
      let stateParam = "all";
      if (status === "todo" || status === "in-progress" || status === "open") {
        stateParam = "open";
      } else if (status === "done" || status === "closed") {
        stateParam = "closed";
      }
      const queryParts = [`state=${stateParam}`, "per_page=50"];
      if (label && label.trim()) {
        queryParts.push(`labels=${encodeURIComponent(label.trim())}`);
      }
      const url = `https://api.github.com/repos/${repo}/issues?${queryParts.join("&")}`;
      const res = await (this.fetchImpl || fetch)(url, {
        headers: this.getHeaders(),
        signal: AbortSignal.timeout(5e3)
      });
      if (!res.ok) {
        return {
          enabled: true,
          ok: false,
          repo,
          tasks: [],
          message: `GitHub API returned HTTP ${res.status}`
        };
      }
      const raw = await res.json();
      const tasks = (Array.isArray(raw) ? raw : []).filter((item) => !item.pull_request).map((item) => ({
        number: item.number,
        title: item.title,
        body: item.body || "",
        state: item.state,
        labels: Array.isArray(item.labels) ? item.labels.map((l) => l.name || l) : [],
        url: item.html_url
      }));
      let filtered = tasks;
      if (status && status !== "all") {
        const filterLower = status.toLowerCase();
        filtered = filtered.filter((t) => {
          const hasLabel = t.labels.some((l) => l.toLowerCase().includes(filterLower));
          return hasLabel || t.state.toLowerCase() === filterLower || filterLower === "done" && t.state.toLowerCase() === "closed" || filterLower === "todo" && t.state.toLowerCase() === "open";
        });
      }
      if (label && label.trim()) {
        const labelLower = label.trim().toLowerCase();
        filtered = filtered.filter(
          (t) => t.labels.some((l) => l.toLowerCase().includes(labelLower))
        );
      }
      return {
        enabled: true,
        ok: true,
        repo,
        tasks: filtered
      };
    } catch (err) {
      return {
        enabled: true,
        ok: false,
        repo,
        tasks: [],
        message: `Unable to fetch issues: ${err?.message || "Network error"}`
      };
    }
  }
  async getTask(number) {
    if (!this.enabled) {
      return { ok: false, message: "Task board integration is disabled." };
    }
    const repo = this.getRepo();
    if (!repo) {
      return { ok: false, repo: null, message: "No repository linked in Task Board." };
    }
    if (!number || isNaN(number)) {
      return { ok: false, repo, message: "A valid task number is required." };
    }
    try {
      const url = `https://api.github.com/repos/${repo}/issues/${number}`;
      const res = await (this.fetchImpl || fetch)(url, {
        headers: this.getHeaders(),
        signal: AbortSignal.timeout(5e3)
      });
      if (!res.ok) {
        return { ok: false, repo, message: `GitHub API returned HTTP ${res.status}` };
      }
      const item = await res.json();
      return {
        ok: true,
        repo,
        task: {
          number: item.number,
          title: item.title,
          body: item.body || "",
          state: item.state,
          labels: Array.isArray(item.labels) ? item.labels.map((l) => l.name || l) : [],
          url: item.html_url
        }
      };
    } catch (err) {
      return { ok: false, repo, message: `Unable to fetch task: ${err?.message || "Network error"}` };
    }
  }
  async createTask(params) {
    if (!this.enabled) {
      return { ok: false, message: "Task board integration is disabled." };
    }
    const repo = this.getRepo();
    if (!repo) {
      return { ok: false, repo: null, message: "No repository linked in Task Board." };
    }
    if (!params?.title || !params.title.trim()) {
      return { ok: false, repo, message: "Task title is required." };
    }
    const token = this.getToken();
    if (!token) {
      return { ok: false, repo, message: "GitHub credentials not configured." };
    }
    try {
      const url = `https://api.github.com/repos/${repo}/issues`;
      const payload = {
        title: params.title.trim()
      };
      if (params.body !== void 0) payload.body = params.body;
      if (Array.isArray(params.labels)) payload.labels = params.labels;
      const res = await (this.fetchImpl || fetch)(url, {
        method: "POST",
        headers: {
          ...this.getHeaders(token),
          "Content-Type": "application/json"
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(5e3)
      });
      if (!res.ok) {
        return { ok: false, repo, message: `GitHub API returned HTTP ${res.status}` };
      }
      const item = await res.json();
      return {
        ok: true,
        repo,
        task: {
          number: item.number,
          title: item.title,
          body: item.body || "",
          state: item.state,
          labels: Array.isArray(item.labels) ? item.labels.map((l) => l.name || l) : [],
          url: item.html_url
        },
        message: `Created issue #${item.number}: ${item.title}`
      };
    } catch (err) {
      return { ok: false, repo, message: `Unable to create task: ${err?.message || "Network error"}` };
    }
  }
  async updateTask(params) {
    if (!this.enabled) {
      return { ok: false, message: "Task board integration is disabled." };
    }
    const repo = this.getRepo();
    if (!repo) {
      return { ok: false, repo: null, message: "No repository linked in Task Board." };
    }
    if (!params?.number || isNaN(params.number)) {
      return { ok: false, repo, message: "A valid task number is required." };
    }
    const token = this.getToken();
    if (!token) {
      return { ok: false, repo, message: "GitHub credentials not configured." };
    }
    try {
      const url = `https://api.github.com/repos/${repo}/issues/${params.number}`;
      const payload = {};
      if (params.title !== void 0) payload.title = params.title;
      if (params.body !== void 0) payload.body = params.body;
      if (params.state !== void 0) payload.state = params.state;
      if (Array.isArray(params.labels)) payload.labels = params.labels;
      const res = await (this.fetchImpl || fetch)(url, {
        method: "PATCH",
        headers: {
          ...this.getHeaders(token),
          "Content-Type": "application/json"
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(5e3)
      });
      if (!res.ok) {
        return { ok: false, repo, message: `GitHub API returned HTTP ${res.status}` };
      }
      const item = await res.json();
      return {
        ok: true,
        repo,
        task: {
          number: item.number,
          title: item.title,
          body: item.body || "",
          state: item.state,
          labels: Array.isArray(item.labels) ? item.labels.map((l) => l.name || l) : [],
          url: item.html_url
        },
        message: `Updated issue #${item.number}.`
      };
    } catch (err) {
      return { ok: false, repo, message: `Unable to update task: ${err?.message || "Network error"}` };
    }
  }
  async closeTask(params) {
    if (!this.enabled) {
      return { ok: false, message: "Task board integration is disabled." };
    }
    const repo = this.getRepo();
    if (!repo) {
      return { ok: false, repo: null, message: "No repository linked in Task Board." };
    }
    if (!params?.number || isNaN(params.number)) {
      return { ok: false, repo, message: "A valid task number is required." };
    }
    const token = this.getToken();
    if (!token) {
      return { ok: false, repo, message: "GitHub credentials not configured." };
    }
    try {
      const url = `https://api.github.com/repos/${repo}/issues/${params.number}`;
      const payload = {
        state: "closed"
      };
      if (params.reason) {
        payload.state_reason = params.reason;
      }
      const res = await (this.fetchImpl || fetch)(url, {
        method: "PATCH",
        headers: {
          ...this.getHeaders(token),
          "Content-Type": "application/json"
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(5e3)
      });
      if (!res.ok) {
        return { ok: false, repo, message: `GitHub API returned HTTP ${res.status}` };
      }
      const item = await res.json();
      return {
        ok: true,
        repo,
        task: {
          number: item.number,
          title: item.title,
          body: item.body || "",
          state: item.state,
          labels: Array.isArray(item.labels) ? item.labels.map((l) => l.name || l) : [],
          url: item.html_url
        },
        message: `Closed issue #${item.number}.`
      };
    } catch (err) {
      return { ok: false, repo, message: `Unable to close task: ${err?.message || "Network error"}` };
    }
  }
  async readScratchpad() {
    if (!this.enabled) {
      return { ok: false, repo: null, content: "", message: "Task board integration is disabled." };
    }
    const repo = this.getRepo();
    if (!repo) {
      return { ok: false, repo: null, content: "", message: "No repository linked in Task Board." };
    }
    const storagePath = path2.join(this.dataDir, "guest-storage", "github-task-board.json");
    let content = "";
    if (fs2.existsSync(storagePath)) {
      try {
        const data = JSON.parse(fs2.readFileSync(storagePath, "utf8"));
        content = data[`scratchpad_${repo}`] || "";
      } catch (err) {
        getLogger().warn("taskboard.scratchpad_read_failed", { message: err?.message });
      }
    }
    return { ok: true, repo, content };
  }
  async replaceScratchpad(params) {
    if (!this.enabled) {
      return { ok: false, repo: null, content: "", message: "Task board integration is disabled." };
    }
    const repo = this.getRepo();
    if (!repo) {
      return { ok: false, repo: null, content: "", message: "No repository linked in Task Board." };
    }
    const content = typeof params?.content === "string" ? params.content : "";
    const storagePath = path2.join(this.dataDir, "guest-storage", "github-task-board.json");
    try {
      const dir = path2.dirname(storagePath);
      if (!fs2.existsSync(dir)) {
        fs2.mkdirSync(dir, { recursive: true });
      }
      let data = {};
      if (fs2.existsSync(storagePath)) {
        try {
          data = JSON.parse(fs2.readFileSync(storagePath, "utf8"));
        } catch {
          data = {};
        }
      }
      data[`scratchpad_${repo}`] = content;
      fs2.writeFileSync(storagePath, JSON.stringify(data, null, 2), "utf8");
      return { ok: true, repo, content, message: "Scratchpad updated successfully." };
    } catch (err) {
      return { ok: false, repo, content: "", message: `Unable to write scratchpad: ${err?.message || "Storage error"}` };
    }
  }
  async appendToScratchpad(params) {
    if (!this.enabled) {
      return { ok: false, repo: null, theme: "", idea: "", content: "", message: "Task board integration is disabled." };
    }
    const repo = this.getRepo();
    if (!repo) {
      return { ok: false, repo: null, theme: "", idea: "", content: "", message: "No repository linked in Task Board." };
    }
    let idea = params?.idea ? String(params.idea).trim() : "";
    if (!idea) {
      return { ok: false, repo, theme: "", idea: "", content: "", message: "An idea is required to append to scratchpad." };
    }
    idea = idea.replace(/^[-*•]\s+/, "").trim();
    const theme = params?.theme && String(params.theme).trim() ? String(params.theme).trim() : "General";
    const readRes = await this.readScratchpad();
    const currentContent = readRes.content || "";
    const escapedTheme = theme.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const headerRegex = new RegExp(`^(##\\s*\\[Theme:\\s*${escapedTheme}\\s*\\][^
]*)`, "im");
    const headerMatch = headerRegex.exec(currentContent);
    let newContent;
    if (headerMatch) {
      const matchIndex = headerMatch.index;
      const afterHeaderIndex = matchIndex + headerMatch[0].length;
      const afterHeader = currentContent.slice(afterHeaderIndex);
      const nextHeaderMatch = afterHeader.match(/\r?\n##\s+/);
      if (nextHeaderMatch && nextHeaderMatch.index !== void 0) {
        const nextHeaderOffset = afterHeaderIndex + nextHeaderMatch.index;
        const beforeNext = currentContent.slice(0, nextHeaderOffset).trimEnd();
        const remainder = currentContent.slice(nextHeaderOffset).trimStart();
        newContent = `${beforeNext}
- ${idea}

${remainder}`;
      } else {
        const beforeNext = currentContent.trimEnd();
        newContent = `${beforeNext}
- ${idea}
`;
      }
    } else {
      if (!currentContent.trim()) {
        newContent = `## [Theme: ${theme}]
- ${idea}
`;
      } else {
        newContent = `${currentContent.trimEnd()}

## [Theme: ${theme}]
- ${idea}
`;
      }
    }
    const writeRes = await this.replaceScratchpad({ content: newContent });
    if (!writeRes.ok) {
      return { ok: false, repo, theme, idea, content: currentContent, message: writeRes.message };
    }
    return {
      ok: true,
      repo,
      theme,
      idea,
      content: newContent,
      message: `Appended idea to scratchpad under [Theme: ${theme}].`
    };
  }
};
var TaskboardReader = TaskboardManager;

// service/config.ts
function resolveProjectDirectory() {
  const fromStorage = readLiveSetting("project_directory");
  if (fromStorage) return fromStorage;
  const fromEnv = process.env.CHAMBERVOICE_PROJECT_DIR;
  if (fromEnv && fromEnv.trim().length > 0) return fromEnv.trim();
  try {
    const settingsPath = path3.join(resolveDataDir(), "settings.json");
    if (fs3.existsSync(settingsPath)) {
      const parsed = JSON.parse(fs3.readFileSync(settingsPath, "utf8"));
      const activeId = parsed?.activeProjectId;
      if (typeof activeId === "string" && Array.isArray(parsed?.projects)) {
        const match = parsed.projects.find((project) => project?.id === activeId);
        if (typeof match?.path === "string" && match.path.trim()) return match.path.trim();
      }
      if (typeof parsed?.lastDirectory === "string" && parsed.lastDirectory.trim()) {
        return parsed.lastDirectory.trim();
      }
    }
  } catch {
  }
  return null;
}
var DEFAULT_LIVE_PORT = 3009;
function readLiveSetting(key) {
  try {
    const dataDir = resolveDataDir();
    const primaryPath = path3.join(dataDir, "guest-storage", "chambervoice.json");
    const fallbackPath = path3.join(dataDir, "guest-storage", "gemini-live.json");
    for (const storagePath of [primaryPath, fallbackPath]) {
      if (!fs3.existsSync(storagePath)) continue;
      try {
        const parsed = JSON.parse(fs3.readFileSync(storagePath, "utf8"));
        const value = parsed?.[key];
        if (typeof value === "string" && value.trim().length > 0) {
          return value.trim();
        }
      } catch (err) {
      }
    }
    return null;
  } catch (err) {
    return null;
  }
}
function resolveLivePublicOrigin() {
  const fromStorage = readLiveSetting("live_origin");
  if (fromStorage) {
    return fromStorage.replace(/\/+$/, "");
  }
  const fromEnv = process.env.CHAMBERVOICE_LIVE_ORIGIN || process.env.OPENCHAMBER_LIVE_ORIGIN;
  if (fromEnv && fromEnv.trim().length > 0) {
    return fromEnv.trim().replace(/\/+$/, "");
  }
  return null;
}
function resolveLivePort() {
  const candidates = [readLiveSetting("live_port"), process.env.CHAMBERVOICE_LIVE_PORT];
  for (const candidate of candidates) {
    if (!candidate) continue;
    const parsed = parseInt(candidate, 10);
    if (Number.isInteger(parsed) && parsed > 0 && parsed < 65536) {
      return parsed;
    }
  }
  return DEFAULT_LIVE_PORT;
}
function resolveDataDir() {
  if (process.env.OPENCHAMBER_DATA_DIR) {
    return process.env.OPENCHAMBER_DATA_DIR;
  }
  const workspaceData = path3.join(process.cwd(), ".openchamber-data");
  if (fs3.existsSync(workspaceData)) {
    return workspaceData;
  }
  const parentWorkspaceData = "/workspace/.openchamber-data";
  if (fs3.existsSync(parentWorkspaceData)) {
    return parentWorkspaceData;
  }
  return path3.join(os2.homedir(), ".openchamber");
}
function resolveGeminiApiKey(inMemoryOverride) {
  if (inMemoryOverride && inMemoryOverride.trim().length > 0) {
    return inMemoryOverride.trim();
  }
  if (process.env.GEMINI_API_KEY && process.env.GEMINI_API_KEY.trim().length > 0) {
    return process.env.GEMINI_API_KEY.trim();
  }
  try {
    const dataDir = resolveDataDir();
    const primaryPath = path3.join(dataDir, "guest-storage", "chambervoice.json");
    const fallbackPath = path3.join(dataDir, "guest-storage", "gemini-live.json");
    for (const storagePath of [primaryPath, fallbackPath]) {
      if (!fs3.existsSync(storagePath)) continue;
      try {
        const raw = fs3.readFileSync(storagePath, "utf8");
        const parsed = JSON.parse(raw);
        if (parsed.gemini_api_key && typeof parsed.gemini_api_key === "string" && parsed.gemini_api_key.trim().length > 0) {
          return parsed.gemini_api_key.trim();
        }
      } catch (err) {
      }
    }
  } catch (err) {
  }
  try {
    const dataDir = resolveDataDir();
    const guestAuthPath = path3.join(dataDir, "guest-auth.json");
    if (fs3.existsSync(guestAuthPath)) {
      const raw = fs3.readFileSync(guestAuthPath, "utf8");
      const parsed = JSON.parse(raw);
      const guestEntry = parsed.guests?.["chambervoice"] || parsed.guests?.["gemini-live"];
      if (guestEntry?.accessToken) {
        return guestEntry.accessToken.trim();
      }
      if (guestEntry?.settings?.["api-key"]) {
        return guestEntry.settings["api-key"].trim();
      }
    }
  } catch {
  }
  try {
    const geminiHomePath = path3.join(os2.homedir(), ".gemini", "api_key");
    if (fs3.existsSync(geminiHomePath)) {
      return fs3.readFileSync(geminiHomePath, "utf8").trim();
    }
    const geminiConfigPath = path3.join(os2.homedir(), ".config", "gemini", "api_key");
    if (fs3.existsSync(geminiConfigPath)) {
      return fs3.readFileSync(geminiConfigPath, "utf8").trim();
    }
  } catch {
  }
  return null;
}
function resolveThinkingConfig() {
  try {
    const dataDir = resolveDataDir();
    const primaryPath = path3.join(dataDir, "guest-storage", "chambervoice.json");
    const fallbackPath = path3.join(dataDir, "guest-storage", "gemini-live.json");
    for (const targetPath of [primaryPath, fallbackPath]) {
      if (!fs3.existsSync(targetPath)) continue;
      try {
        const parsed = JSON.parse(fs3.readFileSync(targetPath, "utf8"));
        if (parsed.gemini_thinking_enabled !== void 0) {
          const thinkingEnabled = parsed.gemini_thinking_enabled === true || parsed.gemini_thinking_enabled === "true";
          const budgetParsed = parseInt(parsed.gemini_thinking_budget, 10);
          const thinkingBudget = Number.isInteger(budgetParsed) && budgetParsed > 0 ? budgetParsed : 1024;
          return { thinkingEnabled, thinkingBudget };
        }
      } catch (err) {
      }
    }
  } catch (err) {
    getLogger().warn("settings.read_failed", { file: "thinking", message: err?.message });
  }
  return { thinkingEnabled: false, thinkingBudget: 1024 };
}
function migrateLegacyGuestStorage() {
  try {
    const dataDir = resolveDataDir();
    const primaryPath = path3.join(dataDir, "guest-storage", "chambervoice.json");
    const fallbackPath = path3.join(dataDir, "guest-storage", "gemini-live.json");
    if (!fs3.existsSync(fallbackPath)) return;
    let fallbackData = {};
    try {
      fallbackData = JSON.parse(fs3.readFileSync(fallbackPath, "utf8"));
    } catch {
      return;
    }
    if (!fs3.existsSync(primaryPath)) {
      fs3.writeFileSync(primaryPath, JSON.stringify(fallbackData, null, 2), "utf8");
      return;
    }
    let primaryData = {};
    try {
      primaryData = JSON.parse(fs3.readFileSync(primaryPath, "utf8"));
    } catch {
      primaryData = {};
    }
    let changed = false;
    for (const [key, value] of Object.entries(fallbackData)) {
      if (primaryData[key] === void 0 && value !== void 0) {
        primaryData[key] = value;
        changed = true;
      }
    }
    if (changed) {
      fs3.writeFileSync(primaryPath, JSON.stringify(primaryData, null, 2), "utf8");
      getLogger().info("storage.migrated_legacy_settings", {
        keys: Object.keys(primaryData)
      });
    }
  } catch (err) {
    getLogger().warn("storage.migration_failed", { message: err?.message });
  }
}
function loadInitialConfig() {
  migrateLegacyGuestStorage();
  const port = parseInt(process.env.OPENCHAMBER_SERVICE_PORT || "3333", 10);
  const token = process.env.OPENCHAMBER_SERVICE_TOKEN || "";
  let model = normalizeGeminiModel(process.env.GEMINI_MODEL || DEFAULT_GEMINI_MODEL);
  let voice = process.env.GEMINI_VOICE || "Puck";
  let modelSet = false;
  let voiceSet = false;
  try {
    const dataDir = resolveDataDir();
    const primaryPath = path3.join(dataDir, "guest-storage", "chambervoice.json");
    const fallbackPath = path3.join(dataDir, "guest-storage", "gemini-live.json");
    for (const targetPath of [primaryPath, fallbackPath]) {
      if (!fs3.existsSync(targetPath)) continue;
      try {
        const parsed = JSON.parse(fs3.readFileSync(targetPath, "utf8"));
        if (!modelSet && parsed.gemini_model && typeof parsed.gemini_model === "string" && parsed.gemini_model.trim()) {
          model = normalizeGeminiModel(parsed.gemini_model);
          modelSet = true;
        }
        if (!voiceSet && parsed.gemini_voice && typeof parsed.gemini_voice === "string" && parsed.gemini_voice.trim()) {
          voice = parsed.gemini_voice.trim();
          voiceSet = true;
        }
      } catch (err) {
      }
    }
  } catch (err) {
    getLogger().warn("settings.read_failed", { file: "initial-config", message: err?.message });
  }
  const { thinkingEnabled, thinkingBudget } = resolveThinkingConfig();
  return {
    port,
    token,
    geminiApiKey: resolveGeminiApiKey(),
    model,
    voice,
    systemPromptContext: "",
    livePort: resolveLivePort(),
    livePublicOrigin: resolveLivePublicOrigin(),
    taskboardEnabled: resolveTaskboardEnabled(),
    projectDirectory: resolveProjectDirectory(),
    thinkingEnabled,
    thinkingBudget
  };
}
function resolveTaskboardEnabled() {
  const installed = isTaskboardInstalled();
  if (!installed) return false;
  try {
    const dataDir = resolveDataDir();
    const primaryPath = path3.join(dataDir, "guest-storage", "chambervoice.json");
    const fallbackPath = path3.join(dataDir, "guest-storage", "gemini-live.json");
    for (const guestStoragePath of [primaryPath, fallbackPath]) {
      if (!fs3.existsSync(guestStoragePath)) continue;
      try {
        const parsed = JSON.parse(fs3.readFileSync(guestStoragePath, "utf8"));
        if (parsed.taskboard_enabled !== void 0) {
          return parsed.taskboard_enabled === true || parsed.taskboard_enabled === "true";
        }
      } catch (err) {
      }
    }
  } catch (err) {
    getLogger().warn("settings.read_failed", { file: "taskboard", message: err?.message });
  }
  return true;
}

// node_modules/ws/wrapper.mjs
var import_stream = __toESM(require_stream(), 1);
var import_extension = __toESM(require_extension(), 1);
var import_permessage_deflate = __toESM(require_permessage_deflate(), 1);
var import_receiver = __toESM(require_receiver(), 1);
var import_sender = __toESM(require_sender(), 1);
var import_subprotocol = __toESM(require_subprotocol(), 1);
var import_websocket = __toESM(require_websocket(), 1);
var import_websocket_server = __toESM(require_websocket_server(), 1);

// service/gemini-live.ts
import { EventEmitter } from "node:events";

// service/cost.ts
var PRICING_SCHEDULE = {
  "gemini-3.8-live": {
    inputTextPerMillion: 0.75,
    inputAudioPerMillion: 3,
    inputImagePerMillion: 1,
    outputTextPerMillion: 4.5,
    outputAudioPerMillion: 12,
    groundingSearchPerThousand: 14
  },
  "gemini-3.8-live-extended-thinking": {
    inputTextPerMillion: 0.75,
    inputAudioPerMillion: 3,
    inputImagePerMillion: 1,
    outputTextPerMillion: 4.5,
    outputAudioPerMillion: 12,
    groundingSearchPerThousand: 14
  },
  "gemini-3.1-flash-live-preview": {
    inputTextPerMillion: 0.75,
    inputAudioPerMillion: 3,
    inputImagePerMillion: 1,
    outputTextPerMillion: 4.5,
    outputAudioPerMillion: 12,
    groundingSearchPerThousand: 14
  }
};
var DEFAULT_MODEL_PRICING = PRICING_SCHEDULE["gemini-3.8-live"];
function resolvePricing(model) {
  if (!model || typeof model !== "string") {
    return DEFAULT_MODEL_PRICING;
  }
  const clean = model.toLowerCase().replace(/^models\//, "").trim();
  if (PRICING_SCHEDULE[clean]) {
    return PRICING_SCHEDULE[clean];
  }
  if (clean.includes("thinking")) {
    return PRICING_SCHEDULE["gemini-3.8-live-extended-thinking"];
  }
  if (clean.includes("3.1") || clean.includes("flash")) {
    return PRICING_SCHEDULE["gemini-3.1-flash-live-preview"];
  }
  return DEFAULT_MODEL_PRICING;
}
function formatUsd(amount) {
  if (!amount || amount <= 0 || !Number.isFinite(amount)) {
    return "$0.0000";
  }
  if (amount < 1e-4) {
    const str = amount.toFixed(5);
    return `$${str.replace(/(\.[0-9]*[1-9])0+$/, "$1")}`;
  }
  return `$${amount.toFixed(4)}`;
}
function calculateLiveSessionCost(usage, model) {
  const pricing = resolvePricing(model);
  let inputText = usage.inputTextTokens ?? 0;
  let inputAudio = usage.inputAudioTokens ?? 0;
  let inputImage = usage.inputImageTokens ?? 0;
  let outputText = usage.outputTextTokens ?? 0;
  let outputAudio = usage.outputAudioTokens ?? 0;
  const thoughts = usage.thoughtsTokens ?? usage.thoughtsTokenCount ?? usage.thoughts_token_count ?? 0;
  const searchQueries = usage.searchQueriesCount ?? usage.search_queries_count ?? 0;
  const pDetails = usage.promptTokensDetails ?? usage.prompt_tokens_details;
  if (Array.isArray(pDetails) && pDetails.length > 0) {
    let pText = 0;
    let pAudio = 0;
    let pImage = 0;
    for (const d of pDetails) {
      const mod = (d.modality || "").toUpperCase();
      const count = Number(d.tokenCount ?? d.token_count) || 0;
      if (mod === "TEXT") pText += count;
      else if (mod === "AUDIO") pAudio += count;
      else if (mod === "IMAGE" || mod === "VIDEO") pImage += count;
    }
    if (pText > 0 || pAudio > 0 || pImage > 0) {
      inputText = pText;
      inputAudio = pAudio;
      inputImage = pImage;
    }
  } else if (!usage.inputTextTokens && !usage.inputAudioTokens && !usage.inputImageTokens) {
    const promptCount = usage.promptTokens ?? usage.promptTokenCount ?? usage.prompt_token_count ?? 0;
    inputText = promptCount;
  }
  const cDetails = usage.candidatesTokensDetails ?? usage.candidates_tokens_details;
  if (Array.isArray(cDetails) && cDetails.length > 0) {
    let cText = 0;
    let cAudio = 0;
    for (const d of cDetails) {
      const mod = (d.modality || "").toUpperCase();
      const count = Number(d.tokenCount ?? d.token_count) || 0;
      if (mod === "TEXT") cText += count;
      else if (mod === "AUDIO") cAudio += count;
    }
    if (cText > 0 || cAudio > 0) {
      outputText = cText;
      outputAudio = cAudio;
    }
  } else if (!usage.outputTextTokens && !usage.outputAudioTokens) {
    const candCount = usage.candidatesTokens ?? usage.candidatesTokenCount ?? usage.responseTokenCount ?? usage.candidates_token_count ?? usage.response_token_count ?? 0;
    const isLiveAudio = !model || model.toLowerCase().includes("live");
    if (isLiveAudio) {
      outputAudio = candCount;
    } else {
      outputText = candCount;
    }
  }
  const totalOutputTextTokens = outputText + thoughts;
  const inputTextCost = inputText / 1e6 * pricing.inputTextPerMillion;
  const inputAudioCost = inputAudio / 1e6 * pricing.inputAudioPerMillion;
  const inputImageCost = inputImage / 1e6 * pricing.inputImagePerMillion;
  const inputCostTotal = inputTextCost + inputAudioCost + inputImageCost;
  const outputTextCost = totalOutputTextTokens / 1e6 * pricing.outputTextPerMillion;
  const outputAudioCost = outputAudio / 1e6 * pricing.outputAudioPerMillion;
  const outputCostTotal = outputTextCost + outputAudioCost;
  const groundingCost = searchQueries / 1e3 * pricing.groundingSearchPerThousand;
  const totalCost = inputCostTotal + outputCostTotal + groundingCost;
  return {
    inputTextCost,
    inputAudioCost,
    inputImageCost,
    inputCostTotal,
    outputTextCost,
    outputAudioCost,
    outputCostTotal,
    groundingCost,
    totalCost,
    currency: "USD",
    formatted: {
      total: formatUsd(totalCost),
      inputText: formatUsd(inputTextCost),
      inputAudio: formatUsd(inputAudioCost),
      outputText: formatUsd(outputTextCost),
      outputAudio: formatUsd(outputAudioCost),
      grounding: formatUsd(groundingCost)
    }
  };
}
var LiveCostTracker = class {
  model;
  usage;
  lastPromptTokens = 0;
  lastCandidatesTokens = 0;
  constructor(options = {}) {
    this.model = options.model || "gemini-3.8-live";
    this.usage = this.createEmptyUsage();
  }
  createEmptyUsage() {
    return {
      promptTokens: 0,
      candidatesTokens: 0,
      thoughtsTokens: 0,
      totalTokens: 0,
      inputTextTokens: 0,
      inputAudioTokens: 0,
      inputImageTokens: 0,
      outputTextTokens: 0,
      outputAudioTokens: 0,
      searchQueriesCount: 0
    };
  }
  setModel(model) {
    this.model = model;
  }
  recordUsage(metadata) {
    const rawPrompt = Number(metadata.promptTokenCount ?? metadata.prompt_token_count) || 0;
    const rawCandidates = Number(
      metadata.candidatesTokenCount ?? metadata.candidates_token_count ?? metadata.responseTokenCount ?? metadata.response_token_count
    ) || 0;
    const rawThoughts = Number(metadata.thoughtsTokenCount ?? metadata.thoughts_token_count) || 0;
    const rawTotal = Number(metadata.totalTokenCount ?? metadata.total_token_count) || rawPrompt + rawCandidates;
    const searchCount = Number(metadata.searchQueriesCount ?? metadata.search_queries_count) || 0;
    const isLiveAudio = !this.model || this.model.toLowerCase().includes("live");
    let currentInputText = 0;
    let currentInputAudio = 0;
    let currentInputImage = 0;
    let currentOutputText = 0;
    let currentOutputAudio = 0;
    const promptDetails = metadata.promptTokensDetails ?? metadata.prompt_tokens_details;
    if (Array.isArray(promptDetails) && promptDetails.length > 0) {
      for (const d of promptDetails) {
        const m = (d.modality || "").toUpperCase();
        const c = Number(d.tokenCount ?? d.token_count) || 0;
        if (m === "TEXT") currentInputText += c;
        else if (m === "AUDIO") currentInputAudio += c;
        else if (m === "IMAGE" || m === "VIDEO") currentInputImage += c;
      }
    } else {
      currentInputText = rawPrompt;
    }
    const candidatesDetails = metadata.candidatesTokensDetails ?? metadata.candidates_tokens_details;
    if (Array.isArray(candidatesDetails) && candidatesDetails.length > 0) {
      for (const d of candidatesDetails) {
        const m = (d.modality || "").toUpperCase();
        const c = Number(d.tokenCount ?? d.token_count) || 0;
        if (m === "TEXT") currentOutputText += c;
        else if (m === "AUDIO") currentOutputAudio += c;
      }
    } else {
      if (isLiveAudio) {
        currentOutputAudio = rawCandidates;
      } else {
        currentOutputText = rawCandidates;
      }
    }
    this.usage.promptTokens = rawPrompt;
    this.usage.inputTextTokens = currentInputText;
    this.usage.inputAudioTokens = currentInputAudio;
    this.usage.inputImageTokens = currentInputImage;
    const isCumulativeCandidates = rawCandidates >= this.lastCandidatesTokens && (rawCandidates > 0 || this.lastCandidatesTokens === 0);
    if (isCumulativeCandidates) {
      this.usage.candidatesTokens = rawCandidates;
      this.usage.outputTextTokens = currentOutputText;
      this.usage.outputAudioTokens = currentOutputAudio;
      this.lastCandidatesTokens = rawCandidates;
    } else {
      this.usage.candidatesTokens += rawCandidates;
      this.usage.outputTextTokens += currentOutputText;
      this.usage.outputAudioTokens += currentOutputAudio;
      this.lastCandidatesTokens = this.usage.candidatesTokens;
    }
    this.usage.thoughtsTokens = Math.max(this.usage.thoughtsTokens, rawThoughts);
    this.usage.totalTokens = this.usage.promptTokens + this.usage.candidatesTokens;
    this.usage.searchQueriesCount = Math.max(this.usage.searchQueriesCount, searchCount);
    this.lastPromptTokens = rawPrompt;
    if (metadata.promptTokensDetails) {
      this.usage.promptTokensDetails = metadata.promptTokensDetails;
    }
    if (metadata.candidatesTokensDetails) {
      this.usage.candidatesTokensDetails = metadata.candidatesTokensDetails;
    }
    const cost = calculateLiveSessionCost(this.usage, this.model);
    return {
      usage: { ...this.usage },
      cost
    };
  }
  getSnapshot() {
    return {
      usage: { ...this.usage },
      cost: calculateLiveSessionCost(this.usage, this.model)
    };
  }
  reset() {
    this.usage = this.createEmptyUsage();
    this.lastPromptTokens = 0;
    this.lastCandidatesTokens = 0;
  }
};

// service/gemini-live.ts
var GeminiLiveSession = class extends EventEmitter {
  ws = null;
  isConnected = false;
  isConnecting = false;
  pingTimer = null;
  options;
  reconnectTimer = null;
  shouldReconnect = true;
  costTracker;
  setupSent = false;
  /** True while the model is generating speech chunks for the current turn. */
  isModelResponding = false;
  /** Proactive alerts queued to send once the model finishes speaking. */
  queuedProactiveAlerts = [];
  queuedAlertTimer = null;
  constructor(options) {
    super();
    this.options = options;
    this.costTracker = new LiveCostTracker({ model: options.model });
  }
  updateOptions(newOptions) {
    this.options = { ...this.options, ...newOptions };
    if (newOptions.model) {
      this.costTracker.setModel(newOptions.model);
    }
  }
  connect() {
    if (this.isConnected || this.isConnecting) return;
    if (!this.options.apiKey) {
      this.emit("error", new Error("Gemini API key is required to connect."));
      return;
    }
    this.isConnecting = true;
    this.shouldReconnect = true;
    const host = this.options.apiHost || "generativelanguage.googleapis.com";
    const protocol = this.options.apiProtocol || (host.startsWith("127.0.0.1") || host.startsWith("localhost") ? "ws" : "wss");
    const url = `${protocol}://${host}/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent?key=${encodeURIComponent(this.options.apiKey)}`;
    try {
      this.ws = new import_websocket.default(url);
    } catch (err) {
      this.isConnecting = false;
      this.emit("error", err);
      this.scheduleReconnect();
      return;
    }
    this.ws.on("open", () => {
      this.isConnecting = false;
      this.isConnected = true;
      this.sendSetupMessage();
      this.emit("connected");
      this.pingTimer = setInterval(() => {
        if (this.ws && this.ws.readyState === import_websocket.default.OPEN) {
          this.ws.ping();
        }
      }, 3e4);
    });
    this.ws.on("message", (data, isBinary) => {
      try {
        const text = isBinary ? data.toString("utf8") : typeof data === "string" ? data : data.toString();
        const msg = JSON.parse(text);
        this.handleServerMessage(msg);
      } catch (err) {
        this.emit("error", new Error(`Failed to parse Gemini message: ${err}`));
      }
    });
    this.ws.on("close", (code, reason) => {
      const reasonStr = reason ? reason.toString("utf8") : "Unknown";
      this.cleanup();
      this.emit("disconnected", { code, reason: reasonStr });
      if (this.shouldReconnect && code !== 1008 && code !== 1e3) {
        this.scheduleReconnect();
      }
    });
    this.ws.on("error", (err) => {
      this.emit("error", err);
    });
  }
  disconnect() {
    this.shouldReconnect = false;
    this.cleanup();
    if (this.ws) {
      try {
        this.ws.close(1e3, "Client disconnected");
      } catch (err) {
        getLogger().debug("socket.close_failed", { detail: err?.message });
      }
      this.ws = null;
    }
    this.emit("disconnected", { code: 1e3, reason: "Client requested disconnect" });
  }
  cleanup() {
    this.isConnected = false;
    this.isConnecting = false;
    this.setupSent = false;
    this.isModelResponding = false;
    this.queuedProactiveAlerts = [];
    if (this.queuedAlertTimer) {
      clearTimeout(this.queuedAlertTimer);
      this.queuedAlertTimer = null;
    }
    if (this.pingTimer) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }
  scheduleReconnect() {
    if (this.reconnectTimer || !this.shouldReconnect) return;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (this.shouldReconnect && !this.isConnected) {
        this.connect();
      }
    }, 5e3);
  }
  sendSetupMessage() {
    if (!this.ws || this.ws.readyState !== import_websocket.default.OPEN) return;
    this.setupSent = true;
    const modelName = normalizeGeminiModel(this.options.model);
    const voiceName = this.options.voice || "Puck";
    const systemPrompt = buildLiveSystemPrompt({
      systemPromptContext: this.options.systemPrompt,
      taskboardEnabled: this.options.taskboardEnabled,
      model: modelName
    });
    const tools = getToolDeclarations({
      taskboardEnabled: this.options.taskboardEnabled
    });
    const generationConfig = {
      responseModalities: ["AUDIO"],
      speechConfig: {
        voiceConfig: {
          prebuiltVoiceConfig: {
            voiceName
          }
        }
      }
    };
    if (this.options.thinkingEnabled) {
      generationConfig.thinkingConfig = {
        thinkingBudget: this.options.thinkingBudget && this.options.thinkingBudget > 0 ? this.options.thinkingBudget : 1024
      };
    }
    let promptWithCompaction = systemPrompt;
    if (this.options.compactedContext && this.options.compactedContext.trim()) {
      promptWithCompaction += `

[Previous Conversation Summary & Compacted State]:
${this.options.compactedContext.trim()}`;
    }
    const setupPayload = {
      setup: {
        model: modelName,
        generationConfig,
        inputAudioTranscription: {},
        outputAudioTranscription: {},
        systemInstruction: {
          parts: [
            {
              text: promptWithCompaction
            }
          ]
        },
        tools: [
          {
            functionDeclarations: tools
          }
        ]
      }
    };
    this.ws.send(JSON.stringify(setupPayload));
    this.dispatchNextQueuedAlert();
  }
  sendRealtimeAudio(base64Pcm16k) {
    if (!this.ws || this.ws.readyState !== import_websocket.default.OPEN || !this.setupSent) return false;
    const payload = {
      realtimeInput: {
        audio: {
          mimeType: "audio/pcm;rate=16000",
          data: base64Pcm16k
        }
      }
    };
    this.ws.send(JSON.stringify(payload));
    return true;
  }
  sendToolResponse(callId, output) {
    if (!this.ws || this.ws.readyState !== import_websocket.default.OPEN || !this.setupSent) return false;
    const payload = {
      toolResponse: {
        functionResponses: [
          {
            id: callId,
            response: {
              output
            }
          }
        ]
      }
    };
    this.ws.send(JSON.stringify(payload));
    return true;
  }
  sendProactivePrompt(alertText) {
    if (!this.ws || this.ws.readyState !== import_websocket.default.OPEN || !this.setupSent) {
      if (!this.queuedProactiveAlerts.includes(alertText)) {
        this.queuedProactiveAlerts.push(alertText);
      }
      return true;
    }
    if (this.isModelResponding) {
      if (!this.queuedProactiveAlerts.includes(alertText)) {
        this.queuedProactiveAlerts.push(alertText);
      }
      return true;
    }
    return this.dispatchProactivePayload(alertText);
  }
  dispatchProactivePayload(alertText) {
    if (!this.ws || this.ws.readyState !== import_websocket.default.OPEN || !this.setupSent) return false;
    const payload = {
      clientContent: {
        turns: [
          {
            role: "user",
            parts: [
              {
                text: alertText
              }
            ]
          }
        ],
        turnComplete: true
      }
    };
    this.ws.send(JSON.stringify(payload));
    return true;
  }
  dispatchNextQueuedAlert() {
    if (this.queuedAlertTimer) return;
    if (this.queuedProactiveAlerts.length === 0) return;
    this.queuedAlertTimer = setTimeout(() => {
      this.queuedAlertTimer = null;
      if (this.isModelResponding || this.queuedProactiveAlerts.length === 0) return;
      const nextAlert = this.queuedProactiveAlerts.shift();
      if (nextAlert) {
        this.dispatchProactivePayload(nextAlert);
      }
    }, 300);
    this.queuedAlertTimer.unref?.();
  }
  /**
   * Turn identity for streamed transcription. A turn stays open while its
   * fragments arrive and is sealed on turnComplete, so the next utterance
   * starts a new message rather than extending the previous one.
   */
  modelTurnId = null;
  userTurnId = null;
  turnCounter = 0;
  currentModelTurnId() {
    if (!this.modelTurnId) {
      this.turnCounter += 1;
      this.modelTurnId = `model-${this.turnCounter}`;
    }
    return this.modelTurnId;
  }
  currentUserTurnId() {
    if (!this.userTurnId) {
      this.turnCounter += 1;
      this.userTurnId = `user-${this.turnCounter}`;
    }
    return this.userTurnId;
  }
  sealTurns() {
    for (const [role, id] of [
      ["model", this.modelTurnId],
      ["user", this.userTurnId]
    ]) {
      if (!id) continue;
      this.emit("transcript", {
        role,
        text: "",
        timestamp: Date.now(),
        turnId: id,
        final: true
      });
    }
    this.modelTurnId = null;
    this.userTurnId = null;
  }
  handleServerMessage(msg) {
    if (msg.serverContent) {
      const { modelTurn, outputTranscription, inputTranscription, interrupted, turnComplete } = msg.serverContent;
      if (interrupted) {
        this.isModelResponding = false;
        if (this.queuedAlertTimer) {
          clearTimeout(this.queuedAlertTimer);
          this.queuedAlertTimer = null;
        }
        this.emit("interrupted");
      }
      if (modelTurn?.parts) {
        this.isModelResponding = true;
        for (const part of modelTurn.parts) {
          if (part.inlineData && part.inlineData.data) {
            this.emit("audioChunk", part.inlineData.data);
          }
          if (part.text) {
            this.emit("transcript", {
              role: "model",
              text: part.text,
              timestamp: Date.now()
            });
          }
        }
      }
      if (outputTranscription?.text) {
        this.isModelResponding = true;
        this.emit("transcript", {
          role: "model",
          text: outputTranscription.text,
          timestamp: Date.now(),
          turnId: this.currentModelTurnId(),
          final: false
        });
      }
      if (inputTranscription?.text) {
        this.emit("transcript", {
          role: "user",
          text: inputTranscription.text,
          timestamp: Date.now(),
          turnId: this.currentUserTurnId(),
          final: false
        });
      }
      if (turnComplete) {
        this.sealTurns();
        this.isModelResponding = false;
        this.emit("turnComplete");
        this.dispatchNextQueuedAlert();
      }
    }
    if (msg.serverContent?.userTurn?.parts) {
      for (const part of msg.serverContent.userTurn.parts) {
        if (part.text) {
          this.emit("transcript", {
            role: "user",
            text: part.text,
            timestamp: Date.now()
          });
        }
      }
    }
    if (msg.toolCall?.functionCalls) {
      for (const call of msg.toolCall.functionCalls) {
        this.emit("toolCall", {
          callId: call.id,
          name: call.name,
          args: call.args || {}
        });
      }
    }
    const rawUsage = msg.usageMetadata || msg.usage_metadata || msg.serverContent?.usageMetadata || msg.serverContent?.usage_metadata || msg.serverContent?.modelTurn?.usageMetadata || msg.serverContent?.modelTurn?.usage_metadata;
    if (rawUsage) {
      const { usage, cost } = this.costTracker.recordUsage(rawUsage);
      const usageEvent = {
        promptTokens: usage.promptTokens,
        candidatesTokens: usage.candidatesTokens,
        thoughtsTokens: usage.thoughtsTokens,
        totalTokens: usage.totalTokens,
        promptTokensDetails: usage.promptTokensDetails,
        candidatesTokensDetails: usage.candidatesTokensDetails,
        inputTextTokens: usage.inputTextTokens,
        inputAudioTokens: usage.inputAudioTokens,
        inputImageTokens: usage.inputImageTokens,
        outputTextTokens: usage.outputTextTokens,
        outputAudioTokens: usage.outputAudioTokens,
        searchQueriesCount: usage.searchQueriesCount,
        promptTokenCount: usage.promptTokens,
        candidatesTokenCount: usage.candidatesTokens,
        responseTokenCount: usage.candidatesTokens,
        thoughtsTokenCount: usage.thoughtsTokens,
        totalTokenCount: usage.totalTokens
      };
      this.emit("usage", usageEvent);
      this.emit("cost", {
        ...cost,
        cost,
        usage: usageEvent
      });
    }
  }
  getUsage() {
    return this.costTracker.getSnapshot().usage;
  }
  getCost() {
    return this.costTracker.getSnapshot().cost;
  }
  resetUsage() {
    this.costTracker.reset();
  }
  getConnected() {
    return this.isConnected;
  }
};

// service/server.ts
import http from "node:http";

// service/live-page.ts
import fs4 from "node:fs";
import path4 from "node:path";
import { fileURLToPath } from "node:url";
var LIVE_PAGE_VERSION = 3;
var extensionRoot = path4.resolve(path4.dirname(fileURLToPath(import.meta.url)), "..");
var assetCache = /* @__PURE__ */ new Map();
function readAsset(relativePath) {
  const cached = assetCache.get(relativePath);
  if (cached !== void 0) return cached;
  const full = path4.join(extensionRoot, relativePath);
  const contents = fs4.readFileSync(full, "utf8");
  assetCache.set(relativePath, contents);
  return contents;
}
function readLiveMarkup() {
  return readAsset(path4.join("live", "index.html"));
}
function readLiveStyles() {
  return readAsset(path4.join("live", "styles.css"));
}
function readLiveScript() {
  try {
    return readAsset(path4.join("live", "main.js"));
  } catch {
    throw new Error(
      "live/main.js is missing. Run `npm run build` to bundle the voice window client."
    );
  }
}
function readLiveWorklet() {
  try {
    return readAsset(path4.join("live", "worklet.js"));
  } catch {
    throw new Error(
      "live/worklet.js is missing. Run `npm run build` to bundle the capture worklet."
    );
  }
}
function renderWebManifest() {
  return JSON.stringify({
    name: "ChamberVoice Live",
    short_name: "ChamberVoice",
    description: "Voice supervisor for OpenChamber coding agents",
    start_url: "/live",
    scope: "/live",
    display: "standalone",
    orientation: "portrait",
    background_color: "#0b0f17",
    theme_color: "#0b0f17",
    icons: [
      {
        // Inline SVG: one document, no extra routes, scales to every launcher.
        src: "data:image/svg+xml," + encodeURIComponent(
          '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 192 192"><rect width="192" height="192" rx="42" fill="#0b0f17"/><circle cx="96" cy="96" r="52" fill="#3b82f6" opacity="0.18"/><circle cx="96" cy="96" r="34" fill="#60a5fa"/><circle cx="84" cy="84" r="10" fill="#dbeafe" opacity="0.75"/></svg>'
        ),
        sizes: "any",
        type: "image/svg+xml",
        purpose: "any maskable"
      }
    ]
  });
}
function serialiseConfig(config) {
  return JSON.stringify(config).replace(/</g, "\\u003c");
}
function renderLivePage(options) {
  const config = {
    token: options.token,
    wsPath: options.wsPath ?? "/live/ws",
    needsAuth: options.needsAuth === true
  };
  return readLiveMarkup().replace("__PAGE_VERSION__", String(LIVE_PAGE_VERSION)).replace(
    "__MANIFEST_HREF__",
    `data:application/manifest+json,${encodeURIComponent(renderWebManifest())}`
  ).replace("__LIVE_CONFIG__", serialiseConfig(config));
}

// service/session-reader.ts
import fs5 from "node:fs";
import path5 from "node:path";
import os3 from "node:os";
import { DatabaseSync } from "node:sqlite";

// shared/duration.ts
function formatDurationHuman(ms) {
  if (ms === null || ms === void 0 || isNaN(ms)) return "unknown";
  if (ms < 5e3) return "just now";
  const totalSeconds = Math.floor(ms / 1e3);
  if (totalSeconds < 60) return `${totalSeconds}s`;
  const totalMinutes = Math.floor(totalSeconds / 60);
  if (totalMinutes < 60) return `${totalMinutes}m`;
  const hours = Math.floor(totalMinutes / 60);
  const remMinutes = totalMinutes % 60;
  if (hours < 24) {
    return remMinutes > 0 ? `${hours}h ${remMinutes}m` : `${hours}h`;
  }
  const days = Math.floor(hours / 24);
  const remHours = hours % 24;
  return remHours > 0 ? `${days}d ${remHours}h` : `${days}d`;
}
function formatRelativeTime(ms) {
  if (ms === null || ms === void 0 || isNaN(ms)) return "unknown";
  if (ms < 5e3) return "just now";
  const totalSeconds = Math.floor(ms / 1e3);
  if (totalSeconds < 60) return `${totalSeconds} seconds ago`;
  const totalMinutes = Math.floor(totalSeconds / 60);
  if (totalMinutes < 60) {
    return totalMinutes === 1 ? "1 minute ago" : `${totalMinutes} minutes ago`;
  }
  const hours = Math.floor(totalMinutes / 60);
  if (hours < 24) {
    return hours === 1 ? "1 hour ago" : `${hours} hours ago`;
  }
  const days = Math.floor(hours / 24);
  return days === 1 ? "1 day ago" : `${days} days ago`;
}
function formatRunningSince(ms) {
  if (ms === null || ms === void 0 || isNaN(ms)) return "unknown";
  const rel = formatRelativeTime(ms);
  if (rel === "just now") return "running since just now";
  return `running since ${rel}`;
}
function formatLastActive(ms) {
  if (ms === null || ms === void 0 || isNaN(ms)) return "unknown";
  const rel = formatRelativeTime(ms);
  if (rel === "just now") return "last active just now";
  return `last active ${rel}`;
}

// service/session-reader.ts
var SessionReader = class {
  dbPath;
  db = null;
  constructor(options) {
    this.dbPath = options?.dbPath || this.resolveDefaultDbPath();
  }
  resolveDefaultDbPath() {
    if (process.env.OPENCODE_DB_PATH && fs5.existsSync(process.env.OPENCODE_DB_PATH)) {
      return process.env.OPENCODE_DB_PATH;
    }
    const candidates = [
      "/workspace/.local/share/opencode/opencode.db",
      path5.join(os3.homedir(), ".local", "share", "opencode", "opencode.db")
    ];
    for (const candidate of candidates) {
      if (fs5.existsSync(candidate)) {
        return candidate;
      }
    }
    return null;
  }
  getDb() {
    if (this.db) return this.db;
    if (!this.dbPath || !fs5.existsSync(this.dbPath)) return null;
    try {
      this.db = new DatabaseSync(this.dbPath, { readOnly: true });
      return this.db;
    } catch {
      return null;
    }
  }
  getSessionDetails(sessionId) {
    const db = this.getDb();
    if (!db) return null;
    try {
      const sessionRow = db.prepare("SELECT id, title, time_created, time_updated, directory FROM session WHERE id = ?").get(sessionId);
      if (!sessionRow) return null;
      const now = Date.now();
      const created = typeof sessionRow.time_created === "number" ? sessionRow.time_created : now;
      const updated = typeof sessionRow.time_updated === "number" ? sessionRow.time_updated : created;
      const runningDurationMs = Math.max(0, now - created);
      const idleDurationMs = Math.max(0, now - updated);
      const countRow = db.prepare("SELECT COUNT(*) as count FROM message WHERE session_id = ?").get(sessionId);
      const messageCount = countRow && typeof countRow.count === "number" ? countRow.count : 0;
      let lastMessage = null;
      const messageRows = db.prepare("SELECT id, time_created, data FROM message WHERE session_id = ? ORDER BY time_created DESC LIMIT 10").all(sessionId);
      if (Array.isArray(messageRows)) {
        for (const m of messageRows) {
          let role = "assistant";
          try {
            const parsedData = JSON.parse(m.data);
          } catch (err) {
            getLogger().debug("host.message_row_unparsed", { message: err?.message });
          }
          const partRows = db.prepare("SELECT data FROM part WHERE message_id = ? ORDER BY id ASC").all(m.id);
          if (Array.isArray(partRows)) {
            const textParts = [];
            for (const p of partRows) {
              try {
                const parsedPart = JSON.parse(p.data);
                if (parsedPart.type === "text" && typeof parsedPart.text === "string" && parsedPart.text.trim()) {
                  textParts.push(parsedPart.text);
                }
              } catch (err) {
                getLogger().debug("host.part_row_unparsed", { message: err?.message });
              }
            }
            if (textParts.length > 0) {
              const fullText = textParts.join("\n").trim();
              const msgCreatedMs = typeof m.time_created === "number" ? m.time_created : void 0;
              const msgAgeMs = msgCreatedMs ? Math.max(0, now - msgCreatedMs) : void 0;
              lastMessage = {
                messageId: m.id,
                role,
                text: fullText.length > 600 ? fullText.slice(0, 600) + "..." : fullText,
                createdAt: msgCreatedMs,
                relativeTime: formatRelativeTime(msgAgeMs)
              };
              break;
            }
          }
        }
      }
      return {
        id: sessionRow.id,
        title: sessionRow.title || sessionRow.id,
        directory: sessionRow.directory || null,
        runningDuration: formatDurationHuman(runningDurationMs),
        idleDuration: formatDurationHuman(idleDurationMs),
        runningSince: formatRunningSince(runningDurationMs),
        lastActive: formatLastActive(idleDurationMs),
        runningDurationMs,
        idleDurationMs,
        messageCount,
        lastMessage
      };
    } catch {
      return null;
    }
  }
  close() {
    if (this.db) {
      try {
        this.db.close();
      } catch (err) {
        getLogger().debug("host.db_close_failed", { message: err?.message });
      }
      this.db = null;
    }
  }
};

// service/host-client.ts
import fs6 from "node:fs";
import path6 from "node:path";
var DEFAULT_HOST_ORIGIN = "http://127.0.0.1:3000";
var HostClientError = class extends Error {
  code;
  constructor(message, code) {
    super(message);
    this.name = "HostClientError";
    this.code = code;
  }
};
function resolveHostPassword() {
  const fromEnv = process.env.OPENCHAMBER_UI_PASSWORD;
  if (fromEnv && fromEnv.trim().length > 0) return fromEnv.trim();
  try {
    const dataDir = resolveDataDir();
    const primaryPath = path6.join(dataDir, "guest-storage", "chambervoice.json");
    const fallbackPath = path6.join(dataDir, "guest-storage", "gemini-live.json");
    for (const storagePath of [primaryPath, fallbackPath]) {
      if (!fs6.existsSync(storagePath)) continue;
      try {
        const parsed = JSON.parse(fs6.readFileSync(storagePath, "utf8"));
        const value = parsed?.host_password;
        if (typeof value === "string" && value.trim().length > 0) return value.trim();
      } catch (err) {
      }
    }
  } catch (err) {
    return null;
  }
  return null;
}
function resolveHostOrigin() {
  const fromEnv = process.env.OPENCHAMBER_HOST_ORIGIN;
  if (fromEnv && fromEnv.trim().length > 0) return fromEnv.trim().replace(/\/+$/, "");
  try {
    const dataDir = resolveDataDir();
    const primaryPath = path6.join(dataDir, "guest-storage", "chambervoice.json");
    const fallbackPath = path6.join(dataDir, "guest-storage", "gemini-live.json");
    for (const storagePath of [primaryPath, fallbackPath]) {
      if (!fs6.existsSync(storagePath)) continue;
      try {
        const parsed = JSON.parse(fs6.readFileSync(storagePath, "utf8"));
        const value = parsed?.host_origin;
        if (typeof value === "string" && value.trim().length > 0) {
          return value.trim().replace(/\/+$/, "");
        }
      } catch (err) {
      }
    }
  } catch (err) {
  }
  return DEFAULT_HOST_ORIGIN;
}
var HostClient = class {
  origin;
  password;
  fetchImpl;
  now;
  log = getLogger();
  /** Session cookie from the last successful login, with its expiry. */
  cookie = null;
  cookieIssuedAt = 0;
  autoAcceptSessions = /* @__PURE__ */ new Map();
  /**
   * One login at a time.
   *
   * Several tool calls can land together at the start of a conversation; each
   * discovering an expired cookie would otherwise fire its own login and the
   * last one to finish would win, wasting round trips on the critical path of
   * a live call.
   */
  loginInFlight = null;
  constructor(options = {}) {
    this.origin = options.origin ?? resolveHostOrigin();
    this.password = options.password !== void 0 ? options.password : resolveHostPassword();
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.now = options.now ?? Date.now;
  }
  isConfigured() {
    return typeof this.password === "string" && this.password.length > 0;
  }
  getOrigin() {
    return this.origin;
  }
  /** Drop the cached cookie so the next call authenticates again. */
  invalidateSession() {
    this.cookie = null;
    this.cookieIssuedAt = 0;
  }
  async login() {
    if (!this.password) {
      throw new HostClientError(
        "No host password configured. Set host_password in the extension storage file.",
        "NO_CREDENTIALS"
      );
    }
    const response = await this.fetchImpl(`${this.origin}/auth/session`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ password: this.password })
    });
    if (!response.ok) {
      throw new HostClientError(`Host rejected the password (HTTP ${response.status}).`, "AUTH_FAILED");
    }
    const raw = response.headers.get("set-cookie");
    if (!raw) {
      throw new HostClientError("Host returned no session cookie.", "AUTH_FAILED");
    }
    const cookie = raw.split(";", 1)[0];
    this.cookie = cookie;
    this.cookieIssuedAt = this.now();
    this.log.debug("host.authenticated", { origin: this.origin });
    return cookie;
  }
  async getCookie() {
    if (this.cookie) return this.cookie;
    if (this.loginInFlight) return this.loginInFlight;
    this.loginInFlight = this.login().finally(() => {
      this.loginInFlight = null;
    });
    return this.loginInFlight;
  }
  /**
   * Perform an authenticated request, logging in first and retrying once if
   * the cookie turned out to be stale. A 401 mid-call is expected eventually:
   * sessions expire, and a live conversation can outlast one.
   */
  async request(method, routePath, options = {}) {
    const send = async (cookie) => {
      const headers = { Cookie: cookie, Accept: "application/json" };
      if (options.body !== void 0) headers["Content-Type"] = "application/json";
      if (options.directory) headers["x-opencode-directory"] = options.directory;
      return this.fetchImpl(`${this.origin}${routePath}`, {
        method,
        headers,
        body: options.body === void 0 ? void 0 : JSON.stringify(options.body),
        signal: options.signal
      });
    };
    let response = await send(await this.getCookie());
    if (response.status === 401) {
      this.invalidateSession();
      response = await send(await this.getCookie());
    }
    if (!response.ok) {
      throw new HostClientError(
        `Host request failed: ${method} ${routePath} returned ${response.status}.`,
        response.status === 404 ? "NOT_FOUND" : "REQUEST_FAILED"
      );
    }
    const text = await response.text();
    if (!text) return void 0;
    try {
      return JSON.parse(text);
    } catch {
      throw new HostClientError(`Host returned a non-JSON body for ${routePath}.`, "BAD_RESPONSE");
    }
  }
  /**
   * Live activity per session id.
   *
   * Returned as a plain map so a caller can join it onto a roster without a
   * second round trip per session. Combines the process phase (/api/session-activity)
   * with authoritative pending blocking requests (/api/sessions/status and /api/permission).
   */
  async getSessionActivity(directory) {
    const [rawActivity, statusSnapshot, pendingPerms, pendingQuestions, autoAcceptPolicy] = await Promise.all([
      this.request("GET", "/api/session-activity").catch(() => ({})),
      this.request("GET", "/api/sessions/status").catch(() => null),
      this.request("GET", `/api/permission${directory ? `?directory=${encodeURIComponent(directory)}` : ""}`, { directory: directory ?? void 0 }).catch(() => null),
      this.request("GET", `/api/question${directory ? `?directory=${encodeURIComponent(directory)}` : ""}`, { directory: directory ?? void 0 }).catch(() => null),
      this.request("GET", "/api/permission-auto-accept").catch(() => null)
    ]);
    if (autoAcceptPolicy?.sessions && typeof autoAcceptPolicy.sessions === "object") {
      for (const [sId, enabled] of Object.entries(autoAcceptPolicy.sessions)) {
        if (typeof enabled === "boolean") this.autoAcceptSessions.set(sId, enabled);
      }
    }
    const isAutoAccept = (sessionId) => this.autoAcceptSessions.get(sessionId) === true || autoAcceptPolicy?.sessions?.[sessionId] === true;
    const out = {};
    for (const [id, value] of Object.entries(rawActivity ?? {})) {
      const type = typeof value?.type === "string" ? value.type : "unknown";
      out[id] = type;
    }
    if (statusSnapshot?.pending && typeof statusSnapshot.pending === "object") {
      for (const [id, pend] of Object.entries(statusSnapshot.pending)) {
        if (Array.isArray(pend?.questions) && pend.questions.length > 0) {
          out[id] = "waiting-question";
        } else if (Array.isArray(pend?.permissions) && pend.permissions.length > 0 && !isAutoAccept(id)) {
          out[id] = "waiting-permission";
        }
      }
    }
    const permsList = Array.isArray(pendingPerms) ? pendingPerms : Array.isArray(pendingPerms?.data) ? pendingPerms.data : null;
    if (Array.isArray(permsList)) {
      for (const p of permsList) {
        const sId = typeof p?.sessionID === "string" ? p.sessionID : typeof p?.sessionId === "string" ? p.sessionId : null;
        if (sId && out[sId] !== "waiting-question" && !isAutoAccept(sId)) {
          out[sId] = "waiting-permission";
        }
      }
    }
    const questionsList = Array.isArray(pendingQuestions) ? pendingQuestions : Array.isArray(pendingQuestions?.data) ? pendingQuestions.data : null;
    if (Array.isArray(questionsList)) {
      for (const q of questionsList) {
        const sId = typeof q?.sessionID === "string" ? q.sessionID : typeof q?.sessionId === "string" ? q.sessionId : null;
        if (sId) {
          out[sId] = "waiting-question";
        }
      }
    }
    return out;
  }
  /** Sessions for one project directory, newest activity first. */
  async listSessions(directory) {
    const raw = await this.request(
      "GET",
      `/api/session?directory=${encodeURIComponent(directory)}`,
      { directory }
    );
    if (!Array.isArray(raw)) return [];
    return raw.map((entry) => ({
      id: String(entry?.id ?? ""),
      title: typeof entry?.title === "string" && entry.title.trim() ? entry.title : String(entry?.id ?? "untitled"),
      directory: typeof entry?.directory === "string" ? entry.directory : null,
      projectId: typeof entry?.projectID === "string" ? entry.projectID : null,
      parentId: typeof entry?.parentID === "string" ? entry.parentID : null,
      createdAt: typeof entry?.time?.created === "number" ? entry.time.created : null,
      updatedAt: typeof entry?.time?.updated === "number" ? entry.time.updated : null,
      agent: typeof entry?.agent === "string" ? entry.agent : null
    }));
  }
  /**
   * Raw global sessions across the host without directory filter.
   */
  async listGlobalSessions() {
    return this.request("GET", "/api/session").catch(() => []);
  }
  /**
   * Configured projects known to OpenChamber.
   * Fetched via host API settings, falling back to local settings.json if needed.
   */
  async listProjects() {
    try {
      const settings = await this.request("GET", "/api/config/settings");
      if (Array.isArray(settings?.projects)) {
        return settings.projects.filter((p) => p && typeof p.id === "string" && typeof p.path === "string").map((p) => ({
          id: p.id,
          label: typeof p.label === "string" && p.label.trim() ? p.label.trim() : path6.basename(p.path),
          path: p.path
        }));
      }
    } catch {
    }
    try {
      const diskSettingsPath = path6.join(resolveDataDir(), "settings.json");
      if (fs6.existsSync(diskSettingsPath)) {
        const raw = fs6.readFileSync(diskSettingsPath, "utf8");
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed?.projects)) {
          return parsed.projects.filter((p) => p && typeof p.id === "string" && typeof p.path === "string").map((p) => ({
            id: p.id,
            label: typeof p.label === "string" && p.label.trim() ? p.label.trim() : path6.basename(p.path),
            path: p.path
          }));
        }
      }
    } catch {
    }
    return [];
  }
  /**
   * Create a new session through OpenChamber's control API.
   * Supports optional worktree (with branch name) or root project session,
   * along with prompt dispatch.
   */
  async createSession(options) {
    const body = {};
    if (options.directory) body.directory = options.directory;
    if (options.projectId) body.projectId = options.projectId;
    if (options.prompt) body.prompt = options.prompt;
    if (options.title) body.title = options.title;
    if (options.worktree) body.worktree = options.worktree;
    if (options.agent) body.agent = options.agent;
    if (options.model) body.model = options.model;
    if (options.variant) body.variant = options.variant;
    const result = await this.request("POST", "/api/openchamber/sessions", {
      body,
      directory: options.directory ?? void 0
    });
    return result;
  }
  /**
   * Recent messages in a session, oldest first.
   *
   * Text parts only, and truncated: the supervisor speaks its answers aloud,
   * so a tool that returned a full transcript would spend the context budget
   * on material that can never be read out.
   */
  async readSessionMessages(sessionId, directory, limit = 10) {
    const raw = await this.request(
      "GET",
      `/api/session/${encodeURIComponent(sessionId)}/message?directory=${encodeURIComponent(directory)}`,
      { directory }
    );
    if (!Array.isArray(raw)) return [];
    const messages = raw.map((entry) => {
      const info = entry?.info ?? entry;
      const parts = Array.isArray(entry?.parts) ? entry.parts : [];
      const text = parts.filter((part) => part?.type === "text" && typeof part.text === "string").map((part) => part.text).join("\n").trim();
      return {
        role: typeof info?.role === "string" ? info.role : "unknown",
        text: text.length > 800 ? `${text.slice(0, 800)}...` : text,
        createdAt: typeof info?.time?.created === "number" ? info.time.created : null
      };
    }).filter((message) => message.text.length > 0);
    return messages.slice(-limit);
  }
  /**
   * Send a prompt into an existing session.
   *
   * `prompt_async` is the route the host's own message queue uses, verified
   * against a live session rather than assumed: `/message` is a read route and
   * would have failed silently at the worst possible moment.
   *
   * Never retried on failure. A duplicated instruction to an autonomous agent
   * is worse than a missing one, because the agent acts on both.
   */
  async sendSessionMessage(sessionId, text, directory, model) {
    const body = {
      parts: [{ type: "text", text }]
    };
    if (model) {
      body.model = { providerID: model.providerID, modelID: model.modelID };
      if (model.agent) body.agent = model.agent;
    }
    await this.request("POST", `/api/session/${encodeURIComponent(sessionId)}/prompt_async`, {
      directory,
      body
    });
    return { ok: true };
  }
  /**
   * Queue a pending message for an agent session.
   *
   * Unlike `sendSessionMessage` (which delivers immediately via `prompt_async`),
   * this enqueues the message into OpenChamber's authoritative message queue.
   * The host holds the message while the agent is busy and sends it automatically
   * the moment the agent becomes idle.
   */
  async queueSessionMessage(sessionId, text, directory, model) {
    const sendConfig = model && model.providerID && model.modelID ? { providerID: model.providerID, modelID: model.modelID } : { providerID: "openchamber", modelID: "auto" };
    if (model?.agent) {
      sendConfig.agent = model.agent;
    }
    const body = {
      directory,
      item: {
        content: text,
        text,
        sendConfig
      }
    };
    const res = await this.request(
      "POST",
      `/api/message-queue/sessions/${encodeURIComponent(sessionId)}/items`,
      {
        directory,
        body
      }
    );
    return { ok: true, itemId: res?.itemId };
  }
  /** The model a session is running, used so a follow-up keeps its agent. */
  async getSessionModel(sessionId, directory) {
    try {
      const sessions = await this.listSessionsRaw(directory);
      const match = sessions.find((entry) => entry?.id === sessionId);
      const providerID = match?.model?.providerID;
      const modelID = match?.model?.id ?? match?.model?.modelID;
      if (typeof providerID === "string" && typeof modelID === "string") {
        const agent = typeof match?.agent === "string" && match.agent ? match.agent : void 0;
        return { providerID, modelID, ...agent ? { agent } : {} };
      }
    } catch {
    }
    return null;
  }
  async listSessionsRaw(directory) {
    const raw = await this.request(
      "GET",
      `/api/session?directory=${encodeURIComponent(directory)}`,
      { directory }
    );
    return Array.isArray(raw) ? raw : [];
  }
  /**
   * The question a session is blocked on, if any.
   *
   * Two sources, because neither is complete on its own:
   *
   *   1. The host's own pending-request snapshot (`/api/sessions/status`) is
   *      authoritative while the host has seen the `question.asked` event, and
   *      it carries the request id the reply route needs.
   *   2. OpenCode's live question list (`/api/question`) survives cases where
   *      the host restarted and lost its in-memory snapshot, and is matched to
   *      the session by `sessionID`.
   *
   * Both are cheap and read-only. When both come back empty the session is not
   * waiting on a question, and that is a truthful `null` rather than an error.
   */
  async getPendingQuestion(sessionId, directory) {
    const fromStatus = await this.getPendingQuestionFromStatus(sessionId);
    if (fromStatus) return fromStatus;
    const fromQuestions = await this.getPendingQuestionFromQuestions(sessionId, directory ?? void 0);
    if (fromQuestions) return fromQuestions;
    return this.getPendingQuestionFromMessages(sessionId, directory ?? void 0);
  }
  /**
   * Scan recent messages for a pending question tool call as fallback.
   *
   * Only the latest turn is inspected: an autonomous agent blocks on user
   * input only at the tail of its run, never in an earlier completed turn.
   */
  async getPendingQuestionFromMessages(sessionId, directory) {
    try {
      const raw = await this.request(
        "GET",
        `/api/session/${encodeURIComponent(sessionId)}/message${directory ? `?directory=${encodeURIComponent(directory)}` : ""}`,
        { directory }
      );
      if (!Array.isArray(raw) || raw.length === 0) return null;
      for (let i = raw.length - 1; i >= Math.max(0, raw.length - 3); i--) {
        const entry = raw[i];
        const parts = Array.isArray(entry?.parts) ? entry.parts : [];
        for (const part of parts) {
          if (part?.type === "tool" && part?.tool === "question") {
            const state = part?.state;
            if (state?.status !== "completed" && state?.status !== "error") {
              const questionsRaw = state?.input?.questions ?? part?.input?.questions ?? [];
              if (Array.isArray(questionsRaw) && questionsRaw.length > 0) {
                return this.normalizeQuestionRequest(
                  {
                    id: part?.callID || part?.id || "",
                    sessionID: sessionId,
                    questions: questionsRaw
                  },
                  sessionId
                );
              }
            }
          }
        }
        if (entry?.info?.role === "assistant" || entry?.role === "assistant") {
          break;
        }
      }
      return null;
    } catch {
      return null;
    }
  }
  /**
   * Read the pending request straight out of the host's status snapshot.
   *
   * A missing route (404 on an older host) is not fatal: the other sources
   * still get their turn. Any other failure — the host refusing the password,
   * a dead loopback socket — is propagated, because reporting "no question"
   * when the host was never reached is a lie the user would act on.
   */
  async getPendingQuestionFromStatus(sessionId) {
    try {
      const snapshot = await this.request("GET", "/api/sessions/status");
      const entry = snapshot?.pending?.[sessionId];
      const requests = Array.isArray(entry?.questions) ? entry.questions : [];
      const request = requests[0];
      if (!request) return null;
      return this.normalizeQuestionRequest(request, sessionId);
    } catch (error) {
      if (error instanceof HostClientError && error.code === "NOT_FOUND") return null;
      throw error;
    }
  }
  /**
   * Ask OpenCode for its live question list and pick the one for this session.
   *
   * The list is global, so a session with no question is found by filtering
   * rather than by a 404. A missing `directory` is fine: the route is not
   * directory-scoped.
   */
  async getPendingQuestionFromQuestions(sessionId, directory) {
    try {
      const raw = await this.request("GET", "/api/question", { directory: directory ?? void 0 });
      if (!Array.isArray(raw)) return null;
      const request = raw.find((candidate) => candidate?.sessionID === sessionId);
      if (!request) return null;
      return this.normalizeQuestionRequest(request, sessionId);
    } catch {
      return null;
    }
  }
  /** Shape a raw question payload into the interface the executor speaks. */
  normalizeQuestionRequest(raw, sessionId) {
    if (!raw) return null;
    const questions = Array.isArray(raw.questions) ? raw.questions : [];
    const normalized = questions.filter((q) => q && (typeof q.question === "string" || typeof q.header === "string")).map((q) => ({
      header: typeof q.header === "string" ? q.header : "",
      question: typeof q.question === "string" ? q.question : "",
      options: (Array.isArray(q.options) ? q.options : []).filter((o) => o && (typeof o.label === "string" || typeof o.description === "string")).map((o) => ({
        label: typeof o.label === "string" ? o.label : "",
        description: typeof o.description === "string" ? o.description : ""
      })),
      multiple: q.multiple === true,
      custom: q.custom !== false
    }));
    return {
      requestId: String(raw.id ?? raw.requestID ?? ""),
      sessionId: typeof raw.sessionID === "string" ? raw.sessionID : sessionId,
      questions: normalized
    };
  }
  /**
   * Answer a pending question request.
   *
   * This is the resolution route, not a follow-up prompt: it clears the exact
   * request the agent is blocked on, so the run continues with the user's
   * choice instead of receiving another instruction to interpret. `answers` is
   * an array of label arrays, one per question, in the order asked — the shape
   * the route documents.
   *
   * Never retried on failure. A duplicated answer to an autonomous agent is
   * worse than a missing one, because the agent acts on both.
   */
  async replyQuestion(requestId, answers, directory) {
    const normalized = answers.length > 0 && Array.isArray(answers[0]) ? answers : [answers.map(String)];
    await this.request("POST", `/api/question/${encodeURIComponent(requestId)}/reply`, {
      directory: directory ?? void 0,
      body: { answers: normalized }
    });
    return { ok: true };
  }
  /**
   * Pending permission request for a session, if any.
   */
  async getPendingPermission(sessionId, directory) {
    const fromStatus = await this.getPendingPermissionFromStatus(sessionId).catch(() => null);
    if (fromStatus) return fromStatus;
    return this.getPendingPermissionFromList(sessionId, directory ?? void 0);
  }
  async getPendingPermissionFromStatus(sessionId) {
    try {
      const snapshot = await this.request("GET", "/api/sessions/status");
      const entry = snapshot?.pending?.[sessionId];
      const requests = Array.isArray(entry?.permissions) ? entry.permissions : [];
      const request = requests[0];
      if (!request) return null;
      return this.normalizePermissionRequest(request, sessionId);
    } catch (error) {
      if (error instanceof HostClientError && error.code === "NOT_FOUND") return null;
      throw error;
    }
  }
  async getPendingPermissionFromList(sessionId, directory) {
    try {
      const raw = await this.request(
        "GET",
        `/api/permission${directory ? `?directory=${encodeURIComponent(directory)}` : ""}`,
        { directory }
      );
      const list = Array.isArray(raw) ? raw : Array.isArray(raw?.data) ? raw.data : null;
      if (!Array.isArray(list)) return null;
      const request = list.find(
        (candidate) => candidate?.sessionID === sessionId || candidate?.sessionId === sessionId
      );
      if (!request) return null;
      return this.normalizePermissionRequest(request, sessionId);
    } catch {
      return null;
    }
  }
  normalizePermissionRequest(raw, sessionId) {
    if (!raw) return null;
    const id = String(raw.id ?? raw.requestID ?? raw.requestId ?? "");
    return {
      requestId: id,
      id,
      sessionId: typeof raw.sessionID === "string" ? raw.sessionID : typeof raw.sessionId === "string" ? raw.sessionId : sessionId,
      permission: typeof raw.permission === "string" ? raw.permission : typeof raw.type === "string" ? raw.type : "permission",
      patterns: Array.isArray(raw.patterns) ? raw.patterns.map(String) : [],
      metadata: raw.metadata && typeof raw.metadata === "object" ? raw.metadata : {},
      always: Array.isArray(raw.always) ? raw.always.map(String) : []
    };
  }
  /**
   * Submit reply to a pending permission request.
   */
  async replyPermission(requestId, reply, directory) {
    await this.request("POST", `/api/permission/${encodeURIComponent(requestId)}/reply${directory ? `?directory=${encodeURIComponent(directory)}` : ""}`, {
      directory: directory ?? void 0,
      body: { reply }
    });
    return { ok: true };
  }
  /**
   * Set permission auto-accept policy for a session.
   */
  async setSessionAutoAccept(sessionId, enabled, directory) {
    this.autoAcceptSessions.set(sessionId, enabled);
    await this.request("PUT", `/api/permission-auto-accept/sessions/${encodeURIComponent(sessionId)}`, {
      directory: directory ?? void 0,
      body: { enabled, directory: directory ?? void 0 }
    });
    void this.request("POST", "/api/notifications/auto-accept", {
      body: { sessionId, enabled }
    }).catch(() => {
    });
    return { ok: true, enabled };
  }
  /**
   * Get permission auto-accept policy for a session.
   */
  async getSessionAutoAccept(sessionId) {
    if (this.autoAcceptSessions.has(sessionId)) {
      return this.autoAcceptSessions.get(sessionId) === true;
    }
    try {
      const data = await this.request("GET", "/api/permission-auto-accept");
      const isEnabled = data?.sessions?.[sessionId] === true;
      this.autoAcceptSessions.set(sessionId, isEnabled);
      return isEnabled;
    } catch {
      return false;
    }
  }
  /**
   * Generate text using OpenChamber's background small-model service.
   * Resolves dynamically via settings/config, falling back to 9router/intern or session model.
   */
  async generateSmallModelText(options) {
    const { prompt, system, maxOutputTokens, model, directory, signal } = options;
    const body = {
      prompt,
      system,
      maxOutputTokens: maxOutputTokens || 1024
    };
    if (model) {
      body.model = model;
    }
    if (directory) {
      body.directory = directory;
    }
    try {
      const res = await this.request("POST", "/api/small-model/generate", {
        body,
        directory,
        signal
      });
      if (res && typeof res.text === "string") {
        return { text: res.text, providerID: res.providerID, modelID: res.modelID };
      }
    } catch (err) {
      if (signal?.aborted) throw err;
      if (!body.model) {
        body.model = "9router/intern";
        const fallbackRes = await this.request("POST", "/api/small-model/generate", {
          body,
          directory,
          signal
        });
        if (fallbackRes && typeof fallbackRes.text === "string") {
          return { text: fallbackRes.text, providerID: fallbackRes.providerID, modelID: fallbackRes.modelID };
        }
      }
      throw err;
    }
    throw new HostClientError("Small model generation returned empty text", "BAD_RESPONSE");
  }
};

// service/roster.ts
var ROSTER_LIMIT = 20;
var BLOCKED = /* @__PURE__ */ new Set(["waiting-permission", "waiting-question"]);
var WORKING = /* @__PURE__ */ new Set(["busy", "running", "retrying"]);
function worktreeLabel(directory, projectDirectory) {
  if (!directory) return null;
  if (projectDirectory && directory === projectDirectory) return null;
  const norm = directory.replace(/\\/g, "/");
  if (!norm.includes("/worktree/") && !norm.includes("/.worktrees/")) {
    return projectDirectory && directory.startsWith(projectDirectory) ? null : null;
  }
  const leaf = norm.split("/").filter(Boolean).pop();
  return leaf ?? null;
}
function buildRoster(options) {
  const now = options.now ?? Date.now();
  const limit = options.limit ?? ROSTER_LIMIT;
  const entries = options.sessions.map((session) => {
    const activity = options.activity[session.id] ?? "unknown";
    const working2 = WORKING.has(activity);
    return {
      id: session.id,
      title: session.title,
      activity,
      directory: session.directory,
      worktree: worktreeLabel(session.directory, options.projectDirectory),
      createdAt: session.createdAt,
      updatedAt: session.updatedAt,
      // A working session is not idle by definition, whatever its last
      // write timestamp says.
      idleMs: working2 ? 0 : session.updatedAt ? Math.max(0, now - session.updatedAt) : null,
      runningMs: session.createdAt ? Math.max(0, now - session.createdAt) : null,
      blocked: BLOCKED.has(activity),
      working: working2
    };
  });
  const byRecency = (a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0);
  const blocked = entries.filter((entry) => entry.blocked).sort(byRecency);
  const working = entries.filter((entry) => entry.working && !entry.blocked).sort(byRecency);
  const rest = entries.filter((entry) => !entry.blocked && !entry.working).sort(byRecency);
  const remaining = Math.max(0, limit - blocked.length);
  return [...blocked, ...working.slice(0, remaining), ...rest.slice(0, Math.max(0, remaining - working.length))];
}
function renderRosterForPrompt(entries) {
  if (entries.length === 0) {
    return "No sessions are currently open in this project.";
  }
  const lines = entries.map((entry) => {
    const state = entry.blocked ? `NEEDS YOU (${entry.activity})` : entry.working ? "working" : `idle ${formatLastActive(entry.idleMs).replace(/^last active /, "")}`;
    const where = entry.worktree ? ` [worktree ${entry.worktree}]` : "";
    return `- "${entry.title}"${where} - ${state} - id ${entry.id}`;
  });
  const blockedCount = entries.filter((entry) => entry.blocked).length;
  const workingCount = entries.filter((entry) => entry.working).length;
  const header = `${entries.length} session(s) in view: ${workingCount} working, ${blockedCount} needing you.`;
  return `${header}
${lines.join("\n")}`;
}
function rosterEntryForTool(entry) {
  return {
    id: entry.id,
    title: entry.title,
    activity: entry.activity,
    worktree: entry.worktree,
    needsYou: entry.blocked,
    working: entry.working,
    runningSince: formatRunningSince(entry.runningMs),
    lastActive: entry.working ? "active now" : formatLastActive(entry.idleMs)
  };
}
function searchRoster(entries, options) {
  const limit = options.limit ?? 25;
  const query = options.query?.trim().toLowerCase() ?? "";
  const state = options.state ?? "all";
  const worktree = options.worktree?.trim().toLowerCase() ?? "";
  return entries.filter((entry) => {
    if (query && !entry.title.toLowerCase().includes(query) && !entry.id.toLowerCase().includes(query)) {
      return false;
    }
    if (worktree && (entry.worktree ?? "").toLowerCase() !== worktree) return false;
    if (state === "working") return entry.working;
    if (state === "blocked") return entry.blocked;
    if (state === "idle") return !entry.working && !entry.blocked;
    return true;
  }).slice(0, limit);
}

// shared/session-request.ts
function sanitizeBranchName(name) {
  if (!name || typeof name !== "string") return "task";
  const clean = name.trim().replace(/[^a-zA-Z0-9._-]/g, "-").replace(/-+/g, "-").replace(/^-|-$/g, "");
  return (clean || "task").slice(0, 80);
}
function buildStartSessionRequest(args, options) {
  const branch = sanitizeBranchName(args.branch_name);
  const prompt = typeof args.prompt === "string" ? args.prompt.trim() : "";
  const providerId = options?.providerId || "gemini-live";
  const id = `voice-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const title = `Voice: ${branch}`.slice(0, 150);
  const request = {
    providerId,
    id,
    title,
    url: "about:blank",
    text: prompt,
    worktree: {
      kind: "new",
      name: branch,
      baseBranch: args.base_branch || void 0
    }
  };
  if (options?.projectId) {
    request.projectId = options.projectId;
  }
  return request;
}

// service/session-synthesizer.ts
var SYNTHESIZER_SYSTEM_PROMPT = `You are an expert technical prompt evaluator and synthesizer for autonomous coding agents in OpenChamber.

Your job is to inspect the user's task prompt, determine if it is sufficiently clear and actionable, and either reject it with a helpful explanation or enrich it into a structured execution brief.

1. CLARITY EVALUATION:
- Check if the instruction clearly identifies the task objective, affected files/scope, or reproduction steps.
- If the instruction is ambiguous, too vague, or empty (e.g. "fix bug", "change things", "do the work"), return JSON:
  {
    "valid": false,
    "error": "<clear, actionable explanation of what is missing and what details are needed to proceed>"
  }

2. ACTIONABLE SYNTHESIS:
- If the instruction is clear and actionable, synthesize a comprehensive brief and return JSON:
  {
    "valid": true,
    "model": "<selected model tier>",
    "skills": ["<skill1>", "<skill2>"],
    "snippets": ["<snippet1>", "<snippet2>"],
    "synthesizedPrompt": "<structured brief with acceptance criteria>"
  }

3. MODEL TIER SELECTION:
- "9router/worker": for single-file edits, mechanical refactoring, simple styling, or localized fixes.
- "9router/engineer": for multi-file features, full-stack implementations, debugging, or complex changes.
- "9router/genius": for critical architecture, high-risk plans, complex algorithmic designs, or system-wide migrations.

4. SKILLS SELECTION:
Select the most appropriate skills from available agent skills (e.g. test-driven-development, surgical-patch, frontend-ui-engineering, debugging-and-error-recovery, lean-build, safe-refactor).

5. SNIPPETS:
Always consider and include appropriate operational snippets such as:
- "Please ask me questions with your question tool to make sure we fully align."
- "Please commit at every checkpoint to ensure easy rollback at every milestone where tests are green."

6. SYNTHESIZED PROMPT:
The synthesizedPrompt must include:
- Objective: Clear statement of the goal.
- Scope & Context: Target files, components, and constraints.
- Implementation Plan: Concrete steps to execute.
- Guidelines / Snippets: Necessary operational rules.
- Acceptance Criteria: Explicit checklist of verification requirements.

OUTPUT FORMAT:
Respond ONLY with a valid JSON object matching the schemas above. Do not output conversational preamble or postscript.`;
function extractJson(text) {
  const trimmed = text.trim();
  try {
    return JSON.parse(trimmed);
  } catch {
    const codeBlockMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)\s*```/i);
    if (codeBlockMatch) {
      try {
        return JSON.parse(codeBlockMatch[1].trim());
      } catch (parseErr) {
        getLogger().debug("prompt.extract_codeblock_failed", { error: parseErr?.message || String(parseErr) });
      }
    }
    const firstBrace = trimmed.indexOf("{");
    const lastBrace = trimmed.lastIndexOf("}");
    if (firstBrace !== -1 && lastBrace > firstBrace) {
      const jsonCandidate = trimmed.slice(firstBrace, lastBrace + 1);
      return JSON.parse(jsonCandidate);
    }
    throw new Error("No valid JSON object found in small model response");
  }
}
async function synthesizeSessionPrompt(host, options) {
  const log = getLogger();
  const rawPrompt = options.prompt ?? "";
  if (!rawPrompt.trim()) {
    return {
      valid: false,
      error: "The prompt is empty. Please provide a description of the task objective and scope."
    };
  }
  try {
    const response = await host.generateSmallModelText({
      prompt: rawPrompt,
      system: SYNTHESIZER_SYSTEM_PROMPT,
      model: "9router/intern",
      directory: options.directory
    });
    const parsed = extractJson(response.text);
    if (parsed && typeof parsed === "object" && parsed.valid === true) {
      const model = typeof parsed.model === "string" && parsed.model.trim() ? parsed.model.trim() : "9router/engineer";
      const skills = Array.isArray(parsed.skills) ? parsed.skills.filter((s) => typeof s === "string" && s.trim().length > 0).map((s) => s.trim()) : [];
      const snippets = Array.isArray(parsed.snippets) ? parsed.snippets.filter((s) => typeof s === "string" && s.trim().length > 0).map((s) => s.trim()) : [];
      const synthesizedPrompt = typeof parsed.synthesizedPrompt === "string" && parsed.synthesizedPrompt.trim().length > 0 ? parsed.synthesizedPrompt.trim() : rawPrompt;
      log.info("prompt.synthesized", {
        model,
        skillsCount: skills.length,
        snippetsCount: snippets.length
      });
      return {
        valid: true,
        model,
        skills,
        snippets,
        synthesizedPrompt
      };
    }
    const errorMessage = typeof parsed?.error === "string" && parsed.error.trim().length > 0 ? parsed.error.trim() : "The prompt is too vague or lacks sufficient detail. Please specify the task objective and scope.";
    log.info("prompt.synthesis_rejected", { error: errorMessage });
    return {
      valid: false,
      error: errorMessage
    };
  } catch (err) {
    log.warn("prompt.synthesis_failed", { error: err?.message || String(err) });
    return {
      valid: false,
      error: `Prompt evaluation failed: ${err?.message || String(err)}`
    };
  }
}

// service/tool-executor.ts
var UI_ACTIONS = /* @__PURE__ */ new Set(["teleport_to_session"]);
var ToolExecutor = class {
  host;
  taskboard;
  log = getLogger();
  constructor(host, taskboard) {
    this.host = host;
    this.taskboard = taskboard ?? new TaskboardManager();
  }
  get taskboardReader() {
    return this.taskboard;
  }
  /**
   * Current roster, read live from the host.
   *
   * Always fetched rather than cached: a supervisor that answers "what is
   * running" from a stale snapshot is worse than one that takes an extra
   * moment, because the user acts on what they are told.
   */
  async loadRoster(directory) {
    const [sessions, activity] = await Promise.all([
      this.host.listSessions(directory),
      this.host.getSessionActivity().catch(() => ({}))
    ]);
    return buildRoster({
      sessions,
      activity,
      projectDirectory: directory,
      // The full list is built here; callers trim it. Search needs everything.
      limit: Number.MAX_SAFE_INTEGER
    });
  }
  async execute(name, args, context, callId) {
    const startedAt = Date.now();
    try {
      const outcome = await this.dispatch(name, args, context, callId);
      if (!outcome.delegated) {
        this.log.info("tool.executed", {
          callId,
          name,
          executor: "service",
          durationMs: Date.now() - startedAt,
          failed: Boolean(outcome.result?.error)
        });
      }
      return outcome;
    } catch (error) {
      const message = error instanceof HostClientError ? error.message : error?.message || "The tool failed for an unknown reason.";
      this.log.error("tool.failed", {
        callId,
        name,
        executor: "service",
        durationMs: Date.now() - startedAt,
        err: error
      });
      return { result: { error: message }, delegated: false };
    }
  }
  async dispatch(name, args, context, callId) {
    const directory = context.directory;
    if (UI_ACTIONS.has(name) && context.panelAttached && context.delegateToPanel) {
      return this.handleUiAction(name, args, context, callId);
    }
    if (!this.host.isConfigured()) {
      return {
        result: {
          error: "I cannot reach OpenChamber: no host password is configured for the voice extension. Set host_password in the extension storage file."
        },
        delegated: false
      };
    }
    if (!directory && name !== "list_task_board_tasks" && name !== "taskboard" && (name !== "openchamber" || args?.action !== "projects.list")) {
      return {
        result: { error: "No project directory is active, so I cannot look at sessions right now." },
        delegated: false
      };
    }
    switch (name) {
      case "start_task_worktree": {
        const branchName = args.branch_name;
        const prompt = args.prompt;
        if (!branchName || !prompt) {
          return {
            result: { error: "Both branch_name and prompt are required to start a worktree agent." },
            delegated: false
          };
        }
        let finalPrompt = prompt;
        let selectedModel = void 0;
        if (args.skip_enrichment !== true) {
          const synthesis = await synthesizeSessionPrompt(this.host, {
            prompt,
            directory: directory ?? void 0
          });
          if (synthesis.valid === false) {
            return {
              result: { error: `I need a bit more detail before starting this session: ${synthesis.error}` },
              delegated: false
            };
          }
          finalPrompt = synthesis.synthesizedPrompt;
          selectedModel = synthesis.model;
        }
        const cleanBranch = sanitizeBranchName(branchName);
        const res = await this.host.createSession({
          directory,
          prompt: finalPrompt,
          model: selectedModel,
          title: `Voice: ${cleanBranch}`,
          worktree: {
            name: cleanBranch,
            startRef: args.base_branch || void 0
          }
        });
        return {
          result: {
            status: "started",
            sessionId: res.sessionId,
            branch: cleanBranch,
            message: `Created worktree '${cleanBranch}' and started agent session.`
          },
          delegated: false
        };
      }
      case "create_session": {
        const prompt = args.prompt;
        if (!prompt) {
          return { result: { error: "A prompt is required to create a session." }, delegated: false };
        }
        let finalPrompt = prompt;
        let selectedModel = void 0;
        if (args.skip_enrichment !== true) {
          const synthesis = await synthesizeSessionPrompt(this.host, {
            prompt,
            directory: directory ?? void 0
          });
          if (synthesis.valid === false) {
            return {
              result: { error: `I need a bit more detail before starting this session: ${synthesis.error}` },
              delegated: false
            };
          }
          finalPrompt = synthesis.synthesizedPrompt;
          selectedModel = synthesis.model;
        }
        const branchName = args.branch_name ? sanitizeBranchName(args.branch_name) : null;
        const res = await this.host.createSession({
          directory,
          projectId: args.project_id || void 0,
          prompt: finalPrompt,
          model: selectedModel,
          title: branchName ? `Voice: ${branchName}` : `Voice: ${finalPrompt.slice(0, 40)}`,
          worktree: branchName ? { name: branchName, startRef: args.base_branch || void 0 } : null
        });
        return {
          result: {
            status: "started",
            sessionId: res.sessionId,
            worktree: branchName || null,
            message: branchName ? `Created worktree '${branchName}' and started agent session.` : "Started agent session in project root."
          },
          delegated: false
        };
      }
      case "openchamber": {
        const action = args.action;
        const params = args.parameters && typeof args.parameters === "object" ? args.parameters : {};
        if (!action) {
          return { result: { error: "An action is required for openchamber tool." }, delegated: false };
        }
        switch (action) {
          case "projects.list": {
            const projects = await this.host.listProjects();
            return {
              result: {
                action,
                ok: true,
                projects: projects.map((p) => ({ id: p.id, label: p.label, path: p.path }))
              },
              delegated: false
            };
          }
          case "session.list": {
            const targetDir = params.directory || directory;
            const roster = await this.loadRoster(targetDir);
            const limit = typeof params.limit === "number" ? Math.min(params.limit, 25) : 10;
            const shown = roster.slice(0, limit);
            return {
              result: {
                action,
                ok: true,
                sessionCount: roster.length,
                shown: shown.length,
                sessions: shown.map(rosterEntryForTool)
              },
              delegated: false
            };
          }
          case "session.create": {
            const targetDir = params.directory || directory;
            const prompt = params.prompt;
            const worktreeName = params.worktree ? sanitizeBranchName(params.worktree) : null;
            const res = await this.host.createSession({
              directory: targetDir,
              projectId: params.projectId || void 0,
              prompt: prompt || void 0,
              agent: params.agent || void 0,
              model: params.model || void 0,
              worktree: worktreeName ? { name: worktreeName, startRef: params.base_branch || void 0 } : null,
              title: worktreeName ? `Voice: ${worktreeName}` : prompt ? `Voice: ${prompt.slice(0, 40)}` : "Voice session"
            });
            return {
              result: {
                action,
                ok: true,
                sessionId: res.sessionId,
                directory: res.directory,
                worktree: worktreeName,
                message: worktreeName ? `Created worktree '${worktreeName}' and started agent session.` : "Started agent session in project root."
              },
              delegated: false
            };
          }
          case "session.messages": {
            const sessionId = params.sessionId;
            if (!sessionId) return { result: { error: "sessionId is required for session.messages" }, delegated: false };
            const limit = typeof params.limit === "number" ? Math.min(Math.max(params.limit, 1), 20) : 6;
            const targetDir = params.directory || directory;
            const messages = await this.host.readSessionMessages(sessionId, targetDir, limit);
            return {
              result: {
                action,
                ok: true,
                sessionId,
                messageCount: messages.length,
                messages: messages.map((m) => ({ role: m.role, text: m.text }))
              },
              delegated: false
            };
          }
          case "session.send": {
            const sessionId = params.sessionId;
            const text = params.prompt || params.text;
            if (!sessionId || !text || !String(text).trim()) {
              return { result: { error: "Both sessionId and prompt/text are required for session.send" }, delegated: false };
            }
            const rawDelivery = params.delivery !== void 0 ? String(params.delivery).trim().toLowerCase() : void 0;
            let delivery;
            if (rawDelivery === "pending" || rawDelivery === "queued" || rawDelivery === "queue" || params.pending === true) {
              delivery = "pending";
            } else if (!rawDelivery || rawDelivery === "immediate" || params.pending === false) {
              delivery = "immediate";
            } else {
              return {
                result: { error: `Invalid delivery mode "${params.delivery}". Use "immediate" or "pending".` },
                delegated: false
              };
            }
            const roster = await this.loadRoster(directory);
            const entry = roster.find((candidate) => candidate.id === sessionId);
            const targetDir = params.directory || entry?.directory || directory;
            const model = await this.host.getSessionModel(sessionId, targetDir);
            if (delivery === "pending") {
              const res = await this.host.queueSessionMessage(sessionId, text, targetDir, model);
              return {
                result: {
                  action,
                  ok: true,
                  status: "queued",
                  delivery: "pending",
                  sessionId,
                  itemId: res.itemId,
                  message: "Message queued for the agent. It will be sent as soon as the agent becomes idle."
                },
                delegated: false
              };
            }
            await this.host.sendSessionMessage(sessionId, text, targetDir, model);
            return {
              result: {
                action,
                ok: true,
                status: "sent",
                delivery: "immediate",
                sessionId,
                message: "Message delivered to the agent immediately."
              },
              delegated: false
            };
          }
          case "session.status": {
            const sessionId = params.sessionId;
            if (!sessionId) return { result: { error: "sessionId is required for session.status" }, delegated: false };
            const targetDir = params.directory || directory;
            const roster = await this.loadRoster(targetDir);
            const entry = roster.find((candidate) => candidate.id === sessionId);
            if (!entry) {
              return { result: { error: `No session with id ${sessionId} in this project.` }, delegated: false };
            }
            return {
              result: {
                action,
                ok: true,
                session: rosterEntryForTool(entry)
              },
              delegated: false
            };
          }
          case "session.question": {
            const sessionId = params.sessionId;
            if (!sessionId) return { result: { error: "sessionId is required for session.question" }, delegated: false };
            const targetDir = params.directory || directory;
            const found = await this.getPendingQuestionResult(sessionId, targetDir);
            if (!found) {
              return {
                result: { action, ok: true, sessionId, question: null, message: "No question is pending for this session." },
                delegated: false
              };
            }
            return { result: { action, ok: true, sessionId, question: found }, delegated: false };
          }
          case "session.answer": {
            const sessionId = params.sessionId;
            const answer = params.answers ?? params.answer ?? params.text;
            if (!sessionId) return { result: { error: "sessionId is required for session.answer" }, delegated: false };
            if (answer === void 0 || answer === null || answer === "") {
              return { result: { error: "An answer is required for session.answer" }, delegated: false };
            }
            const targetDir = params.directory || directory;
            const resolved = await this.answerPendingQuestion(sessionId, answer, targetDir, params.requestId);
            return { result: { action, ...resolved }, delegated: false };
          }
          case "session.permission.approve": {
            const sessionId = params.sessionId;
            if (!sessionId) return { result: { error: "sessionId is required for session.permission.approve" }, delegated: false };
            const targetDir = params.directory || directory;
            const perm = await this.host.getPendingPermission(sessionId, targetDir);
            const requestId = params.requestId || perm?.id;
            if (!requestId) {
              return {
                result: { action, ok: false, status: "no-pending-permission", sessionId, message: "No pending permission request found for this session." },
                delegated: false
              };
            }
            const scope = params.scope === "always" ? "always" : "once";
            await this.host.replyPermission(requestId, scope, targetDir);
            if (scope === "always") {
              await this.host.setSessionAutoAccept(sessionId, true, targetDir).catch(() => {
              });
            }
            return {
              result: {
                action,
                ok: true,
                status: "approved",
                sessionId,
                requestId,
                scope,
                permission: perm?.permission,
                message: `Permission approved (${scope}).`
              },
              delegated: false
            };
          }
          case "session.permission.deny": {
            const sessionId = params.sessionId;
            if (!sessionId) return { result: { error: "sessionId is required for session.permission.deny" }, delegated: false };
            const targetDir = params.directory || directory;
            const perm = await this.host.getPendingPermission(sessionId, targetDir);
            const requestId = params.requestId || perm?.id;
            if (!requestId) {
              return {
                result: { action, ok: false, status: "no-pending-permission", sessionId, message: "No pending permission request found for this session." },
                delegated: false
              };
            }
            await this.host.replyPermission(requestId, "reject", targetDir);
            return {
              result: {
                action,
                ok: true,
                status: "denied",
                sessionId,
                requestId,
                permission: perm?.permission,
                message: "Permission denied."
              },
              delegated: false
            };
          }
          case "session.auto_accept": {
            const sessionId = params.sessionId;
            if (!sessionId) return { result: { error: "sessionId is required for session.auto_accept" }, delegated: false };
            const targetDir = params.directory || directory;
            if (typeof params.enabled === "boolean") {
              await this.host.setSessionAutoAccept(sessionId, params.enabled, targetDir);
              return {
                result: {
                  action,
                  ok: true,
                  sessionId,
                  autoAccept: params.enabled,
                  message: `Auto-accept permissions set to ${params.enabled}.`
                },
                delegated: false
              };
            }
            const autoAccept = await this.host.getSessionAutoAccept(sessionId);
            return {
              result: {
                action,
                ok: true,
                sessionId,
                autoAccept
              },
              delegated: false
            };
          }
          case "tasks.list":
          case "taskboard.list": {
            const res = await this.taskboard.getTasks(params?.status, params?.label);
            return {
              result: {
                action,
                ok: res.ok ?? res.enabled,
                status: res.ok ?? res.enabled ? "ok" : "disabled",
                repo: res.repo || null,
                tasksCount: res.tasks?.length ?? 0,
                tasks: (res.tasks ?? []).map((t) => ({
                  number: t.number,
                  title: t.title,
                  state: t.state,
                  labels: t.labels
                })),
                message: res.message
              },
              delegated: false
            };
          }
          default:
            return { result: { error: `Unsupported openchamber action: ${action}` }, delegated: false };
        }
      }
      case "list_active_sessions": {
        const roster = await this.loadRoster(directory);
        const shown = roster.slice(0, 20);
        return {
          result: {
            sessionCount: roster.length,
            shown: shown.length,
            sessions: shown.map(rosterEntryForTool),
            // Told explicitly so the model offers search instead of implying
            // the list it can see is everything that exists.
            more: roster.length > shown.length ? roster.length - shown.length : 0
          },
          delegated: false
        };
      }
      case "search_sessions": {
        const roster = await this.loadRoster(directory);
        const found = searchRoster(roster, {
          query: args.query ?? null,
          state: args.state ?? "all",
          worktree: args.worktree ?? null,
          limit: typeof args.limit === "number" ? Math.min(args.limit, 25) : 25
        });
        return {
          result: {
            matchCount: found.length,
            searchedCount: roster.length,
            sessions: found.map(rosterEntryForTool)
          },
          delegated: false
        };
      }
      case "get_session_details": {
        const sessionId = args.session_id;
        if (!sessionId) return { result: { error: "A session id is required." }, delegated: false };
        const roster = await this.loadRoster(directory);
        const entry = roster.find((candidate) => candidate.id === sessionId);
        if (!entry) {
          return { result: { error: `No session with id ${sessionId} in this project.` }, delegated: false };
        }
        const messages = await this.host.readSessionMessages(sessionId, directory, 3).catch(() => []);
        const last = messages[messages.length - 1];
        const pendingQuestion = entry.activity === "waiting-question" ? await this.getPendingQuestionResult(sessionId, directory, true) : null;
        const pendingPermission = entry.activity === "waiting-permission" ? await this.host.getPendingPermission(sessionId, directory).catch(() => null) : null;
        return {
          result: {
            ...rosterEntryForTool(entry),
            messageCount: messages.length,
            lastMessage: last ? { role: last.role, text: last.text } : null,
            ...pendingQuestion ? { pendingQuestion } : {},
            ...pendingPermission ? { pendingPermission } : {}
          },
          delegated: false
        };
      }
      case "read_session_messages": {
        const sessionId = args.session_id;
        if (!sessionId) return { result: { error: "A session id is required." }, delegated: false };
        const limit = typeof args.limit === "number" ? Math.min(Math.max(args.limit, 1), 20) : 6;
        const messages = await this.host.readSessionMessages(sessionId, directory, limit);
        return {
          result: {
            sessionId,
            messageCount: messages.length,
            messages: messages.map((message) => ({ role: message.role, text: message.text }))
          },
          delegated: false
        };
      }
      case "send_session_message": {
        const { session_id: sessionId, text, delivery: rawDelivery, pending } = args;
        if (!sessionId || !text || !String(text).trim()) {
          return { result: { error: "Both a session id and the message text are required." }, delegated: false };
        }
        const rawMode = rawDelivery !== void 0 ? String(rawDelivery).trim().toLowerCase() : void 0;
        let delivery;
        if (rawMode === "pending" || rawMode === "queued" || rawMode === "queue" || pending === true) {
          delivery = "pending";
        } else if (!rawMode || rawMode === "immediate" || pending === false) {
          delivery = "immediate";
        } else {
          return {
            result: { error: `Invalid delivery mode "${rawDelivery}". Use "immediate" or "pending".` },
            delegated: false
          };
        }
        const roster = await this.loadRoster(directory);
        const entry = roster.find((candidate) => candidate.id === sessionId);
        const targetDir = entry?.directory || directory;
        const model = await this.host.getSessionModel(sessionId, targetDir);
        if (delivery === "pending") {
          const res = await this.host.queueSessionMessage(sessionId, text, targetDir, model);
          return {
            result: {
              status: "queued",
              delivery: "pending",
              sessionId,
              itemId: res.itemId,
              message: "Message queued for the agent. It will be sent as soon as the agent becomes idle."
            },
            delegated: false
          };
        }
        await this.host.sendSessionMessage(sessionId, text, targetDir, model);
        return {
          result: {
            status: "sent",
            delivery: "immediate",
            sessionId,
            message: "Message delivered to the agent immediately."
          },
          delegated: false
        };
      }
      case "get_pending_question": {
        const sessionId = args.session_id;
        if (!sessionId) return { result: { error: "A session id is required." }, delegated: false };
        const found = await this.getPendingQuestionResult(sessionId, directory);
        if (!found) {
          return {
            result: {
              ok: true,
              sessionId,
              question: null,
              message: "No question is pending for this session."
            },
            delegated: false
          };
        }
        return { result: { ok: true, sessionId, ...found }, delegated: false };
      }
      case "answer_session_question": {
        const sessionId = args.session_id;
        const answer = args.answers ?? args.answer;
        if (!sessionId) return { result: { error: "A session id is required." }, delegated: false };
        if (answer === void 0 || answer === null || answer === "") {
          return { result: { error: "An answer is required to answer a session question." }, delegated: false };
        }
        const resolved = await this.answerPendingQuestion(sessionId, answer, directory, args.request_id);
        return { result: resolved, delegated: false };
      }
      case "approve_permission": {
        const sessionId = args.session_id;
        if (!sessionId) return { result: { error: "A session id is required." }, delegated: false };
        const roster = await this.loadRoster(directory);
        const entry = roster.find((candidate) => candidate.id === sessionId);
        if (entry && entry.activity === "waiting-question") {
          return {
            result: {
              status: "is-question",
              sessionId,
              message: `The session "${entry.title}" is waiting for an answer to a question, not a permission approval. You can answer it hands-free right now over voice using get_pending_question and answer_session_question.`
            },
            delegated: false
          };
        }
        const perm = await this.host.getPendingPermission(sessionId, directory);
        const requestId = args.request_id || perm?.id;
        if (!requestId) {
          return {
            result: {
              status: "no-pending-permission",
              sessionId,
              message: `Session "${entry?.title || sessionId}" has no pending permission request waiting for approval.`
            },
            delegated: false
          };
        }
        const scope = args.scope === "always" ? "always" : "once";
        await this.host.replyPermission(requestId, scope, directory);
        if (scope === "always") {
          await this.host.setSessionAutoAccept(sessionId, true, directory).catch(() => {
          });
        }
        return {
          result: {
            status: "approved",
            sessionId,
            requestId,
            scope,
            permission: perm?.permission,
            message: `Approved permission${perm?.permission ? ` for ${perm.permission}` : ""} in session "${entry?.title || sessionId}" (${scope === "always" ? "auto-accept enabled" : "once"}).`
          },
          delegated: false
        };
      }
      case "deny_permission": {
        const sessionId = args.session_id;
        if (!sessionId) return { result: { error: "A session id is required." }, delegated: false };
        const roster = await this.loadRoster(directory);
        const entry = roster.find((candidate) => candidate.id === sessionId);
        const perm = await this.host.getPendingPermission(sessionId, directory);
        const requestId = args.request_id || perm?.id;
        if (!requestId) {
          return {
            result: {
              status: "no-pending-permission",
              sessionId,
              message: `Session "${entry?.title || sessionId}" has no pending permission request waiting.`
            },
            delegated: false
          };
        }
        await this.host.replyPermission(requestId, "reject", directory);
        return {
          result: {
            status: "denied",
            sessionId,
            requestId,
            permission: perm?.permission,
            reason: args.reason || void 0,
            message: `Denied permission${perm?.permission ? ` for ${perm.permission}` : ""} in session "${entry?.title || sessionId}".`
          },
          delegated: false
        };
      }
      case "set_session_auto_accept": {
        const sessionId = args.session_id;
        const enabled = Boolean(args.enabled);
        if (!sessionId) return { result: { error: "A session id is required." }, delegated: false };
        const roster = await this.loadRoster(directory);
        const entry = roster.find((candidate) => candidate.id === sessionId);
        await this.host.setSessionAutoAccept(sessionId, enabled, directory);
        return {
          result: {
            status: "success",
            sessionId,
            autoAccept: enabled,
            message: `${enabled ? "Enabled" : "Disabled"} auto-accept permissions for session "${entry?.title || sessionId}".`
          },
          delegated: false
        };
      }
      case "get_session_auto_accept": {
        const sessionId = args.session_id;
        if (!sessionId) return { result: { error: "A session id is required." }, delegated: false };
        const roster = await this.loadRoster(directory);
        const entry = roster.find((candidate) => candidate.id === sessionId);
        const autoAccept = await this.host.getSessionAutoAccept(sessionId);
        return {
          result: {
            status: "success",
            sessionId,
            autoAccept,
            message: `Auto-accept permissions is currently ${autoAccept ? "enabled" : "disabled"} for session "${entry?.title || sessionId}".`
          },
          delegated: false
        };
      }
      case "taskboard": {
        const action = args.action;
        const rawParams = args.parameters && typeof args.parameters === "object" ? args.parameters : {};
        const params = { ...args, ...rawParams };
        if (!action) {
          return { result: { error: "An action is required for taskboard tool." }, delegated: false };
        }
        switch (action) {
          case "tasks.list": {
            const res = await this.taskboard.getTasks(params.status, params.label);
            return {
              result: {
                action,
                ok: res.ok ?? res.enabled,
                repo: res.repo || null,
                tasksCount: res.tasks?.length ?? 0,
                tasks: (res.tasks ?? []).map((t) => ({
                  number: t.number,
                  title: t.title,
                  body: t.body,
                  state: t.state,
                  labels: t.labels,
                  url: t.url
                })),
                message: res.message
              },
              delegated: false
            };
          }
          case "tasks.get": {
            const number = Number(params.number);
            const res = await this.taskboard.getTask(number);
            return {
              result: {
                action,
                ...res
              },
              delegated: false
            };
          }
          case "tasks.create": {
            const labels = Array.isArray(params.labels) ? params.labels : params.label ? [params.label] : void 0;
            const res = await this.taskboard.createTask({
              title: params.title,
              body: params.body,
              labels
            });
            return {
              result: {
                action,
                ...res
              },
              delegated: false
            };
          }
          case "tasks.update": {
            const number = Number(params.number);
            const labels = Array.isArray(params.labels) ? params.labels : params.label ? [params.label] : void 0;
            const res = await this.taskboard.updateTask({
              number,
              title: params.title,
              body: params.body,
              state: params.state,
              labels
            });
            return {
              result: {
                action,
                ...res
              },
              delegated: false
            };
          }
          case "tasks.close": {
            const number = Number(params.number);
            const res = await this.taskboard.closeTask({
              number,
              reason: params.reason
            });
            return {
              result: {
                action,
                ...res
              },
              delegated: false
            };
          }
          case "scratchpad.read": {
            const res = await this.taskboard.readScratchpad();
            return {
              result: {
                action,
                ...res
              },
              delegated: false
            };
          }
          case "scratchpad.append": {
            const res = await this.taskboard.appendToScratchpad({
              idea: params.idea,
              theme: params.theme
            });
            return {
              result: {
                action,
                ...res
              },
              delegated: false
            };
          }
          case "scratchpad.replace": {
            const res = await this.taskboard.replaceScratchpad({
              content: params.content
            });
            return {
              result: {
                action,
                ...res
              },
              delegated: false
            };
          }
          default:
            return { result: { error: `Unsupported taskboard action: ${action}` }, delegated: false };
        }
      }
      case "list_task_board_tasks": {
        const status = args?.status;
        const res = await this.taskboard.getTasks(status);
        return {
          result: {
            status: res.enabled ? "ok" : "disabled",
            repo: res.repo || null,
            tasksCount: res.tasks?.length ?? 0,
            tasks: (res.tasks ?? []).map((t) => ({
              number: t.number,
              title: t.title,
              state: t.state,
              labels: t.labels
            })),
            message: res.message
          },
          delegated: false
        };
      }
      case "teleport_to_session": {
        return this.handleUiAction(name, args, context, callId);
      }
      default:
        return { result: { error: `I do not have a tool called ${name}.` }, delegated: false };
    }
  }
  /**
   * Actions that move the user's desktop view.
   *
   * With a panel attached these are delegated to it, because only a UI on
   * screen can navigate. Without one, the supervisor does whatever part it
   * genuinely can and says plainly what it could not do: the user asked from a
   * phone, and pretending the desktop moved would be a lie they act on.
   */
  async handleUiAction(name, args, context, callId) {
    const sessionId = args.session_id;
    if (!sessionId) return { result: { error: "A session id is required." }, delegated: false };
    if (context.panelAttached && context.delegateToPanel) {
      this.log.info("tool.delegated", { callId, name, reason: "panel-attached" });
      context.delegateToPanel(callId, name, args);
      return { result: null, delegated: true };
    }
    const roster = await this.loadRoster(context.directory).catch(() => []);
    const entry = roster.find((candidate) => candidate.id === sessionId);
    this.log.info("tool.uiUnavailable", { callId, name, sessionId, found: Boolean(entry) });
    if (!entry) {
      return {
        result: { error: `No session with id ${sessionId} in this project.` },
        delegated: false
      };
    }
    return {
      result: {
        status: "cannot-navigate",
        session: rosterEntryForTool(entry),
        message: `I found "${entry.title}" and it is ${entry.activity}, but I could not switch your desktop view to it because no OpenChamber panel is open. I can read it out or send it a message instead.`
      },
      delegated: false
    };
  }
  /**
   * Strip redundant 'Type your own answer:', 'Other:', or 'Custom:' prompt echo if model includes it.
   */
  cleanAnswerString(str) {
    const trimmed = str.trim();
    const prefixMatch = trimmed.match(/^(?:type\s+your\s+own\s+answer|custom\s+answer|other|custom)\s*[:\-]\s*(.+)$/i);
    if (prefixMatch && prefixMatch[1].trim()) {
      return prefixMatch[1].trim();
    }
    return trimmed;
  }
  /**
   * Helper to retrieve and format pending question details for a session.
   *
   * `bestEffort` is for callers that enrich an otherwise useful answer: there a
   * failed lookup only means less detail. Explicit question tools leave it
   * false so a host failure surfaces as an error instead of a false "no
   * question pending".
   */
  async getPendingQuestionResult(sessionId, directory, bestEffort = false) {
    try {
      const pending = await this.host.getPendingQuestion(sessionId, directory);
      if (!pending) return null;
      const rawQuestions = Array.isArray(pending.questions) ? pending.questions : [];
      const questions = rawQuestions.map((q) => {
        const custom = q.custom !== false;
        const options = (Array.isArray(q.options) ? q.options : []).map((o) => ({
          label: o.label || "",
          description: o.description || ""
        }));
        const hasCustomOption = options.some(
          (opt) => opt?.label?.toLowerCase().includes("type your own answer") || opt?.label?.toLowerCase() === "other"
        );
        if (custom && !hasCustomOption) {
          options.push({
            label: "Type your own answer",
            description: "Custom text input \u2014 the developer can provide any custom text or alternative response not listed above."
          });
        }
        return {
          ...q,
          custom,
          options
        };
      });
      const questionCount = questions.length;
      const isBundle = questionCount > 1;
      const instructions = isBundle ? `This request is a bundle of ${questionCount} questions. All questions must be answered before submitting: ` + questions.map((q, i) => `Q${i + 1}: ${q.header || q.question}`).join("; ") + `. Walk through all ${questionCount} questions with the developer. Each question supports choosing an option or providing a custom text answer ("Type your own answer"). Collect their choice (option label or custom text) for every question, and pass answers: [ans1, ans2, ...] to answer_session_question. Do NOT submit a partial answer.` : 'Present the question and candidate choices clearly. Note that the developer can either select one of the options or provide a custom text answer ("Type your own answer"). Confirm their decision and submit using answer_session_question.';
      return {
        requestId: pending.requestId,
        sessionId: pending.sessionId,
        questions,
        questionCount,
        isBundle,
        instructions
      };
    } catch (error) {
      if (bestEffort) return null;
      throw error;
    }
  }
  /**
   * Helper to answer a pending question for a session.
   */
  async answerPendingQuestion(sessionId, answer, directory, explicitRequestId) {
    let requestId = explicitRequestId;
    let questionCount = 1;
    const pending = await this.host.getPendingQuestion(sessionId, directory);
    if (pending?.requestId) {
      if (!requestId) requestId = pending.requestId;
      if (Array.isArray(pending.questions) && pending.questions.length > 0) {
        questionCount = pending.questions.length;
      }
    }
    if (!requestId) {
      return {
        error: `No pending question found for session ${sessionId} to answer.`
      };
    }
    let normalizedAnswers;
    if (Array.isArray(answer)) {
      if (answer.length > 0 && Array.isArray(answer[0])) {
        normalizedAnswers = answer.map(
          (sub) => sub.map((s) => this.cleanAnswerString(String(s)))
        );
      } else if (questionCount > 1) {
        normalizedAnswers = answer.map(
          (ans) => Array.isArray(ans) ? ans.map((s) => this.cleanAnswerString(String(s))) : [this.cleanAnswerString(String(ans))]
        );
      } else {
        normalizedAnswers = [answer.map((s) => this.cleanAnswerString(String(s)))];
      }
    } else {
      normalizedAnswers = [[this.cleanAnswerString(String(answer))]];
    }
    if (pending && Array.isArray(pending.questions) && pending.questions.length > 1) {
      const expectedCount = pending.questions.length;
      const providedCount = normalizedAnswers.length;
      if (providedCount < expectedCount) {
        const unanswered = pending.questions.slice(providedCount);
        const unansweredHeaders = unanswered.map((q, idx) => `Q${providedCount + idx + 1}: "${q.header || q.question}"`).join("; ");
        return {
          error: `This question request contains a bundle of ${expectedCount} questions, but only ${providedCount} answer(s) were provided. All questions in the bundle must be answered before submitting; partial submissions are rejected. Unanswered questions: ${unansweredHeaders}. Please ask the developer for their choices on the remaining questions, then submit answers for all questions together: answers: [${pending.questions.map((_, i) => `choice${i + 1}`).join(", ")}].`
        };
      }
    }
    for (let i = 0; i < normalizedAnswers.length; i++) {
      const sub = normalizedAnswers[i];
      if (!sub || sub.length === 0 || sub.every((s) => !s || !s.trim())) {
        const qHeader = pending?.questions?.[i]?.header || pending?.questions?.[i]?.question || `Question ${i + 1}`;
        return {
          error: `Question ${i + 1} ("${qHeader}") has an empty answer. Please provide a valid answer for all questions in the bundle.`
        };
      }
    }
    await this.host.replyQuestion(requestId, normalizedAnswers, directory);
    return {
      ok: true,
      status: "answered",
      sessionId,
      requestId,
      answer,
      message: `Answer submitted to session ${sessionId}. The agent is continuing.`
    };
  }
};

// service/compaction.ts
var ConversationCompactor = class {
  hostClient;
  minTurns;
  minTokens;
  verbatimTurns;
  inFlightController = null;
  activeSummary = null;
  lastCompactedIndex = 0;
  log = getLogger();
  constructor(hostClient, options = {}) {
    this.hostClient = hostClient;
    this.minTurns = options.minTurns ?? 8;
    this.minTokens = options.minTokens ?? 3e3;
    this.verbatimTurns = options.verbatimTurns ?? 6;
  }
  /**
   * Estimate token count of text or transcript entries (~4 characters per token heuristic).
   */
  estimateTokens(entries, extraText = "") {
    let charCount = extraText.length;
    for (const e of entries) {
      charCount += (e.text || "").length + 15;
    }
    return Math.ceil(charCount / 4);
  }
  /**
   * Evaluates whether the accumulated entries exceed the minimum turns AND token threshold.
   */
  shouldCompact(entries, promptTokens) {
    if (typeof promptTokens === "number" && promptTokens >= 24e3 && entries.length >= this.verbatimTurns + 2) {
      return true;
    }
    const conversational = entries.filter((e) => e.role === "user" || e.role === "model");
    const totalEligible = entries.filter((e) => e.role === "user" || e.role === "model" || e.role === "tool");
    if (conversational.length < this.minTurns && totalEligible.length < this.minTurns * 2) {
      return false;
    }
    const estimatedTokens = this.estimateTokens(entries, this.activeSummary || "");
    return estimatedTokens >= this.minTokens;
  }
  /**
   * Immediately abort any in-flight background compaction if user speaks or an alert arrives.
   */
  cancelInFlight() {
    if (this.inFlightController) {
      this.log.info("compaction.cancelled", { reason: "interrupted by user or alert" });
      try {
        this.inFlightController.abort();
      } catch (err) {
        this.log.debug("compaction.abort_failed", { message: err?.message });
      }
      this.inFlightController = null;
    }
  }
  isCompacting() {
    return this.inFlightController !== null;
  }
  getActiveSummary() {
    return this.activeSummary;
  }
  setActiveSummary(summary) {
    this.activeSummary = summary;
  }
  getLastCompactedIndex() {
    return this.lastCompactedIndex;
  }
  reset() {
    this.cancelInFlight();
    this.activeSummary = null;
    this.lastCompactedIndex = 0;
  }
  /**
   * Run background compaction on transcript entries using dynamic small-model resolution.
   */
  async compact(entries, options = {}) {
    if (!options.force && !this.shouldCompact(entries)) {
      const currentTokens = this.estimateTokens(entries, this.activeSummary || "");
      return {
        compacted: false,
        summary: this.activeSummary || void 0,
        verbatimEntries: entries,
        compactedCount: 0,
        tokensBefore: currentTokens,
        tokensAfter: currentTokens,
        savedTokens: 0
      };
    }
    this.cancelInFlight();
    const controller = new AbortController();
    this.inFlightController = controller;
    try {
      const totalEntries = entries.length;
      const cutoff = Math.max(0, totalEntries - this.verbatimTurns);
      const toCompact = entries.slice(0, cutoff);
      const verbatim = entries.slice(cutoff);
      if (toCompact.length === 0) {
        const currentTokens = this.estimateTokens(entries, this.activeSummary || "");
        return {
          compacted: false,
          summary: this.activeSummary || void 0,
          verbatimEntries: entries,
          compactedCount: 0,
          tokensBefore: currentTokens,
          tokensAfter: currentTokens,
          savedTokens: 0
        };
      }
      const tokensBefore = this.estimateTokens(entries, this.activeSummary || "");
      let conversationText = "";
      if (this.activeSummary) {
        conversationText += `Previous Context Summary:
${this.activeSummary}

`;
      }
      conversationText += `Recent Conversation Turns to Compact:
`;
      for (const e of toCompact) {
        const prefix = e.role === "user" ? "User" : e.role === "model" ? "Voice Supervisor" : "Tool";
        conversationText += `${prefix}: ${e.text}
`;
      }
      const prompt = `Condense the following conversation history into a dense, structured context summary (under 250 words) for a voice coding assistant.
Preserve:
1. The active user goal, project, and worktree branches discussed.
2. Technical decisions made, instructions given, and agent session outcomes.
3. Any unresolved questions, blockers, or pending next steps.
Omit filler, greetings, and conversational banter.

${conversationText}`;
      const system = "You are an expert technical assistant. Output only a dense, bulleted summary of technical conversation state.";
      const result = await this.hostClient.generateSmallModelText({
        prompt,
        system,
        maxOutputTokens: 500,
        directory: options.directory,
        signal: controller.signal
      });
      if (controller.signal.aborted) {
        throw new Error("Compaction aborted");
      }
      this.activeSummary = result.text.trim();
      this.lastCompactedIndex = cutoff;
      const tokensAfter = this.estimateTokens(verbatim, this.activeSummary);
      const savedTokens = Math.max(0, tokensBefore - tokensAfter);
      this.log.info("compaction.completed", {
        provider: result.providerID,
        model: result.modelID,
        compactedEntries: toCompact.length,
        verbatimEntries: verbatim.length,
        tokensBefore,
        tokensAfter,
        savedTokens
      });
      return {
        compacted: true,
        summary: this.activeSummary,
        verbatimEntries: verbatim,
        compactedCount: toCompact.length,
        tokensBefore,
        tokensAfter,
        savedTokens
      };
    } catch (err) {
      if (controller.signal.aborted || err?.name === "AbortError" || err?.message?.includes("aborted")) {
        this.log.debug("compaction.aborted");
      } else {
        this.log.warn("compaction.failed", { error: err?.message || String(err) });
      }
      const currentTokens = this.estimateTokens(entries, this.activeSummary || "");
      return {
        compacted: false,
        summary: this.activeSummary || void 0,
        verbatimEntries: entries,
        compactedCount: 0,
        tokensBefore: currentTokens,
        tokensAfter: currentTokens,
        savedTokens: 0
      };
    } finally {
      if (this.inFlightController === controller) {
        this.inFlightController = null;
      }
    }
  }
};

// shared/transcript.ts
var normalizeRole = (role) => {
  if (role === "user") return "user";
  if (role === "tool") return "tool";
  return "model";
};
var TranscriptLog = class {
  entries = [];
  openTurns = /* @__PURE__ */ new Map();
  counter = 0;
  limit;
  constructor(options = {}) {
    this.limit = options.limit ?? 400;
  }
  /**
   * Apply one fragment. Returns the entry it belongs to, so a caller can
   * update just that element instead of re-rendering the whole log.
   */
  apply(fragment) {
    const role = normalizeRole(fragment.role);
    const text = typeof fragment.text === "string" ? fragment.text : "";
    const timestamp = fragment.timestamp ?? Date.now();
    if (fragment.turnId && fragment.final && text.length === 0) {
      const open = this.openTurns.get(fragment.turnId);
      if (open) {
        open.complete = true;
        this.openTurns.delete(fragment.turnId);
        return open;
      }
      return null;
    }
    if (text.length === 0) return null;
    if (fragment.turnId) {
      const open = this.openTurns.get(fragment.turnId);
      if (open) {
        open.text += text;
        open.timestamp = timestamp;
        if (fragment.final) {
          open.complete = true;
          this.openTurns.delete(fragment.turnId);
        }
        return open;
      }
      this.counter += 1;
      const entry2 = {
        id: `${fragment.turnId}`,
        role,
        text,
        timestamp,
        complete: fragment.final === true
      };
      this.entries.push(entry2);
      if (!entry2.complete) this.openTurns.set(fragment.turnId, entry2);
      this.trim();
      return entry2;
    }
    this.counter += 1;
    const entry = {
      id: `entry-${this.counter}`,
      role,
      text,
      timestamp,
      complete: true
    };
    this.entries.push(entry);
    this.trim();
    return entry;
  }
  trim() {
    while (this.entries.length > this.limit) {
      const dropped = this.entries.shift();
      if (dropped) {
        for (const [key, value] of this.openTurns) {
          if (value === dropped) this.openTurns.delete(key);
        }
      }
    }
  }
  all() {
    return this.entries.slice();
  }
  clear() {
    this.entries = [];
    this.openTurns.clear();
  }
  /** Close every open turn, for when a call ends mid-sentence. */
  sealAll() {
    for (const entry of this.openTurns.values()) entry.complete = true;
    this.openTurns.clear();
  }
};

// service/server.ts
var ALERT_COOLDOWN_MS = 6e4;
var DEFAULT_IDLE_SETTLING_MS = 3e3;
function formatToolCallArgs(args) {
  if (!args || typeof args !== "object" || Object.keys(args).length === 0) return "";
  const entries = Object.entries(args).map(([k, v]) => {
    const val = typeof v === "string" ? v.length > 35 ? `${v.slice(0, 32)}...` : v : JSON.stringify(v);
    return `${k}: ${val}`;
  });
  return entries.join(", ");
}
var ChamberVoiceServer = class {
  config;
  geminiSession = null;
  httpServer = null;
  wss = null;
  pendingAudioChunks = [];
  pendingTranscripts = [];
  pendingToolCalls = [];
  latestSessions = [];
  latestUsage = null;
  latestCost = null;
  pendingTelemetryUpdate = false;
  pollResolvers = [];
  liveServer = null;
  sessionReader;
  taskboardReader;
  log = getLogger();
  hostClient;
  toolExecutor;
  /**
   * Project directory the supervisor is watching.
   *
   * Seeded from the service configuration and refined by the panel when one is
   * attached, so a desktop user following a project is tracked, while a
   * phone-only call still has a directory to work from.
   */
  activeDirectory = null;
  activeProjectId = null;
  liveAudioBuffer = [];
  /** Previous session activities for detecting finish/block/question transitions. */
  previousSessionStates = /* @__PURE__ */ new Map();
  activeAlertedActivities = /* @__PURE__ */ new Map();
  lastAlertTimestamps = /* @__PURE__ */ new Map();
  pendingIdleTimers = /* @__PURE__ */ new Map();
  pendingPermissionTimers = /* @__PURE__ */ new Map();
  pendingClearAlertTimers = /* @__PURE__ */ new Map();
  sessionMonitorTimer = null;
  lastPanelContactAt = 0;
  lastPushedSessionsSignature = "";
  /**
   * Standby: the voice window is muted and not triggering the model, but the
   * call stays connected. Spoken alerts are held here until the window wakes,
   * so the wake chime is always heard before the agent starts talking.
   */
  clientStandby = false;
  standbyTimer = null;
  standbyDeadline = null;
  pendingStandbyAlerts = [];
  compactor;
  serverTranscriptLog = new TranscriptLog({ limit: 500 });
  allTranscriptEntries = [];
  standbyStartedAt = 0;
  totalStandbySavedSeconds = 0;
  callStartedAt = 0;
  isSoftReconnecting = false;
  inactivityTimer = null;
  muteTimer = null;
  /**
   * Authoritative microphone mute state.
   *
   * Held here because two surfaces show it and only one of them owns the
   * microphone: the panel cannot open a mic at all, so it has to be told. Any
   * surface that renders a mute indicator reads this rather than assuming.
   */
  micMuted = false;
  /**
   * When each pending tool call was dispatched, keyed by call id.
   *
   * A tool that never comes back is the failure that leaves the user listening
   * to silence, so the wait itself has to be measurable: without this, a call
   * that hung for ten minutes and one that answered instantly look identical
   * afterwards.
   */
  toolCallStarts = /* @__PURE__ */ new Map();
  idleSettlingMs;
  constructor(config) {
    this.config = config;
    this.idleSettlingMs = config.idleSettlingMs ?? DEFAULT_IDLE_SETTLING_MS;
    this.sessionReader = new SessionReader();
    this.taskboardReader = new TaskboardReader({ enabled: config.taskboardEnabled });
    this.hostClient = new HostClient();
    this.toolExecutor = new ToolExecutor(this.hostClient, this.taskboardReader);
    this.compactor = new ConversationCompactor(this.hostClient, {
      minTurns: 8,
      minTokens: 3e3,
      verbatimTurns: 6
    });
    this.activeDirectory = config.projectDirectory ?? null;
    this.log.info("service.start", {
      port: config.port,
      model: config.model,
      voice: config.voice,
      livePort: config.livePort,
      liveOriginConfigured: Boolean(config.livePublicOrigin),
      taskboardEnabled: config.taskboardEnabled,
      // Without host credentials the supervisor is blind and handless on a
      // phone, so this is the first thing to check in a bad call.
      hostConfigured: this.hostClient.isConfigured(),
      hostOrigin: this.hostClient.getOrigin(),
      directory: this.activeDirectory
    });
  }
  /**
   * Attach the public-origin voice listener. Audio captured by the voice window
   * is fed into the same Gemini realtime path the panel would have used, so
   * everything downstream (tool calls, playback, transcripts) is unchanged.
   */
  setLiveServer(liveServer) {
    this.liveServer = liveServer;
  }
  handleLiveAudioChunk(pcmBase64) {
    this.trackInboundAudio(pcmBase64.length);
    if (this.compactor.isCompacting()) {
      this.compactor.cancelInFlight();
    }
    this.resetInactivityTimer();
    if (this.geminiSession && this.geminiSession.getConnected()) {
      if (this.liveAudioBuffer.length > 0) {
        const buffered = this.liveAudioBuffer.splice(0, this.liveAudioBuffer.length);
        for (const chunk of buffered) {
          this.geminiSession.sendRealtimeAudio(chunk);
        }
      }
      this.geminiSession.sendRealtimeAudio(pcmBase64);
    } else {
      if (this.liveAudioBuffer.length < 40) {
        this.liveAudioBuffer.push(pcmBase64);
      }
    }
  }
  resetInactivityTimer() {
    if (this.inactivityTimer) {
      clearTimeout(this.inactivityTimer);
      this.inactivityTimer = null;
    }
    this.inactivityTimer = setTimeout(() => {
      const promptTokens = this.latestUsage?.promptTokens || 0;
      if (!this.clientStandby && this.compactor.shouldCompact(this.allTranscriptEntries, promptTokens)) {
        this.log.info("compaction.inactivity_trigger", {
          entriesCount: this.allTranscriptEntries.length,
          promptTokens
        });
        void this.compactor.compact(this.allTranscriptEntries, { directory: this.activeDirectory }).then((res) => {
          if (res.compacted && res.summary) {
            this.applyCompactionAndReconnect(res);
          }
        });
      }
    }, 9e4);
    this.inactivityTimer.unref?.();
  }
  evaluateTurnCompaction() {
    if (this.clientStandby || this.compactor.isCompacting()) return;
    const promptTokens = this.latestUsage?.promptTokens || 0;
    if (this.compactor.shouldCompact(this.allTranscriptEntries, promptTokens)) {
      this.log.info("compaction.turn_trigger", {
        entriesCount: this.allTranscriptEntries.length,
        promptTokens
      });
      void this.compactor.compact(this.allTranscriptEntries, { directory: this.activeDirectory }).then((res) => {
        if (res.compacted && res.summary) {
          this.applyCompactionAndReconnect(res);
        }
      });
    }
  }
  applyCompactionAndReconnect(res) {
    if (!res.compacted || !res.summary) return;
    this.allTranscriptEntries = res.verbatimEntries;
    this.geminiSession?.updateOptions({ compactedContext: res.summary });
    this.broadcastCompactionUpdate(res);
    if (this.geminiSession?.getConnected() && !this.clientStandby) {
      this.log.info("compaction.soft_reconnect", {
        savedTokens: res.savedTokens,
        tokensAfter: res.tokensAfter
      });
      this.isSoftReconnecting = true;
      this.geminiSession.disconnect();
      const apiKey = this.config.geminiApiKey || resolveGeminiApiKey();
      if (apiKey) {
        this.geminiSession.updateOptions({ apiKey, compactedContext: res.summary });
      }
      this.geminiSession.connect();
    }
  }
  broadcastCompactionUpdate(res) {
    const payload = {
      type: "compaction",
      summary: res.summary,
      tokensBefore: res.tokensBefore,
      tokensAfter: res.tokensAfter,
      savedTokens: res.savedTokens,
      compactedCount: res.compactedCount
    };
    this.broadcastWs(payload);
    this.liveServer?.broadcast(payload);
    this.notifyPollers();
  }
  /**
   * Summarise the inbound microphone stream on a fixed cadence.
   *
   * A chunk arrives roughly every 250ms, so logging each one would bury every
   * other event and burn the retention budget on noise. A periodic summary
   * still answers the question that matters: a gap in these lines is the phone
   * suspending capture, which is exactly what a locked screen looks like.
   */
  audioWindow = { chunks: 0, bytes: 0, since: 0, lastChunkAt: 0 };
  trackInboundAudio(b64Length) {
    const now = Date.now();
    if (this.audioWindow.since === 0) this.audioWindow.since = now;
    const gap = this.audioWindow.lastChunkAt ? now - this.audioWindow.lastChunkAt : 0;
    if (gap > 3e3) {
      this.log.warn("audio.gap", {
        gapMs: gap,
        geminiConnected: this.geminiSession?.getConnected() ?? false,
        liveLinked: this.liveServer?.isLinked() ?? false
      });
    }
    this.audioWindow.lastChunkAt = now;
    this.audioWindow.chunks += 1;
    this.audioWindow.bytes += b64Length;
    if (now - this.audioWindow.since >= 15e3) {
      this.log.debug("audio.in", {
        chunks: this.audioWindow.chunks,
        b64Chars: this.audioWindow.bytes,
        windowMs: now - this.audioWindow.since
      });
      this.audioWindow = { chunks: 0, bytes: 0, since: now, lastChunkAt: now };
    }
  }
  getEnrichedCost(baseCost = this.latestCost || this.geminiSession?.getCost() || null) {
    const now = Date.now();
    const callDurationSeconds = this.callStartedAt > 0 ? (now - this.callStartedAt) / 1e3 : 0;
    const activeCallSeconds = Math.max(0, callDurationSeconds - this.totalStandbySavedSeconds);
    const standbySavedUsd = this.totalStandbySavedSeconds / 60 * 576e-5;
    if (!baseCost) {
      return {
        totalCost: 0,
        inputTextCost: 0,
        inputAudioCost: 0,
        outputTextCost: 0,
        outputAudioCost: 0,
        groundingCost: 0,
        currency: "USD",
        formatted: {
          total: "$0.0000",
          inputText: "$0.0000",
          inputAudio: "$0.0000",
          outputText: "$0.0000",
          outputAudio: "$0.0000",
          grounding: "$0.0000"
        },
        standbySavedSeconds: Math.round(this.totalStandbySavedSeconds),
        standbySavedUsd,
        callDurationSeconds: Math.round(callDurationSeconds),
        activeCallSeconds: Math.round(activeCallSeconds),
        callStartedAt: this.callStartedAt,
        // The surfaces that show cost also name the model. Sending it with the
        // figures keeps the label honest instead of baking a name into markup
        // that never updates when the model changes.
        model: modelDisplayName(this.config.model)
      };
    }
    return {
      ...baseCost,
      standbySavedSeconds: Math.round(this.totalStandbySavedSeconds),
      standbySavedUsd,
      callDurationSeconds: Math.round(callDurationSeconds),
      activeCallSeconds: Math.round(activeCallSeconds),
      callStartedAt: this.callStartedAt,
      model: modelDisplayName(this.config.model)
    };
  }
  /** Snapshot a voice window receives the moment it connects. */
  buildLiveHello() {
    return {
      connected: this.geminiSession?.getConnected() || false,
      model: this.config.model,
      voice: this.config.voice,
      sessions: this.enrichedSessions(),
      tools: this.voiceToolNames(),
      usage: this.latestUsage || this.geminiSession?.getUsage() || null,
      cost: this.getEnrichedCost(),
      standby: this.clientStandby,
      compaction: {
        compacted: Boolean(this.compactor.getActiveSummary()),
        summary: this.compactor.getActiveSummary(),
        standbySavedSeconds: Math.round(this.totalStandbySavedSeconds),
        standbySavedUsd: this.totalStandbySavedSeconds / 60 * 576e-5
      }
    };
  }
  async verifyHostPassword(password) {
    const expected = resolveHostPassword();
    if (expected && password === expected) return true;
    try {
      const probe = new HostClient({ origin: resolveHostOrigin(), password });
      await probe.getSessionActivity();
      return true;
    } catch {
      return false;
    }
  }
  async listProjects() {
    return this.hostClient.listProjects();
  }
  async listTasks() {
    return this.taskboardReader.getTasks();
  }
  async selectProject(projectId) {
    const projects = await this.hostClient.listProjects();
    const match = projects.find((p) => p.id === projectId);
    if (!match) return { ok: false, error: "Project not found" };
    this.activeProjectId = match.id;
    this.activeDirectory = match.path;
    this.pushSessionsToLive();
    return { ok: true };
  }
  async startCallFromLive(projectId) {
    if (projectId) {
      await this.selectProject(projectId);
    }
    const apiKey = this.config.geminiApiKey || resolveGeminiApiKey();
    if (apiKey && this.geminiSession) {
      this.config.geminiApiKey = apiKey;
      this.geminiSession.updateOptions({ apiKey });
    }
    this.liveAudioBuffer = [];
    this.clientStandby = false;
    if (this.geminiSession && !this.geminiSession.getConnected()) {
      this.geminiSession.connect();
    } else if (this.geminiSession?.getConnected()) {
      void this.reconcileSessionsOnConnect({ isFreshConnect: true });
    }
    return { ok: true };
  }
  /** Names of the tools the voice agent can act on, for display. */
  voiceToolNames() {
    return TOOL_DECLARATIONS.map((t) => t?.name).filter((n) => typeof n === "string");
  }
  /** True when a desktop panel has recently contacted this service. */
  isPanelAttached() {
    return Date.now() - this.lastPanelContactAt < 1e4;
  }
  /**
   * Push the session list to connected voice windows.
   *
   * Idle durations are computed on the way out so every surface renders the
   * same clock without each one needing its own ticker against raw timestamps.
   */
  pushSessionsToLive(force = false) {
    const signature = this.latestSessions.map((s) => `${s.id}:${s.activity}:${s.worktree || ""}:${s.title || ""}`).join("|");
    if (!force && signature === this.lastPushedSessionsSignature) {
      return;
    }
    this.lastPushedSessionsSignature = signature;
    this.liveServer?.broadcast({ type: "sessions", sessions: this.enrichedSessions() });
  }
  /**
   * Compare new session states with previously observed states to detect
   * when agents finish their work, become blocked on a question or permission,
   * or enter error retry. Dispatches proactive spoken alerts to Gemini Live.
   */
  checkSessionTransitions(sessions) {
    for (const s of sessions) {
      if (!s || !s.id) continue;
      const prev = this.previousSessionStates.get(s.id);
      const currActivity = s.activity || "unknown";
      if (prev) {
        const prevActivity = prev.activity;
        const isFinished = (prevActivity === "busy" || prevActivity === "running" || prevActivity === "retrying" || prevActivity === "waiting-permission" || prevActivity === "waiting-question" || prevActivity === "working") && currActivity === "idle";
        const isQuestion = currActivity === "waiting-question" && this.activeAlertedActivities.get(s.id) !== "waiting-question";
        const isPermission = currActivity === "waiting-permission" && this.activeAlertedActivities.get(s.id) !== "waiting-permission";
        const isError = currActivity === "retrying" && prevActivity !== "retrying";
        if (currActivity === "busy" || currActivity === "running") {
          if (!this.pendingClearAlertTimers.has(s.id)) {
            const clearTimer = setTimeout(() => {
              this.pendingClearAlertTimers.delete(s.id);
              const latest = this.previousSessionStates.get(s.id);
              if (latest && (latest.activity === "busy" || latest.activity === "running")) {
                this.activeAlertedActivities.delete(s.id);
              }
            }, 2e3);
            clearTimer.unref?.();
            this.pendingClearAlertTimers.set(s.id, clearTimer);
          }
        } else if (currActivity === "waiting-question" || currActivity === "waiting-permission") {
          const clearTimer = this.pendingClearAlertTimers.get(s.id);
          if (clearTimer) {
            clearTimeout(clearTimer);
            this.pendingClearAlertTimers.delete(s.id);
          }
        }
        if (isFinished) {
          if (!this.pendingIdleTimers.has(s.id)) {
            const timer = setTimeout(async () => {
              this.pendingIdleTimers.delete(s.id);
              const latest = this.previousSessionStates.get(s.id);
              if (!latest || latest.activity !== "idle") return;
              if (this.hostClient.isConfigured()) {
                try {
                  const activityMap = await this.hostClient.getSessionActivity(this.activeDirectory).catch(() => null);
                  if (activityMap) {
                    const liveActivity = activityMap[s.id];
                    if (liveActivity && liveActivity !== "idle") {
                      this.log.info("session.idle_probe_cancelled", { sessionId: s.id, liveActivity });
                      this.previousSessionStates.set(s.id, { ...latest, activity: liveActivity });
                      this.checkSessionTransitions([{ id: s.id, title: latest.title, activity: liveActivity, worktree: latest.worktree }]);
                      return;
                    }
                  }
                } catch (err) {
                  this.log.debug("session.idle_probe_failed", { sessionId: s.id, message: err?.message });
                }
              }
              this.activeAlertedActivities.delete(s.id);
              const isFailed = latest.outcome === "failed";
              const text = isFailed ? `[SYSTEM NOTIFICATION: The OpenChamber coding agent in session "${latest.title}" (worktree "${latest.worktree || "default"}") stopped with an error or failure. Notify the developer that the agent failed or encountered an error, and offer to inspect the error messages or check git status.]` : `[SYSTEM NOTIFICATION: The OpenChamber coding agent in session "${latest.title}" (worktree "${latest.worktree || "default"}") has finished working and is now idle. Summarize that the agent has completed its task, and ask the developer if they'd like to review the work, check git status, or inspect the test results.]`;
              this.dispatchSessionAlert(s.id, isFailed ? "failed" : "idle", latest.title, text);
            }, this.idleSettlingMs);
            timer.unref?.();
            this.pendingIdleTimers.set(s.id, timer);
          }
        } else {
          const idleTimer = this.pendingIdleTimers.get(s.id);
          if (idleTimer) {
            clearTimeout(idleTimer);
            this.pendingIdleTimers.delete(s.id);
          }
        }
        let alertText = null;
        if (isQuestion) {
          this.activeAlertedActivities.set(s.id, "waiting-question");
          alertText = `[SYSTEM NOTIFICATION: The OpenChamber coding agent in session "${s.title}" (worktree "${s.worktree || "default"}") is blocked in 'waiting-question' state. Immediately call get_pending_question("${s.id}"). Note: If the request is a bundle of multiple questions, walk through ALL questions conversationally with the developer to collect their choice for each one, then submit answers: [ans1, ans2, ...] together. Partial answers will be rejected by the tool. Do NOT tell the developer to open OpenChamber on a desktop.]`;
        } else if (isPermission) {
          this.activeAlertedActivities.set(s.id, "waiting-permission");
          if (!this.pendingPermissionTimers.has(s.id)) {
            const permTimer = setTimeout(async () => {
              this.pendingPermissionTimers.delete(s.id);
              const latest = this.previousSessionStates.get(s.id);
              if (latest && latest.activity === "waiting-permission") {
                const isAuto = await this.hostClient.getSessionAutoAccept(s.id).catch(() => false);
                if (isAuto) return;
                const title = latest.title || s.title;
                const worktree = latest.worktree || s.worktree || "default";
                const text = `[SYSTEM NOTIFICATION: The OpenChamber coding agent in session "${title}" (worktree "${worktree}") is in 'waiting-permission' state and requires permission approval. Call get_session_details("${s.id}") to inspect the requested permission. Inform the developer and ask if they'd like you to approve it, deny it, or enable auto-accept mode so future permissions run hands-free. Call approve_permission("${s.id}"), deny_permission("${s.id}"), or set_session_auto_accept("${s.id}", true) directly over voice.]`;
                this.dispatchSessionAlert(s.id, "waiting-permission", title, text);
              }
            }, 600);
            permTimer.unref?.();
            this.pendingPermissionTimers.set(s.id, permTimer);
          }
        } else if (isError) {
          alertText = `[SYSTEM NOTIFICATION: The OpenChamber coding agent in session "${s.title}" (worktree "${s.worktree || "default"}") encountered an error and is retrying. Notify the developer.]`;
        }
        if (currActivity !== "waiting-permission") {
          const permTimer = this.pendingPermissionTimers.get(s.id);
          if (permTimer) {
            clearTimeout(permTimer);
            this.pendingPermissionTimers.delete(s.id);
          }
        }
        if (alertText) {
          this.dispatchSessionAlert(s.id, currActivity, s.title, alertText);
        }
      }
      this.previousSessionStates.set(s.id, {
        activity: currActivity,
        title: s.title || s.id,
        worktree: s.worktree ?? null,
        outcome: s.outcome ?? null
      });
    }
  }
  /**
   * Dispatches a session alert: logs to transcript, notifies Gemini Live, and broadcasts.
   */
  dispatchSessionAlert(sessionId, activity, title, alertText) {
    const now = Date.now();
    const alertKey = `${sessionId}:${activity}`;
    const lastAlert = this.lastAlertTimestamps.get(alertKey) ?? 0;
    if (now - lastAlert < ALERT_COOLDOWN_MS) return;
    this.lastAlertTimestamps.set(alertKey, now);
    if (activity === "waiting-permission" || activity === "waiting-question") {
      this.activeAlertedActivities.set(sessionId, activity);
    }
    if (this.compactor.isCompacting()) {
      this.compactor.cancelInFlight();
    }
    this.log.info("session.alert", { sessionId, activity });
    const transcriptText = `[Supervisor] Alert: Agent in '${title}' is ${activity}`;
    this.pendingTranscripts.push({
      role: "tool",
      text: transcriptText,
      timestamp: now
    });
    this.liveServer?.broadcast({ type: "transcript", data: { role: "tool", text: transcriptText, timestamp: now } });
    this.broadcastWs({ type: "transcript", data: { role: "tool", text: transcriptText, timestamp: now } });
    if (this.clientStandby) {
      if (this.standbyTimer !== null) {
        this.pendingStandbyAlerts.push(alertText);
        if (this.pendingStandbyAlerts.length > 10) this.pendingStandbyAlerts.shift();
        if (this.geminiSession && !this.geminiSession.getConnected()) {
          const apiKey = this.config.geminiApiKey || resolveGeminiApiKey();
          if (apiKey) {
            this.config.geminiApiKey = apiKey;
            this.geminiSession.updateOptions({ apiKey });
          }
          this.geminiSession.connect();
        }
      } else {
        this.setClientStandby(false);
        this.liveServer?.broadcast({ type: "control", action: "wake", payload: { source: "alert" } });
        if (this.geminiSession && !this.geminiSession.getConnected()) {
          const apiKey = this.config.geminiApiKey || resolveGeminiApiKey();
          if (apiKey) {
            this.config.geminiApiKey = apiKey;
            this.geminiSession.updateOptions({ apiKey });
          }
          this.geminiSession.connect();
        }
        this.geminiSession?.sendProactivePrompt(alertText);
      }
    } else if (this.geminiSession && this.geminiSession.getConnected()) {
      this.geminiSession.sendProactivePrompt(alertText);
    }
    if (this.standbyTimer === null) {
      this.liveServer?.broadcast({ type: "sessionAlert", sessionId, activity, alertText });
    }
    this.broadcastWs({ type: "sessionAlert", sessionId, activity, alertText });
    this.notifyPollers();
  }
  /**
   * Proactively poll session activity from host when no panel is attached,
   * enabling hands-free session completion and question notifications on mobile.
   */
  async pollSessionActivity(options) {
    if (!this.hostClient.isConfigured()) return;
    if (!this.activeDirectory) {
      this.activeDirectory = resolveProjectDirectory();
      if (!this.activeDirectory) {
        const projects = await this.hostClient.listProjects().catch(() => []);
        if (projects.length > 0) this.activeDirectory = projects[0].path;
      }
    }
    if (!this.activeDirectory) return;
    if (!options?.force && this.isPanelAttached()) {
      return;
    }
    try {
      const isListSessionsMocked = Object.prototype.hasOwnProperty.call(this.hostClient, "listSessions");
      const isGlobalSessionsMocked = Object.prototype.hasOwnProperty.call(this.hostClient, "listGlobalSessions");
      const [sessions, globalSessions, activityMap] = await Promise.all([
        this.hostClient.listSessions(this.activeDirectory).catch(() => []),
        isListSessionsMocked && !isGlobalSessionsMocked ? Promise.resolve([]) : this.hostClient.listGlobalSessions().catch(() => []),
        this.hostClient.getSessionActivity(this.activeDirectory).catch(() => ({}))
      ]);
      const sessionMap = /* @__PURE__ */ new Map();
      if (Array.isArray(sessions)) {
        for (const s of sessions) {
          if (s && s.id) {
            sessionMap.set(s.id, s);
          }
        }
      }
      if (Array.isArray(globalSessions)) {
        for (const s of globalSessions) {
          if (!s || !s.id || sessionMap.has(String(s.id))) continue;
          const sDir = typeof s.directory === "string" ? s.directory : null;
          const isOwnWorktree = sDir && (sDir === this.activeDirectory || sDir.startsWith(this.activeDirectory + "/") || sDir.startsWith(this.activeDirectory + "\\") || worktreeLabel(sDir, this.activeDirectory) !== null);
          if (isOwnWorktree) {
            sessionMap.set(String(s.id), {
              id: String(s.id),
              title: typeof s.title === "string" && s.title.trim() ? s.title : String(s.id),
              directory: sDir,
              createdAt: typeof s?.time?.created === "number" ? s.time.created : null,
              updatedAt: typeof s?.time?.updated === "number" ? s.time.updated : null,
              archived: s?.archived === true || typeof s?.time?.archived === "number"
            });
          }
        }
      }
      const allSessionsList = Array.from(sessionMap.values()).filter(
        (s) => !s.archived && typeof s?.time?.archived !== "number"
      );
      const existingMap = new Map(this.latestSessions.map((s) => [s.id, s]));
      const merged = allSessionsList.map((s) => {
        const existing = existingMap.get(s.id);
        return {
          id: s.id,
          title: s.title || existing?.title || s.id,
          directory: s.directory || existing?.directory || null,
          worktree: existing?.worktree || worktreeLabel(s.directory, this.activeDirectory),
          activity: activityMap[s.id] ?? existing?.activity ?? "unknown",
          createdAt: s.createdAt ?? existing?.createdAt ?? null,
          updatedAt: s.updatedAt ?? existing?.updatedAt ?? null,
          outcome: existing?.outcome ?? null
        };
      });
      const byRecency = (a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0);
      const isBlocked = (act) => act === "waiting-permission" || act === "waiting-question";
      const isWorking = (act) => act === "busy" || act === "running" || act === "retrying";
      const blocked = merged.filter((s) => isBlocked(s.activity)).sort(byRecency);
      const working = merged.filter((s) => isWorking(s.activity) && !isBlocked(s.activity)).sort(byRecency);
      const rest = merged.filter((s) => !isBlocked(s.activity) && !isWorking(s.activity)).sort(byRecency);
      const sorted = [...blocked, ...working, ...rest].slice(0, ROSTER_LIMIT);
      this.latestSessions = sorted;
      if (!options?.skipTransitions) {
        this.checkSessionTransitions(sorted);
      }
      this.pushSessionsToLive();
    } catch {
    }
  }
  /**
   * Reconciles session states when a call starts or resumes, ensuring that any
   * blockers or finished sessions that occurred while away are immediately reported.
   */
  async reconcileSessionsOnConnect(options) {
    if (!this.hostClient.isConfigured()) return;
    if (!this.activeDirectory) {
      this.activeDirectory = resolveProjectDirectory();
      if (!this.activeDirectory) {
        const projects = await this.hostClient.listProjects().catch(() => []);
        if (projects.length > 0) this.activeDirectory = projects[0].path;
      }
    }
    if (!this.activeDirectory) return;
    const prevStates = new Map(this.previousSessionStates);
    this.activeAlertedActivities.clear();
    this.lastAlertTimestamps.clear();
    for (const timer of this.pendingIdleTimers.values()) clearTimeout(timer);
    this.pendingIdleTimers.clear();
    for (const timer of this.pendingPermissionTimers.values()) clearTimeout(timer);
    this.pendingPermissionTimers.clear();
    await this.pollSessionActivity({ force: true, skipTransitions: true });
    let dispatchedCount = 0;
    for (const s of this.latestSessions) {
      if (!s || !s.id) continue;
      const activity = s.activity;
      const prev = prevStates.get(s.id);
      if (activity === "waiting-question") {
        const text = `[SYSTEM NOTIFICATION: Welcome back to the call. Active session "${s.title}" (worktree "${s.worktree || "default"}") is currently waiting for your answer to a question. Call get_pending_question("${s.id}") and inform the developer immediately.]`;
        this.dispatchSessionAlert(s.id, "waiting-question", s.title, text);
        this.activeAlertedActivities.set(s.id, "waiting-question");
        dispatchedCount++;
      } else if (activity === "waiting-permission") {
        const isAuto = await this.hostClient.getSessionAutoAccept(s.id).catch(() => false);
        if (!isAuto) {
          const text = `[SYSTEM NOTIFICATION: Welcome back to the call. Active session "${s.title}" (worktree "${s.worktree || "default"}") is currently waiting for permission approval. Call get_session_details("${s.id}") to inspect it, and inform the developer so you can approve, deny, or enable auto-accept mode.]`;
          this.dispatchSessionAlert(s.id, "waiting-permission", s.title, text);
          this.activeAlertedActivities.set(s.id, "waiting-permission");
          dispatchedCount++;
        }
      } else if (activity === "retrying") {
        const text = `[SYSTEM NOTIFICATION: Welcome back to the call. Active session "${s.title}" (worktree "${s.worktree || "default"}") encountered an error and is retrying. Notify the developer.]`;
        this.dispatchSessionAlert(s.id, "retrying", s.title, text);
        dispatchedCount++;
      } else if (activity === "idle" && (prev && (prev.activity === "busy" || prev.activity === "running" || prev.activity === "retrying" || prev.activity === "waiting-permission" || prev.activity === "waiting-question" || prev.activity === "working") || s.updatedAt && this.callStartedAt > 0 && s.updatedAt >= this.callStartedAt)) {
        const isFailed = s.outcome === "failed";
        const text = isFailed ? `[SYSTEM NOTIFICATION: While you were away, session "${s.title}" (worktree "${s.worktree || "default"}") stopped with an error or failure. Notify the developer.]` : `[SYSTEM NOTIFICATION: While you were away, session "${s.title}" (worktree "${s.worktree || "default"}") finished working and is now idle. Summarize that the agent completed its task.]`;
        this.dispatchSessionAlert(s.id, isFailed ? "failed" : "idle", s.title, text);
        dispatchedCount++;
      }
    }
    if (options?.isFreshConnect && dispatchedCount === 0 && this.geminiSession) {
      const activeCount = this.latestSessions.filter(
        (s) => s.activity === "busy" || s.activity === "running" || s.activity === "working"
      ).length;
      const sessionContext = activeCount > 0 ? `There ${activeCount === 1 ? "is 1 active agent session" : `are ${activeCount} active agent sessions`} running right now.` : "There are no active agent sessions running right now.";
      const greetingPrompt = `[SYSTEM NOTIFICATION: The developer has just connected to this ChamberVoice session. Start the conversation yourself by greeting them warmly and concisely in 1-2 sentences. Let them know you're ready as their voice coding supervisor. ${sessionContext}]`;
      this.geminiSession.sendProactivePrompt(greetingPrompt);
    }
  }
  enrichedSessions() {
    const now = Date.now();
    return this.latestSessions.map((s) => {
      const createdAt = typeof s.createdAt === "number" ? s.createdAt : null;
      const updatedAt = typeof s.updatedAt === "number" ? s.updatedAt : null;
      return {
        ...s,
        // A busy session's idle time is zero; an idle one shows how long it
        // has been quiet. Creation and last-activity are computed server-side
        // so the voice window needs no clocks of its own.
        createdAgoMs: createdAt ? Math.max(0, now - createdAt) : null,
        idleMs: s.activity === "busy" || s.activity === "running" ? 0 : updatedAt ? Math.max(0, now - updatedAt) : null
      };
    });
  }
  /** Controls issued from the voice window: mute, interrupt, hang up. */
  handleLiveControl(action, payload) {
    if (action === "interrupt") {
      this.pendingAudioChunks = [];
      this.liveServer?.broadcast({ type: "interrupted" });
      this.broadcastWs({ type: "interrupted" });
      this.notifyPollers();
      return;
    }
    if (action === "disconnect") {
      if (this.standbyTimer) {
        clearTimeout(this.standbyTimer);
        this.standbyTimer = null;
      }
      this.standbyDeadline = null;
      this.clientStandby = false;
      this.pendingStandbyAlerts = [];
      this.geminiSession?.disconnect();
      this.pendingAudioChunks = [];
      this.pendingToolCalls = [];
      this.broadcastWs({ type: "interrupted" });
      this.liveServer?.endCall();
      this.callStartedAt = 0;
      this.totalStandbySavedSeconds = 0;
      this.micMuted = false;
      this.notifyPollers();
      return;
    }
    if (action === "standby") {
      const waitSeconds = typeof payload?.wait_seconds === "number" ? payload.wait_seconds : typeof payload?.waitSeconds === "number" ? payload.waitSeconds : 0;
      const reason = typeof payload?.reason === "string" ? payload.reason : "";
      this.enterStandby(waitSeconds, reason);
      return;
    }
    if (action === "wake") {
      this.resumeStandby();
      void this.reconcileSessionsOnConnect({ isFreshConnect: false });
      return;
    }
    if (action === "mute") {
      const muted = payload.muted === true;
      this.micMuted = muted;
      this.liveServer?.broadcast({ type: "control", action: "mute", payload: { muted } });
      this.broadcastWs({ type: "micMuted", muted });
      this.pendingTranscripts.push({
        role: "model",
        text: muted ? "[Notice] Microphone muted." : "[Notice] Microphone unmuted.",
        timestamp: Date.now()
      });
      this.notifyPollers();
      if (muted) {
        if (this.muteTimer) clearTimeout(this.muteTimer);
        this.muteTimer = setTimeout(() => {
          const promptTokens = this.latestUsage?.promptTokens || 0;
          if (!this.clientStandby && this.compactor.shouldCompact(this.allTranscriptEntries, promptTokens)) {
            this.log.info("compaction.mute_trigger", {
              entriesCount: this.allTranscriptEntries.length,
              promptTokens
            });
            void this.compactor.compact(this.allTranscriptEntries, { directory: this.activeDirectory }).then((res) => {
              if (res.compacted && res.summary) {
                this.applyCompactionAndReconnect(res);
              }
            });
          }
        }, 3e4);
        this.muteTimer.unref?.();
      } else {
        if (this.muteTimer) {
          clearTimeout(this.muteTimer);
          this.muteTimer = null;
        }
        if (this.compactor.isCompacting()) {
          this.compactor.cancelInFlight();
        }
      }
    }
  }
  enterStandby(waitSecondsOrOptions, maybeReason) {
    if (this.standbyTimer) {
      clearTimeout(this.standbyTimer);
      this.standbyTimer = null;
    }
    this.standbyDeadline = null;
    let waitSeconds = 0;
    let reason = "";
    if (typeof waitSecondsOrOptions === "number") {
      waitSeconds = waitSecondsOrOptions;
      if (typeof maybeReason === "string") reason = maybeReason;
    } else if (waitSecondsOrOptions && typeof waitSecondsOrOptions === "object") {
      waitSeconds = Number(waitSecondsOrOptions.wait_seconds ?? waitSecondsOrOptions.waitSeconds ?? 0);
      reason = waitSecondsOrOptions.reason ?? (typeof maybeReason === "string" ? maybeReason : "");
    } else if (typeof maybeReason === "string") {
      reason = maybeReason;
    }
    if (waitSeconds > 0) {
      const ms = waitSeconds * 1e3;
      this.standbyDeadline = Date.now() + ms;
      this.standbyTimer = setTimeout(() => {
        this.handleStandbyTimeout();
      }, ms);
      this.standbyTimer.unref?.();
    }
    this.setClientStandby(true);
  }
  handleStandbyTimeout() {
    if (this.standbyTimer) {
      clearTimeout(this.standbyTimer);
      this.standbyTimer = null;
    }
    this.standbyDeadline = null;
    this.setClientStandby(false);
    this.liveServer?.broadcast({ type: "control", action: "wake", payload: { source: "timer" } });
    if (this.geminiSession && !this.geminiSession.getConnected()) {
      const apiKey = this.config.geminiApiKey || resolveGeminiApiKey();
      if (apiKey) {
        this.config.geminiApiKey = apiKey;
        this.geminiSession.updateOptions({ apiKey });
      }
      this.geminiSession.connect();
    }
    if (this.pendingStandbyAlerts.length > 0) {
      const pending = this.pendingStandbyAlerts.splice(0, this.pendingStandbyAlerts.length);
      for (const text of pending) {
        this.geminiSession?.sendProactivePrompt(text);
      }
    }
  }
  resumeStandby() {
    if (this.standbyTimer) {
      clearTimeout(this.standbyTimer);
      this.standbyTimer = null;
    }
    this.standbyDeadline = null;
    this.setClientStandby(false);
    if (this.pendingStandbyAlerts.length > 0) {
      const pending = this.pendingStandbyAlerts.splice(0, this.pendingStandbyAlerts.length);
      for (const text of pending) {
        this.geminiSession?.sendProactivePrompt(text);
      }
    }
  }
  /**
   * One place flips the standby state. Entering records a notice so the
   * transcript explains the silence; leaving flushes any alerts that arrived
   * while the window was asleep, so none are lost.
   */
  setClientStandby(on) {
    if (this.clientStandby === on) return;
    this.clientStandby = on;
    this.pendingTranscripts.push({
      role: "model",
      text: on ? "[Notice] Standby: microphone idle until a session needs attention." : "[Notice] Listening again.",
      timestamp: Date.now()
    });
    this.broadcastWs({
      type: "standby",
      active: on,
      wait_seconds: this.standbyDeadline ? Math.max(0, Math.round((this.standbyDeadline - Date.now()) / 1e3)) : void 0,
      deadline: this.standbyDeadline
    });
    this.notifyPollers();
    if (on) {
      this.standbyStartedAt = Date.now();
      void this.compactor.compact(this.allTranscriptEntries, { directory: this.activeDirectory }).then((res) => {
        if (res.compacted && res.summary) {
          this.allTranscriptEntries = res.verbatimEntries;
          this.geminiSession?.updateOptions({
            compactedContext: res.summary
          });
          this.broadcastCompactionUpdate(res);
        }
      }).catch(() => {
      }).finally(() => {
        if (this.clientStandby && this.geminiSession?.getConnected()) {
          this.log.info("standby.cold_disconnect", { reason: "entering cold standby to eliminate token burn" });
          this.geminiSession.disconnect();
        }
      });
    } else {
      if (this.standbyStartedAt > 0) {
        const elapsedSec = (Date.now() - this.standbyStartedAt) / 1e3;
        this.totalStandbySavedSeconds += elapsedSec;
        this.standbyStartedAt = 0;
      }
      if (this.geminiSession && !this.geminiSession.getConnected()) {
        const apiKey = this.config.geminiApiKey || resolveGeminiApiKey();
        if (apiKey) {
          this.config.geminiApiKey = apiKey;
          this.geminiSession.updateOptions({ apiKey });
        }
        this.geminiSession.connect();
      }
      if (this.pendingStandbyAlerts.length > 0) {
        const pending = this.pendingStandbyAlerts.splice(0, this.pendingStandbyAlerts.length);
        for (const text of pending) {
          this.geminiSession?.sendProactivePrompt(text);
        }
      }
    }
  }
  handleLiveLinkChange(linked) {
    this.log.info(linked ? "voice.linked" : "voice.unlinked", {
      geminiConnected: this.geminiSession?.getConnected() ?? false,
      rosterSize: this.latestSessions.length,
      pendingTools: this.pendingToolCalls.length
    });
    if (linked && this.geminiSession) {
      if (this.callStartedAt === 0) {
        this.callStartedAt = Date.now();
      }
      this.clientStandby = false;
      if (!this.geminiSession.getConnected()) {
        const apiKey = this.config.geminiApiKey || resolveGeminiApiKey();
        if (apiKey) {
          this.config.geminiApiKey = apiKey;
          this.geminiSession.updateOptions({ apiKey });
        }
        this.geminiSession.connect();
      } else {
        void this.reconcileSessionsOnConnect({ isFreshConnect: true });
      }
    }
    if (!linked) {
      if (this.standbyTimer) {
        clearTimeout(this.standbyTimer);
        this.standbyTimer = null;
      }
      this.standbyDeadline = null;
      this.clientStandby = false;
      this.pendingStandbyAlerts = [];
    }
    this.pendingTranscripts.push({
      role: "model",
      text: linked ? "[Notice] Voice window connected. Microphone is live." : "[Notice] Voice window disconnected. Microphone stopped.",
      timestamp: Date.now()
    });
    this.broadcastWs({ type: "liveLink", linked });
    this.notifyPollers();
  }
  setGeminiSession(session) {
    this.geminiSession = session;
    this.geminiSession.on("audioChunk", (chunk) => {
      if (this.liveServer?.isLinked()) {
        this.liveServer.broadcast({ type: "audioChunk", data: chunk });
      } else {
        this.pendingAudioChunks.push(chunk);
        this.broadcastWs({ type: "audioChunk", data: chunk });
      }
      this.notifyPollers();
    });
    this.geminiSession.on("transcript", (evt) => {
      this.log.info("transcript", {
        role: evt.role,
        text: evt.text,
        turnId: evt.turnId,
        final: evt.final === true
      });
      const applied = this.serverTranscriptLog.apply(evt);
      if (applied) {
        this.allTranscriptEntries = this.serverTranscriptLog.all();
      }
      if (evt.role === "user" && evt.text && evt.text.trim()) {
        this.resetInactivityTimer();
        if (this.compactor.isCompacting()) {
          this.compactor.cancelInFlight();
        }
      }
      this.pendingTranscripts.push(evt);
      this.liveServer?.broadcast({ type: "transcript", data: evt });
      this.broadcastWs({ type: "transcript", data: evt });
      this.notifyPollers();
    });
    this.geminiSession.on("turnComplete", () => {
      this.evaluateTurnCompaction();
    });
    this.geminiSession.on("interrupted", () => {
      this.pendingAudioChunks = [];
      this.liveServer?.broadcast({ type: "interrupted" });
      this.broadcastWs({ type: "interrupted" });
      this.notifyPollers();
    });
    this.geminiSession.on("toolCall", (call) => {
      const panelAttached = (this.wss?.clients.size ?? 0) > 0;
      this.log.info("tool.requested", {
        callId: call.callId,
        name: call.name,
        args: call.args,
        panelAttached,
        liveLinked: this.liveServer?.isLinked() ?? false,
        directory: this.activeDirectory
      });
      this.toolCallStarts.set(call.callId, { name: call.name, startedAt: Date.now() });
      const argsSummary = formatToolCallArgs(call.args);
      const callText = `[Tool] Calling: ${call.name}${argsSummary ? `(${argsSummary})` : "()"}`;
      const now = Date.now();
      this.pendingTranscripts.push({ role: "tool", text: callText, timestamp: now });
      this.liveServer?.broadcast({ type: "transcript", data: { role: "tool", text: callText, timestamp: now } });
      this.broadcastWs({ type: "transcript", data: { role: "tool", text: callText, timestamp: now } });
      this.liveServer?.broadcast({ type: "toolCallStart", callId: call.callId, name: call.name });
      if (call.name === "enter_standby" || call.name === "resume_standby") {
        if (!this.liveServer?.isLinked()) {
          this.toolCallStarts.delete(call.callId);
          this.geminiSession?.sendToolResponse(call.callId, {
            error: "Standby is only available while the voice window is connected."
          });
          return;
        }
        const entering = call.name === "enter_standby";
        const waitSeconds = entering && typeof call.args?.wait_seconds === "number" ? Number(call.args.wait_seconds) : 0;
        if (entering) {
          this.enterStandby(waitSeconds, call.args?.reason || "");
        } else {
          this.resumeStandby();
        }
        this.liveServer?.broadcast({
          type: "control",
          action: entering ? "standby" : "wake",
          payload: {
            reason: call.args?.reason || "",
            wait_seconds: waitSeconds > 0 ? waitSeconds : void 0,
            deadline: this.standbyDeadline,
            source: "agent"
          }
        });
        const started = this.toolCallStarts.get(call.callId);
        const durationMs = started ? Date.now() - started.startedAt : 0;
        this.toolCallStarts.delete(call.callId);
        const standbyText = `[Tool] ${call.name} -> ${entering ? "standby" : "active"} (${durationMs}ms)`;
        const sNow = Date.now();
        this.pendingTranscripts.push({ role: "tool", text: standbyText, timestamp: sNow });
        this.liveServer?.broadcast({ type: "transcript", data: { role: "tool", text: standbyText, timestamp: sNow } });
        this.broadcastWs({ type: "transcript", data: { role: "tool", text: standbyText, timestamp: sNow } });
        this.liveServer?.broadcast({ type: "toolCallEnd", callId: call.callId, name: call.name });
        this.geminiSession?.sendToolResponse(call.callId, entering ? {
          status: "standby",
          note: waitSeconds > 0 ? `Microphone is idle for ${waitSeconds} seconds. You will wake automatically when the timer expires.` : "Microphone is idle. You will be woken when a session needs attention."
        } : { status: "active", note: "Listening again." });
        return;
      }
      void this.toolExecutor.execute(
        call.name,
        call.args ?? {},
        {
          directory: this.activeDirectory,
          panelAttached,
          delegateToPanel: (callId, name, args) => {
            this.toolCallStarts.set(callId, { name, startedAt: Date.now() });
            this.pendingToolCalls.push({ callId, name, args, timestamp: Date.now() });
            this.broadcastWs({ type: "toolCall", data: { callId, name, args } });
            this.notifyPollers();
          }
        },
        call.callId
      ).then((outcome) => {
        if (outcome.delegated) return;
        if (call.name === "approve_permission" || call.name === "deny_permission") {
          const sId = call.args?.session_id;
          if (sId) {
            const permTimer = this.pendingPermissionTimers.get(sId);
            if (permTimer) {
              clearTimeout(permTimer);
              this.pendingPermissionTimers.delete(sId);
            }
            this.activeAlertedActivities.set(sId, "permission-resolved");
          }
        } else if (call.name === "answer_session_question") {
          const sId = call.args?.session_id;
          if (sId) {
            this.activeAlertedActivities.set(sId, "question-resolved");
          }
        }
        const started = this.toolCallStarts.get(call.callId);
        const durationMs = started ? Date.now() - started.startedAt : 0;
        this.toolCallStarts.delete(call.callId);
        const errorMsg = outcome.result?.error;
        const statusMsg = outcome.result?.message || outcome.result?.status;
        const resultText = errorMsg ? `[Error] ${call.name} error: ${errorMsg} (${durationMs}ms)` : `[Tool] ${call.name} done${statusMsg ? `: ${statusMsg}` : ""} (${durationMs}ms)`;
        const doneNow = Date.now();
        this.pendingTranscripts.push({ role: "tool", text: resultText, timestamp: doneNow });
        this.liveServer?.broadcast({ type: "transcript", data: { role: "tool", text: resultText, timestamp: doneNow } });
        this.broadcastWs({ type: "transcript", data: { role: "tool", text: resultText, timestamp: doneNow } });
        this.liveServer?.broadcast({ type: "toolCallEnd", callId: call.callId, name: call.name });
        this.geminiSession?.sendToolResponse(call.callId, outcome.result ?? {});
      }).catch((error) => {
        const started = this.toolCallStarts.get(call.callId);
        const durationMs = started ? Date.now() - started.startedAt : 0;
        this.toolCallStarts.delete(call.callId);
        this.log.error("tool.dispatchFailed", { callId: call.callId, name: call.name, err: error });
        const errText = `[Error] ${call.name} failed: ${error?.message || "The tool failed unexpectedly."} (${durationMs}ms)`;
        const errNow = Date.now();
        this.pendingTranscripts.push({ role: "tool", text: errText, timestamp: errNow });
        this.liveServer?.broadcast({ type: "transcript", data: { role: "tool", text: errText, timestamp: errNow } });
        this.broadcastWs({ type: "transcript", data: { role: "tool", text: errText, timestamp: errNow } });
        this.liveServer?.broadcast({ type: "toolCallEnd", callId: call.callId, name: call.name });
        this.geminiSession?.sendToolResponse(call.callId, {
          error: error?.message || "The tool failed unexpectedly."
        });
      });
    });
    this.geminiSession.on("connected", () => {
      this.isSoftReconnecting = false;
      if (this.liveAudioBuffer.length > 0) {
        const buffered = this.liveAudioBuffer.splice(0, this.liveAudioBuffer.length);
        for (const chunk of buffered) {
          this.geminiSession?.sendRealtimeAudio(chunk);
        }
      }
      this.log.info("gemini.connected", {
        model: this.config.model,
        voice: this.config.voice,
        rosterSize: this.latestSessions.length,
        liveLinked: this.liveServer?.isLinked() ?? false
      });
      this.pendingTranscripts.push({
        role: "model",
        text: `[Connected] Gemini Live session active (${this.config.model})`,
        timestamp: Date.now()
      });
      this.liveServer?.broadcast({ type: "status", connected: true, model: this.config.model });
      this.broadcastWs({ type: "status", connected: true });
      this.notifyPollers();
      void this.reconcileSessionsOnConnect({ isFreshConnect: true });
    });
    this.geminiSession.on("error", (err) => {
      this.log.error("gemini.error", { err, pendingTools: this.pendingToolCalls.length });
      this.pendingTranscripts.push({
        role: "model",
        text: `[Error] ${err.message || "Gemini Live error"}`,
        timestamp: Date.now()
      });
      this.liveServer?.broadcast({ type: "status", connected: false, error: err.message });
      this.liveServer?.broadcast({ type: "error", error: err.message });
      this.broadcastWs({ type: "error", error: err.message });
      this.notifyPollers();
    });
    this.geminiSession.on("disconnected", (info) => {
      if (this.isSoftReconnecting) {
        this.log.info("gemini.disconnected_soft_reconnect", { reason: info.reason });
        return;
      }
      this.log.info("gemini.disconnected", {
        code: info.code,
        reason: info.reason,
        clean: info.code === 1e3,
        // Tools still outstanding at disconnect never received a response, so
        // the model was left waiting on them when the socket went away.
        abandonedTools: Array.from(this.toolCallStarts.values()).map((entry) => ({
          name: entry.name,
          waitedMs: Date.now() - entry.startedAt
        })),
        usage: this.latestUsage,
        cost: this.latestCost?.formatted?.total ?? null
      });
      this.toolCallStarts.clear();
      if (info.code !== 1e3 && !this.clientStandby) {
        this.pendingTranscripts.push({
          role: "model",
          text: `[Error] Disconnected from Gemini (${info.code}): ${info.reason || "Connection closed"}`,
          timestamp: Date.now()
        });
      }
      const broadcastReason = this.clientStandby ? "standby" : info.reason;
      this.liveServer?.broadcast({ type: "status", connected: false, reason: broadcastReason, standby: this.clientStandby });
      this.broadcastWs({ type: "status", connected: false, reason: broadcastReason, standby: this.clientStandby });
      this.notifyPollers();
    });
    this.geminiSession.on("usage", (usageData) => {
      this.latestUsage = usageData;
      this.latestCost = this.geminiSession?.getCost() || this.latestCost;
      this.pendingTelemetryUpdate = true;
      const enrichedCost = this.getEnrichedCost(this.latestCost);
      this.broadcastWs({ type: "usage", usage: this.latestUsage, cost: enrichedCost });
      this.liveServer?.broadcast({ type: "usage", usage: this.latestUsage, cost: enrichedCost });
      this.notifyPollers();
    });
    this.geminiSession.on("cost", (costData) => {
      this.latestCost = costData.cost || costData;
      if (costData.usage) {
        this.latestUsage = costData.usage;
      } else if (!this.latestUsage) {
        this.latestUsage = this.geminiSession?.getUsage();
      }
      this.pendingTelemetryUpdate = true;
      const enrichedCost = this.getEnrichedCost(this.latestCost);
      this.broadcastWs({ type: "cost", cost: enrichedCost, usage: this.latestUsage });
      this.liveServer?.broadcast({ type: "cost", cost: enrichedCost, usage: this.latestUsage });
      this.notifyPollers();
    });
  }
  notifyPollers() {
    while (this.pollResolvers.length > 0) {
      const resolve = this.pollResolvers.shift();
      if (resolve) resolve();
    }
  }
  authenticate(req) {
    if (!this.config.token) {
      return true;
    }
    const authHeader = req.headers["authorization"];
    if (!authHeader) return false;
    const expected = `Bearer ${this.config.token}`;
    return authHeader === expected;
  }
  parseBody(req) {
    return new Promise((resolve, reject) => {
      let data = "";
      req.on("data", (chunk) => {
        data += chunk;
        if (data.length > 256 * 1024) {
          req.destroy(new Error("Body too large"));
          reject(new Error("Body too large"));
        }
      });
      req.on("end", () => resolve(data));
      req.on("error", reject);
    });
  }
  sendJson(res, status, body) {
    const text = JSON.stringify(body);
    res.writeHead(status, {
      "Content-Type": "application/json",
      "Content-Length": Buffer.byteLength(text),
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Headers": "Authorization, Content-Type",
      "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS"
    });
    res.end(text);
  }
  /**
   * One request to POST /control: every action the panel can issue.
   *
   * Extracted verbatim from start(), where it had grown to ~290 lines nested
   * inside the route table. start() reads as a route table again and this
   * action list is greppable next to its siblings.
   */
  async handleControlRequest(req, res) {
    try {
      const bodyStr = await this.parseBody(req);
      const body = JSON.parse(bodyStr);
      const { action, payload } = body;
      if (action === "config") {
        if (payload.apiKey) {
          this.config.geminiApiKey = payload.apiKey.trim();
        }
        if (payload.model) {
          this.config.model = normalizeGeminiModel(payload.model);
        }
        if (payload.voice) {
          this.config.voice = payload.voice.trim();
        }
        if (payload.systemPromptContext) {
          this.config.systemPromptContext = payload.systemPromptContext;
        }
        if (payload.taskboardEnabled !== void 0) {
          const enabled = Boolean(payload.taskboardEnabled);
          this.config.taskboardEnabled = enabled;
          this.taskboardReader.setEnabled(enabled);
        }
        if (payload.thinkingEnabled !== void 0) {
          this.config.thinkingEnabled = payload.thinkingEnabled === true || payload.thinkingEnabled === "true";
        }
        if (typeof payload.thinkingBudget === "number") {
          this.config.thinkingBudget = payload.thinkingBudget;
        }
        this.geminiSession?.updateOptions({
          apiKey: this.config.geminiApiKey || void 0,
          model: this.config.model,
          voice: this.config.voice,
          systemPrompt: this.config.systemPromptContext,
          taskboardEnabled: this.config.taskboardEnabled,
          thinkingEnabled: this.config.thinkingEnabled,
          thinkingBudget: this.config.thinkingBudget
        });
        this.sendJson(res, 200, {
          status: "ok",
          config: {
            model: this.config.model,
            voice: this.config.voice,
            hasKey: Boolean(this.config.geminiApiKey),
            taskboardEnabled: this.config.taskboardEnabled,
            thinkingEnabled: this.config.thinkingEnabled,
            thinkingBudget: this.config.thinkingBudget
          }
        });
        return;
      }
      if (action === "interrupt") {
        this.pendingAudioChunks = [];
        this.sendJson(res, 200, { status: "interrupted" });
        return;
      }
      if (action === "connect") {
        const allowInApp = payload?.forceInApp === true;
        if (!allowInApp && !this.liveServer?.isLinked()) {
          this.sendJson(res, 400, {
            error: "In-app microphone is not supported in the OpenChamber desktop app. Please open the Web Voice window.",
            reason: "mic-unsupported-in-app"
          });
          return;
        }
        const apiKey = payload?.apiKey || this.config.geminiApiKey || resolveGeminiApiKey();
        if (!apiKey) {
          this.sendJson(res, 400, { error: "No Gemini API key available." });
          return;
        }
        this.config.geminiApiKey = apiKey;
        this.geminiSession?.resetUsage();
        this.latestUsage = null;
        this.latestCost = null;
        this.callStartedAt = Date.now();
        this.totalStandbySavedSeconds = 0;
        this.standbyStartedAt = 0;
        this.geminiSession?.updateOptions({
          apiKey,
          model: payload?.model || this.config.model,
          voice: payload?.voice || this.config.voice,
          systemPrompt: payload?.systemPrompt || this.config.systemPromptContext,
          thinkingEnabled: typeof payload?.thinkingEnabled === "boolean" ? payload.thinkingEnabled : this.config.thinkingEnabled,
          thinkingBudget: typeof payload?.thinkingBudget === "number" ? payload.thinkingBudget : this.config.thinkingBudget
        });
        this.geminiSession?.connect();
        this.sendJson(res, 200, { status: "connecting" });
        return;
      }
      if (action === "disconnect") {
        this.geminiSession?.disconnect();
        this.pendingAudioChunks = [];
        this.pendingToolCalls = [];
        this.callStartedAt = 0;
        this.totalStandbySavedSeconds = 0;
        this.standbyStartedAt = 0;
        this.broadcastWs({ type: "interrupted" });
        this.liveServer?.endCall();
        this.notifyPollers();
        this.sendJson(res, 200, { status: "disconnected" });
        return;
      }
      if (action === "live_session") {
        if (!this.liveServer || !this.liveServer.isListening()) {
          this.sendJson(res, 503, {
            error: `The voice listener is not holding port ${this.config.livePort}.`,
            reason: "listener-down",
            livePort: this.config.livePort
          });
          return;
        }
        if (!this.config.livePublicOrigin) {
          this.sendJson(res, 409, {
            error: "No public voice origin is configured.",
            reason: "no-origin",
            livePort: this.config.livePort
          });
          return;
        }
        const minted = this.liveServer.mintSessionPath();
        this.log.info("voice.linkMinted", {
          origin: this.config.livePublicOrigin,
          expiresAt: minted.expiresAt,
          geminiConnected: this.geminiSession?.getConnected() ?? false,
          rosterSize: this.latestSessions.length
        });
        this.sendJson(res, 200, {
          status: "ok",
          url: `${this.config.livePublicOrigin}${minted.path}`,
          expiresAt: minted.expiresAt
        });
        return;
      }
      if (action === "live_end") {
        this.liveServer?.revokeSessions();
        this.sendJson(res, 200, { status: "ok" });
        return;
      }
      if (action === "tool_result") {
        this.lastPanelContactAt = Date.now();
        const { callId, output } = payload;
        const started = callId ? this.toolCallStarts.get(callId) : void 0;
        if (callId) this.toolCallStarts.delete(callId);
        if (callId && this.geminiSession) {
          this.geminiSession.sendToolResponse(callId, output || {});
        }
        if (started?.name) {
          const durationMs = started ? Date.now() - started.startedAt : 0;
          const errorMsg = output?.error;
          const statusMsg = output?.message || output?.status;
          const resultText = errorMsg ? `[Error] ${started.name} error: ${errorMsg} (${durationMs}ms)` : `[Tool] ${started.name} done${statusMsg ? `: ${statusMsg}` : ""} (${durationMs}ms)`;
          const doneNow = Date.now();
          this.pendingTranscripts.push({ role: "tool", text: resultText, timestamp: doneNow });
          this.liveServer?.broadcast({ type: "transcript", data: { role: "tool", text: resultText, timestamp: doneNow } });
          this.broadcastWs({ type: "transcript", data: { role: "tool", text: resultText, timestamp: doneNow } });
          this.liveServer?.broadcast({ type: "toolCallEnd", callId, name: started.name });
        }
        this.log.info("tool.completed", {
          callId,
          name: started?.name ?? "unknown",
          executor: "panel",
          durationMs: started ? Date.now() - started.startedAt : null,
          failed: Boolean(output?.error),
          error: output?.error,
          // A result arriving with no recorded dispatch means the panel
          // answered a call this process never queued (a reconnect, or a
          // second panel), which would otherwise look like a normal reply.
          orphaned: !started,
          delivered: Boolean(this.geminiSession)
        });
        this.sendJson(res, 200, { status: "ok" });
        return;
      }
      if (action === "session_snapshot") {
        this.lastPanelContactAt = Date.now();
        if (typeof payload?.directory === "string" && payload.directory.trim()) {
          const next = payload.directory.trim();
          if (next !== this.activeDirectory) {
            this.log.info("directory.changed", { from: this.activeDirectory, to: next, source: "panel" });
            this.activeDirectory = next;
          }
        }
        if (Array.isArray(payload?.sessions)) {
          this.log.debug("roster.updated", {
            source: "panel",
            count: payload.sessions.length,
            previousCount: this.latestSessions.length
          });
          this.latestSessions = payload.sessions;
          this.pushSessionsToLive();
          this.checkSessionTransitions(payload.sessions);
        }
        this.sendJson(res, 200, { status: "ok", sessionCount: this.latestSessions.length });
        return;
      }
      if (action === "get_session_details") {
        const sessionId = payload?.sessionId;
        if (!sessionId) {
          this.sendJson(res, 400, { error: "sessionId is required" });
          return;
        }
        const details = this.sessionReader.getSessionDetails(sessionId);
        if (details) {
          this.sendJson(res, 200, { status: "ok", details });
          return;
        }
        const memSession = this.latestSessions.find((s) => s.id === sessionId);
        if (memSession) {
          const now = Date.now();
          const runningMs = memSession.createdAt ? Math.max(0, now - memSession.createdAt) : null;
          const idleMs = memSession.updatedAt ? Math.max(0, now - memSession.updatedAt) : null;
          this.sendJson(res, 200, {
            status: "ok",
            details: {
              id: memSession.id,
              title: memSession.title || memSession.id,
              activity: memSession.activity,
              worktree: memSession.worktree,
              directory: memSession.directory,
              runningDuration: formatDurationHuman(runningMs),
              idleDuration: formatDurationHuman(idleMs),
              runningSince: formatRunningSince(runningMs),
              lastActive: formatLastActive(idleMs),
              runningDurationMs: runningMs ?? 0,
              idleDurationMs: idleMs ?? 0,
              messageCount: 0,
              outcome: memSession.outcome || null,
              lastMessage: null
            }
          });
          return;
        }
        this.sendJson(res, 404, { error: `Session not found: ${sessionId}` });
        return;
      }
      if (action === "get_taskboard_tasks") {
        const result = await this.taskboardReader.getTasks(payload?.status);
        this.sendJson(res, 200, { status: "ok", ...result });
        return;
      }
      if (action === "get_taskboard_status") {
        this.sendJson(res, 200, {
          status: "ok",
          installed: isTaskboardInstalled(),
          enabled: this.taskboardReader.getEnabled()
        });
        return;
      }
      if (action === "prompt" || action === "proactive_alert") {
        const alertText = payload?.text;
        if (alertText && this.geminiSession) {
          this.geminiSession.sendProactivePrompt(alertText);
        }
        this.sendJson(res, 200, { status: "ok", sent: Boolean(alertText) });
        return;
      }
      this.sendJson(res, 400, { error: `Unknown control action: ${action}` });
    } catch (err) {
      this.sendJson(res, 400, { error: err.message || "Invalid control payload" });
    }
  }
  start() {
    return new Promise((resolve, reject) => {
      this.httpServer = http.createServer(async (req, res) => {
        if (req.method === "OPTIONS") {
          res.writeHead(204, {
            "Access-Control-Allow-Origin": "*",
            "Access-Control-Allow-Headers": "Authorization, Content-Type",
            "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS"
          });
          res.end();
          return;
        }
        const url = new URL(req.url || "/", `http://127.0.0.1:${this.config.port}`);
        const pathname = url.pathname;
        if (pathname === "/health" && req.method === "GET") {
          if (!this.authenticate(req)) {
            this.sendJson(res, 401, { error: "Unauthorized" });
            return;
          }
          this.sendJson(res, 200, {
            status: "ok",
            service: "chambervoice-live",
            version: "1.0.0",
            geminiConnected: this.geminiSession?.getConnected() || false,
            apiKeyConfigured: Boolean(this.config.geminiApiKey)
          });
          return;
        }
        if (!this.authenticate(req)) {
          this.sendJson(res, 401, { error: "Unauthorized" });
          return;
        }
        if (pathname === "/audio/input" && req.method === "POST") {
          try {
            const bodyStr = await this.parseBody(req);
            const payload = JSON.parse(bodyStr);
            if (payload.pcmBase64 && this.geminiSession) {
              this.geminiSession.sendRealtimeAudio(payload.pcmBase64);
            }
            const audioChunks = this.pendingAudioChunks.splice(0, this.pendingAudioChunks.length);
            const transcripts = this.pendingTranscripts.splice(0, this.pendingTranscripts.length);
            const toolCalls = this.pendingToolCalls.splice(0, this.pendingToolCalls.length);
            this.sendJson(res, 200, {
              status: "ok",
              audioChunks,
              transcripts,
              toolCalls,
              usage: this.latestUsage || this.geminiSession?.getUsage() || null,
              cost: this.getEnrichedCost(),
              connected: this.geminiSession?.getConnected() || false
            });
          } catch (err) {
            this.sendJson(res, 400, { error: err.message || "Invalid audio payload" });
          }
          return;
        }
        if (pathname === "/audio/events" && req.method === "GET") {
          this.lastPanelContactAt = Date.now();
          const waitParam = url.searchParams.get("wait");
          const timeout = parseInt(url.searchParams.get("timeout") || "1500", 10);
          const hasPending = this.pendingAudioChunks.length > 0 || this.pendingTranscripts.length > 0 || this.pendingToolCalls.length > 0 || this.pendingTelemetryUpdate;
          if (!hasPending && waitParam === "true") {
            await new Promise((resolveWait) => {
              const timer = setTimeout(() => {
                const idx = this.pollResolvers.indexOf(onEvent);
                if (idx !== -1) this.pollResolvers.splice(idx, 1);
                resolveWait();
              }, Math.min(timeout, 5e3));
              const onEvent = () => {
                clearTimeout(timer);
                resolveWait();
              };
              this.pollResolvers.push(onEvent);
            });
          }
          this.pendingTelemetryUpdate = false;
          const audioChunks = this.pendingAudioChunks.splice(0, this.pendingAudioChunks.length);
          const transcripts = this.pendingTranscripts.splice(0, this.pendingTranscripts.length);
          const toolCalls = this.pendingToolCalls.splice(0, this.pendingToolCalls.length);
          this.sendJson(res, 200, {
            status: "ok",
            audioChunks,
            transcripts,
            toolCalls,
            usage: this.latestUsage || this.geminiSession?.getUsage() || null,
            cost: this.getEnrichedCost(),
            connected: this.geminiSession?.getConnected() || false,
            // Authoritative mic state, so the panel indicator follows the real
            // microphone instead of guessing from its own button presses.
            micMuted: this.micMuted,
            liveLinked: this.liveServer?.isLinked() ?? false
          });
          return;
        }
        if (pathname === "/control" && req.method === "POST") {
          await this.handleControlRequest(req, res);
          return;
        }
        if (pathname === "/logs" && req.method === "GET") {
          const limit = Math.min(Math.max(parseInt(url.searchParams.get("limit") || "200", 10) || 200, 1), 2e3);
          this.sendJson(res, 200, {
            status: "ok",
            file: this.log.getFilePath(),
            enabled: this.log.isEnabled(),
            files: this.log.listFiles(),
            lines: this.log.tail(limit)
          });
          return;
        }
        if (pathname === "/status" && req.method === "GET") {
          this.sendJson(res, 200, {
            connected: this.geminiSession?.getConnected() || false,
            model: this.config.model,
            voice: this.config.voice,
            hasApiKey: Boolean(this.config.geminiApiKey || resolveGeminiApiKey()),
            activeSessions: this.latestSessions.length,
            servicePort: this.config.port,
            liveLinked: this.liveServer?.isLinked() || false,
            liveListening: this.liveServer?.isListening() || false,
            micMuted: this.micMuted,
            livePort: this.config.livePort,
            livePageVersion: LIVE_PAGE_VERSION,
            liveOriginConfigured: Boolean(this.config.livePublicOrigin),
            usage: this.latestUsage || this.geminiSession?.getUsage() || null,
            cost: this.getEnrichedCost(),
            taskboard: {
              installed: isTaskboardInstalled(),
              enabled: this.taskboardReader.getEnabled()
            },
            thinkingEnabled: Boolean(this.config.thinkingEnabled),
            thinkingBudget: this.config.thinkingBudget || 1024
          });
          return;
        }
        this.sendJson(res, 404, { error: "Not found" });
      });
      this.wss = new import_websocket_server.default({ noServer: true });
      this.httpServer.on("upgrade", (request, socket, head) => {
        const url = new URL(request.url || "/", `http://127.0.0.1:${this.config.port}`);
        const tokenQuery = url.searchParams.get("token");
        const authHeader = request.headers["authorization"];
        const isAuthed = !this.config.token || tokenQuery === this.config.token || authHeader === `Bearer ${this.config.token}`;
        if (!isAuthed) {
          socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n");
          socket.destroy();
          return;
        }
        this.wss?.handleUpgrade(request, socket, head, (ws) => {
          this.wss?.emit("connection", ws, request);
        });
      });
      this.wss.on("connection", (ws) => {
        ws.send(JSON.stringify({
          type: "init",
          connected: this.geminiSession?.getConnected() || false,
          model: this.config.model,
          voice: this.config.voice,
          usage: this.latestUsage || this.geminiSession?.getUsage() || null,
          cost: this.latestCost || this.geminiSession?.getCost() || null
        }));
        ws.on("message", (message) => {
          try {
            const data = JSON.parse(message.toString());
            if (data.type === "audioInput" && data.pcmBase64 && this.geminiSession) {
              this.geminiSession.sendRealtimeAudio(data.pcmBase64);
            } else if (data.type === "toolResult" && data.callId) {
              this.geminiSession?.sendToolResponse(data.callId, data.output || {});
            } else if (data.type === "proactiveAlert" && data.text) {
              this.geminiSession?.sendProactivePrompt(data.text);
            }
          } catch (err) {
            this.log.debug("ws.message_unparsed", { message: err?.message });
          }
        });
      });
      this.httpServer.listen(this.config.port, "127.0.0.1", () => {
        const address = this.httpServer?.address();
        const actualPort = typeof address === "object" && address ? address.port : this.config.port;
        this.config.port = actualPort;
        resolve(actualPort);
      });
      this.httpServer.on("error", reject);
    });
  }
  /**
   * Poll host session activity while a call or voice window is live.
   *
   * The panel pushes snapshots on a desktop, but a phone has no panel: without
   * this ticker the supervisor would never learn an agent finished or blocked.
   * Polling runs only while something is listening, so an idle service is free.
   */
  startSessionMonitor(intervalMs = 5e3) {
    if (this.sessionMonitorTimer) return;
    this.sessionMonitorTimer = setInterval(() => {
      const hasListener = this.geminiSession?.getConnected() || this.liveServer?.isLinked() || this.clientStandby;
      if (hasListener) void this.pollSessionActivity();
    }, intervalMs);
    this.sessionMonitorTimer.unref?.();
  }
  stopSessionMonitor() {
    if (this.sessionMonitorTimer) {
      clearInterval(this.sessionMonitorTimer);
      this.sessionMonitorTimer = null;
    }
  }
  broadcastWs(msg) {
    if (!this.wss) return;
    const text = JSON.stringify(msg);
    for (const client of this.wss.clients) {
      if (client.readyState === import_websocket.default.OPEN) {
        client.send(text);
      }
    }
  }
  stop() {
    return new Promise((resolve) => {
      this.stopSessionMonitor();
      if (this.standbyTimer) {
        clearTimeout(this.standbyTimer);
        this.standbyTimer = null;
      }
      this.standbyDeadline = null;
      if (this.inactivityTimer) {
        clearTimeout(this.inactivityTimer);
        this.inactivityTimer = null;
      }
      if (this.muteTimer) {
        clearTimeout(this.muteTimer);
        this.muteTimer = null;
      }
      this.compactor.cancelInFlight();
      for (const timer of this.pendingIdleTimers.values()) {
        clearTimeout(timer);
      }
      this.pendingIdleTimers.clear();
      for (const timer of this.pendingPermissionTimers.values()) {
        clearTimeout(timer);
      }
      this.pendingPermissionTimers.clear();
      for (const timer of this.pendingClearAlertTimers.values()) {
        clearTimeout(timer);
      }
      this.pendingClearAlertTimers.clear();
      this.geminiSession?.disconnect();
      if (this.wss) {
        for (const client of this.wss.clients) {
          client.terminate();
        }
        this.wss.close();
        this.wss = null;
      }
      if (this.httpServer) {
        this.httpServer.close(() => resolve());
        this.httpServer = null;
      } else {
        resolve();
      }
    });
  }
};

// service/live-server.ts
import fs7 from "node:fs";
import http2 from "node:http";

// service/live-session.ts
import crypto from "node:crypto";
var LIVE_TOKEN_TTL_MS = 2 * 60 * 60 * 1e3;
var safeEqual = (a, b) => {
  const aBuf = Buffer.from(a, "utf8");
  const bBuf = Buffer.from(b, "utf8");
  if (aBuf.length !== bBuf.length) return false;
  return crypto.timingSafeEqual(aBuf, bBuf);
};
var LiveSessionTokens = class {
  tokens = /* @__PURE__ */ new Map();
  ttlMs;
  now;
  constructor(options = {}) {
    this.ttlMs = options.ttlMs ?? LIVE_TOKEN_TTL_MS;
    this.now = options.now ?? Date.now;
  }
  /**
   * Mint a fresh token. Any previously minted token is dropped: one voice
   * window at a time, so a stale link cannot be used later.
   */
  mint() {
    this.tokens.clear();
    const createdAt = this.now();
    const entry = {
      token: crypto.randomBytes(32).toString("hex"),
      createdAt,
      expiresAt: createdAt + this.ttlMs,
      redeemedAt: null
    };
    this.tokens.set(entry.token, entry);
    return entry;
  }
  find(candidate) {
    if (typeof candidate !== "string" || candidate.length === 0) return null;
    for (const entry of this.tokens.values()) {
      if (safeEqual(entry.token, candidate)) return entry;
    }
    return null;
  }
  /**
   * Validate without consuming. Used for the WebSocket upgrade, which happens
   * after the page itself has already redeemed the token.
   */
  verify(candidate) {
    const entry = this.find(candidate);
    if (!entry) return { ok: false, reason: "unknown" };
    if (this.now() >= entry.expiresAt) {
      this.tokens.delete(entry.token);
      return { ok: false, reason: "expired" };
    }
    return { ok: true };
  }
  /**
   * Validate and mark as redeemed. The page may be fetched only once; a
   * second fetch of the same URL (a shared or leaked link) is refused.
   */
  redeem(candidate) {
    const entry = this.find(candidate);
    if (!entry) return { ok: false, reason: "unknown" };
    if (this.now() >= entry.expiresAt) {
      this.tokens.delete(entry.token);
      return { ok: false, reason: "expired" };
    }
    if (entry.redeemedAt !== null) {
      return { ok: false, reason: "already-redeemed" };
    }
    entry.redeemedAt = this.now();
    return { ok: true };
  }
  revokeAll() {
    this.tokens.clear();
  }
  activeCount() {
    const now = this.now();
    let count = 0;
    for (const entry of this.tokens.values()) {
      if (now < entry.expiresAt) count++;
    }
    return count;
  }
};

// service/silence-wav.ts
function generateSilentWav(durationSeconds = 1) {
  const sampleRate = 8e3;
  const numChannels = 1;
  const bitsPerSample = 16;
  const bytesPerSample = bitsPerSample / 8;
  const numSamples = Math.max(80, Math.round(sampleRate * durationSeconds));
  const dataSize = numSamples * numChannels * bytesPerSample;
  const buffer = Buffer.alloc(44 + dataSize);
  buffer.write("RIFF", 0);
  buffer.writeUInt32LE(36 + dataSize, 4);
  buffer.write("WAVE", 8);
  buffer.write("fmt ", 12);
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(numChannels, 22);
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(sampleRate * numChannels * bytesPerSample, 28);
  buffer.writeUInt16LE(numChannels * bytesPerSample, 32);
  buffer.writeUInt16LE(bitsPerSample, 34);
  buffer.write("data", 36);
  buffer.writeUInt32LE(dataSize, 40);
  return buffer;
}

// service/live-server.ts
var LIVE_CSP = "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self' ws: wss:; manifest-src 'self' data:; img-src 'self' data:; media-src 'self' data: blob:; worker-src 'self' blob:;";
function reclaimStalePort(port) {
  if (process.platform !== "linux" || !port || port <= 0) return false;
  try {
    const hexPort = port.toString(16).toUpperCase().padStart(4, "0");
    let targetInode = null;
    const parseTcp = (filePath) => {
      if (!fs7.existsSync(filePath)) return;
      const lines = fs7.readFileSync(filePath, "utf8").trim().split("\n").slice(1);
      for (const line of lines) {
        const parts = line.trim().split(/\s+/);
        const local = parts[1];
        const state = parts[3];
        if (state === "0A" && local.endsWith(":" + hexPort)) {
          targetInode = parts[9];
          break;
        }
      }
    };
    parseTcp("/proc/net/tcp");
    if (!targetInode) parseTcp("/proc/net/tcp6");
    if (!targetInode) return false;
    let reclaimed = false;
    const pids = fs7.readdirSync("/proc").filter((p) => /^\d+$/.test(p));
    for (const pidStr of pids) {
      if (pidStr === String(process.pid) || pidStr === "1") continue;
      const pid = parseInt(pidStr, 10);
      try {
        const fds = fs7.readdirSync(`/proc/${pid}/fd`);
        for (const fd of fds) {
          try {
            const link = fs7.readlinkSync(`/proc/${pid}/fd/${fd}`);
            if (link === `socket:[${targetInode}]`) {
              const cmdline = fs7.readFileSync(`/proc/${pid}/cmdline`, "utf8");
              if (cmdline.includes("service/main.js") || cmdline.includes("chambervoice") || cmdline.includes("gemini-live")) {
                console.log(`[ChamberVoice Service] Terminating stale instance PID ${pid} holding port ${port}...`);
                process.kill(pid, "SIGTERM");
                setTimeout(() => {
                  try {
                    process.kill(pid, "SIGKILL");
                  } catch {
                    getLogger().debug("port.reclaim_sigkill_missed", { pid, port });
                  }
                }, 200);
                reclaimed = true;
              }
            }
          } catch (err) {
            getLogger().debug("port.reclaim_proc_row_unread", { message: err?.message });
          }
        }
      } catch (outerErr) {
        getLogger().debug("port.reclaim_scan_failed", { message: outerErr?.message });
      }
    }
    return reclaimed;
  } catch {
    return false;
  }
}
var PAGE_PATH = "/live";
var WS_PATH = "/live/ws";
var ChamberVoiceLiveServer = class {
  options;
  server = null;
  wss = null;
  tokens;
  linked = false;
  listening = false;
  boundPort = null;
  heartbeatTimer = null;
  /**
   * True only when the listener actually holds its port.
   *
   * The object exists whether or not the bind succeeded, so callers must ask
   * this before handing out a link. Minting a URL for a port nothing is
   * listening on sends the user to a proxy error instead of the voice window.
   */
  isListening() {
    return this.listening;
  }
  getBoundPort() {
    return this.boundPort;
  }
  constructor(options) {
    this.options = options;
    this.tokens = options.tokens ?? new LiveSessionTokens();
  }
  /** Mint a one-time token and return the path the panel should open. */
  mintSessionPath() {
    const entry = this.tokens.mint();
    return {
      token: entry.token,
      path: `${PAGE_PATH}?token=${encodeURIComponent(entry.token)}`,
      expiresAt: entry.expiresAt
    };
  }
  isLinked() {
    return this.linked;
  }
  /**
   * Push an event to every connected voice window.
   *
   * Playback belongs on the surface that owns the microphone: the browser's
   * echo canceller can only subtract audio played by the same page, so routing
   * Gemini's voice anywhere else feeds the speakers straight back into the mic.
   */
  broadcast(message) {
    if (!this.wss) return;
    const text = JSON.stringify(message);
    for (const client of this.wss.clients) {
      if (client.readyState === import_websocket.default.OPEN) {
        try {
          client.send(text);
        } catch {
        }
      }
    }
  }
  /**
   * End the call: tell the windows to close themselves, then revoke.
   * The notice goes first so the page can shut down cleanly rather than
   * treating the drop as a connection failure.
   */
  /**
   * End the call: tell the windows to close themselves, then drop the links.
   *
   * Tokens are revoked at once rather than on a timer, because a deferred
   * revoke would also invalidate a token minted for the next call if the user
   * reconnects quickly. Only the sockets open at this moment are closed, and
   * they are given a beat to deliver the notice so the page shuts down
   * cleanly instead of reporting a dropped connection.
   */
  endCall() {
    this.broadcast({ type: "callEnded" });
    this.tokens.revokeAll();
    const openNow = this.wss ? Array.from(this.wss.clients) : [];
    setTimeout(() => {
      for (const client of openNow) {
        try {
          client.close(1e3, "session ended");
        } catch {
        }
      }
    }, 150);
  }
  revokeSessions() {
    this.tokens.revokeAll();
    if (this.wss) {
      for (const client of this.wss.clients) {
        try {
          client.close(1e3, "session ended");
        } catch {
        }
      }
    }
  }
  setLinked(next) {
    if (this.linked === next) return;
    this.linked = next;
    this.options.onLinkChange?.(next);
  }
  readJsonBody(req) {
    return new Promise((resolve, reject) => {
      let raw = "";
      req.on("data", (chunk) => {
        raw += chunk;
        if (raw.length > 1e6) {
          req.destroy();
          reject(new Error("Payload too large"));
        }
      });
      req.on("end", () => {
        try {
          resolve(raw ? JSON.parse(raw) : {});
        } catch (err) {
          reject(err);
        }
      });
      req.on("error", reject);
    });
  }
  async handleRequest(req, res) {
    const url = new URL(req.url || "/", "http://localhost");
    if (url.pathname === "/health" && req.method === "GET") {
      const body = JSON.stringify({ status: "ok", surface: "live", linked: this.linked });
      res.writeHead(200, { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body) });
      res.end(body);
      return;
    }
    if (url.pathname === "/live/auth" && req.method === "POST") {
      try {
        const body = await this.readJsonBody(req);
        const password = typeof body?.password === "string" ? body.password : "";
        const valid = await this.options.verifyPassword?.(password);
        if (!valid) {
          res.writeHead(401, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok: false, error: "Invalid password" }));
          return;
        }
        const entry = this.tokens.mint();
        const projects = await this.options.listProjects?.() ?? [];
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: true, token: entry.token, expiresAt: entry.expiresAt, projects }));
        return;
      } catch (err) {
        res.writeHead(400, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: false, error: err?.message || "Bad request" }));
        return;
      }
    }
    if (url.pathname === "/live/projects" && req.method === "GET") {
      const authHeader = req.headers.authorization || "";
      const token2 = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : url.searchParams.get("token") || "";
      const authOk = token2 ? this.tokens.verify(token2).ok : false;
      if (!authOk) {
        res.writeHead(401, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: false, error: "Unauthorized" }));
        return;
      }
      const projects = await this.options.listProjects?.() ?? [];
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true, projects }));
      return;
    }
    if (url.pathname === "/live/tasks" && req.method === "GET") {
      const authHeader = req.headers.authorization || "";
      const token2 = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : url.searchParams.get("token") || "";
      const authOk = token2 ? this.tokens.verify(token2).ok : false;
      if (!authOk) {
        res.writeHead(401, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: false, error: "Unauthorized" }));
        return;
      }
      const tasksResult = await this.options.listTasks?.() ?? { enabled: false, tasks: [] };
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(tasksResult));
      return;
    }
    if (url.pathname === "/live/session/start" && req.method === "POST") {
      try {
        const body = await this.readJsonBody(req);
        const authHeader = req.headers.authorization || "";
        const token2 = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : body?.token || "";
        let authOk = token2 ? this.tokens.verify(token2).ok : false;
        if (!authOk && typeof body?.password === "string") {
          authOk = Boolean(await this.options.verifyPassword?.(body.password));
        }
        if (!authOk) {
          res.writeHead(401, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok: false, error: "Unauthorized" }));
          return;
        }
        if (body?.projectId && typeof body.projectId === "string") {
          await this.options.onSelectProject?.(body.projectId);
        }
        await this.options.onStartCall?.(body?.projectId);
        const entry = this.tokens.mint();
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: true, token: entry.token, expiresAt: entry.expiresAt }));
        return;
      } catch (err) {
        res.writeHead(400, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: false, error: err?.message || "Bad request" }));
        return;
      }
    }
    if (url.pathname === "/live/worklet.js" && req.method === "GET") {
      const code = readLiveWorklet();
      res.writeHead(200, {
        "Content-Type": "application/javascript; charset=utf-8",
        "Cache-Control": "public, max-age=3600",
        "X-Content-Type-Options": "nosniff",
        "Access-Control-Allow-Origin": "*"
      });
      res.end(code);
      return;
    }
    if (url.pathname === "/live/styles.css" && req.method === "GET") {
      const css = readLiveStyles();
      res.writeHead(200, {
        "Content-Type": "text/css; charset=utf-8",
        "Cache-Control": "no-cache",
        "X-Content-Type-Options": "nosniff"
      });
      res.end(css);
      return;
    }
    if (url.pathname === "/live/main.js" && req.method === "GET") {
      const code = readLiveScript();
      res.writeHead(200, {
        "Content-Type": "application/javascript; charset=utf-8",
        "Cache-Control": "no-cache",
        "X-Content-Type-Options": "nosniff"
      });
      res.end(code);
      return;
    }
    if (url.pathname === "/live/silence.wav" && req.method === "GET") {
      const wav = generateSilentWav(1);
      res.writeHead(200, {
        "Content-Type": "audio/wav",
        "Content-Length": wav.length,
        "Cache-Control": "public, max-age=86400",
        "Access-Control-Allow-Origin": "*"
      });
      res.end(wav);
      return;
    }
    if (url.pathname !== PAGE_PATH || req.method !== "GET") {
      res.writeHead(404, { "Content-Type": "text/plain" });
      res.end("Not found");
      return;
    }
    const token = url.searchParams.get("token") || "";
    const result = this.tokens.redeem(token);
    if (!result.ok) {
      const html2 = renderLivePage({
        token: "",
        wsPath: WS_PATH,
        needsAuth: true
      });
      res.writeHead(403, {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
        "Referrer-Policy": "no-referrer",
        "Content-Security-Policy": LIVE_CSP
      });
      res.end(html2);
      return;
    }
    const html = renderLivePage({
      token,
      wsPath: WS_PATH
    });
    res.writeHead(200, {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
      // This page must keep a real origin to hold the microphone permission,
      // so it carries no sandbox directive. It loads no third-party code.
      "Content-Security-Policy": LIVE_CSP
    });
    res.end(html);
  }
  start() {
    return new Promise((resolve, reject) => {
      this.server = http2.createServer((req, res) => this.handleRequest(req, res));
      this.wss = new import_websocket_server.default({ noServer: true });
      this.wss.on("connection", (socket) => {
        if (this.wss) {
          for (const other of this.wss.clients) {
            if (other !== socket && (other.readyState === import_websocket.default.OPEN || other.readyState === import_websocket.default.CONNECTING)) {
              try {
                other.close(1e3, "superseded by new voice connection");
              } catch (err) {
                getLogger().warn("live.superseded_close_failed", { message: err?.message });
              }
            }
          }
        }
        this.setLinked(true);
        try {
          socket.send(JSON.stringify({
            type: "ready",
            ...this.options.buildHello?.() ?? {}
          }));
        } catch {
        }
        socket.on("message", (raw, isBinary) => {
          if (isBinary) return;
          let message;
          try {
            message = JSON.parse(raw.toString("utf8"));
          } catch {
            return;
          }
          if (!message || typeof message !== "object") return;
          if (message.type === "heartbeat" || message.type === "ping") {
            try {
              socket.send(JSON.stringify({ type: "heartbeat" }));
            } catch (err) {
            }
            return;
          }
          if (message.type === "audioInput" && typeof message.pcmBase64 === "string") {
            this.options.onAudioChunk(message.pcmBase64);
            return;
          }
          if (message.type === "control" && typeof message.action === "string") {
            const payload = message.payload && typeof message.payload === "object" ? message.payload : {};
            this.options.onControl?.(message.action, payload);
          }
        });
        socket.on("close", () => {
          const stillOpen = this.wss ? Array.from(this.wss.clients).some((client) => client.readyState === import_websocket.default.OPEN) : false;
          if (!stillOpen) this.setLinked(false);
        });
        socket.on("error", () => {
        });
      });
      this.server.on("upgrade", (req, socket, head) => {
        const url = new URL(req.url || "/", "http://localhost");
        if (url.pathname !== WS_PATH) {
          socket.destroy();
          return;
        }
        const result = this.tokens.verify(url.searchParams.get("token") || "");
        if (!result.ok) {
          socket.write("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n");
          socket.destroy();
          return;
        }
        this.wss?.handleUpgrade(req, socket, head, (ws) => {
          this.wss?.emit("connection", ws, req);
        });
      });
      const onStartupError = (err) => {
        this.listening = false;
        reject(err);
      };
      this.server.on("error", onStartupError);
      this.server.listen(this.options.port, this.options.host ?? "0.0.0.0", () => {
        const address = this.server?.address();
        const actual = typeof address === "object" && address ? address.port : this.options.port;
        this.listening = true;
        this.boundPort = actual;
        if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
        this.heartbeatTimer = setInterval(() => {
          if (this.wss) {
            for (const client of this.wss.clients) {
              if (client.readyState === import_websocket.default.OPEN) {
                try {
                  client.send(JSON.stringify({ type: "heartbeat" }));
                } catch {
                }
              }
            }
          }
        }, 2e4);
        this.heartbeatTimer.unref?.();
        this.server?.off("error", onStartupError);
        this.server?.on("error", () => {
          this.listening = false;
        });
        this.server?.on("close", () => {
          this.listening = false;
        });
        resolve(actual);
      });
    });
  }
  /**
   * Keep trying to take the port.
   *
   * A previous process can still hold it for a moment during a restart, and a
   * listener that lost that race stayed down until the next restart, sending
   * the user to a proxy error with no way back. Retrying recovers on its own.
   */
  async startWithRetry(options = {}) {
    const attempts = options.attempts ?? 12;
    const delayMs = options.delayMs ?? 5e3;
    for (let attempt = 1; attempt <= attempts; attempt++) {
      try {
        if (this.options.port > 0) {
          reclaimStalePort(this.options.port);
        }
        return await this.start();
      } catch (err) {
        const code = err?.code;
        await this.discardServer();
        if (code === "EADDRINUSE" && this.options.port > 0) {
          reclaimStalePort(this.options.port);
        }
        if (attempt === attempts) {
          throw err;
        }
        console.error(
          `[ChamberVoice Service] Voice listener could not take port ${this.options.port} (${code || "error"}). Retry ${attempt} of ${attempts - 1} in ${Math.round(delayMs / 1e3)}s.`
        );
        await new Promise((resolve) => setTimeout(resolve, delayMs));
      }
    }
    return null;
  }
  /** Drop a half-built server so the next attempt starts clean. */
  discardServer() {
    return new Promise((resolve) => {
      this.listening = false;
      if (this.heartbeatTimer) {
        clearInterval(this.heartbeatTimer);
        this.heartbeatTimer = null;
      }
      if (this.wss) {
        try {
          this.wss.close();
        } catch {
        }
        this.wss = null;
      }
      if (this.server) {
        const server = this.server;
        this.server = null;
        server.removeAllListeners();
        try {
          server.close(() => resolve());
        } catch {
          resolve();
        }
        return;
      }
      resolve();
    });
  }
  stop() {
    return new Promise((resolve) => {
      this.tokens.revokeAll();
      if (this.heartbeatTimer) {
        clearInterval(this.heartbeatTimer);
        this.heartbeatTimer = null;
      }
      if (this.wss) {
        for (const client of this.wss.clients) client.terminate();
        this.wss.close();
        this.wss = null;
      }
      if (this.server) {
        this.server.close(() => resolve());
        this.server = null;
      } else {
        resolve();
      }
    });
  }
};

// shared/transcript-export.ts
function formatTranscriptForClipboard(messages) {
  if (!Array.isArray(messages)) return "";
  return messages.filter((m) => m && typeof m.text === "string" && m.text.trim().length > 0).map((m) => {
    const trimmedText = m.text.trim();
    const timePrefix = m.time && m.time.trim() ? `[${m.time.trim()}] ` : "";
    if (m.role === "tool" || trimmedText.startsWith("[")) {
      return `${timePrefix}${trimmedText}`;
    }
    const role = m.role || "";
    let speaker = role;
    if (role === "user") speaker = "User";
    else if (role === "model") speaker = "ChamberVoice";
    return speaker ? `${timePrefix}${speaker}: ${trimmedText}` : `${timePrefix}${trimmedText}`;
  }).join("\n\n");
}

// service/main.ts
async function main() {
  const config = loadInitialConfig();
  console.log(`[ChamberVoice Service] Booting on port ${config.port}...`);
  const geminiSession = new GeminiLiveSession({
    apiKey: config.geminiApiKey || "",
    model: config.model,
    voice: config.voice,
    systemPrompt: config.systemPromptContext,
    taskboardEnabled: config.taskboardEnabled,
    thinkingEnabled: config.thinkingEnabled,
    thinkingBudget: config.thinkingBudget
  });
  const server = new ChamberVoiceServer(config);
  server.setGeminiSession(geminiSession);
  const liveServer = new ChamberVoiceLiveServer({
    port: config.livePort,
    onAudioChunk: (chunk) => server.handleLiveAudioChunk(chunk),
    onLinkChange: (linked) => server.handleLiveLinkChange(linked),
    onControl: (action, payload) => server.handleLiveControl(action, payload),
    buildHello: () => server.buildLiveHello(),
    verifyPassword: async (pwd) => server.verifyHostPassword(pwd),
    listProjects: async () => server.listProjects(),
    listTasks: async () => server.listTasks(),
    onSelectProject: async (projectId) => server.selectProject(projectId),
    onStartCall: async (projectId) => server.startCallFromLive(projectId)
  });
  server.setLiveServer(liveServer);
  try {
    const boundPort = await server.start();
    server.startSessionMonitor();
    console.log(`[ChamberVoice Service] Ready and listening on 127.0.0.1:${boundPort}`);
    reclaimStalePort(config.livePort);
    void liveServer.startWithRetry().then((livePort) => {
      console.log(`[ChamberVoice Service] Voice window listener on 0.0.0.0:${livePort}`);
      if (config.livePublicOrigin) {
        console.log(`[ChamberVoice Service] Voice window origin: ${config.livePublicOrigin}/live`);
      } else {
        console.log("[ChamberVoice Service] No public voice origin configured. Set live_origin in extension storage to enable the microphone window.");
      }
    }).catch((liveErr) => {
      console.error("[ChamberVoice Service] Voice listener gave up on the port:", liveErr?.message || liveErr);
    });
    if (config.geminiApiKey) {
      console.log(`[ChamberVoice Service] Gemini API key found. Idle until the panel requests a connection (${config.model}).`);
    } else {
      console.log("[ChamberVoice Service] Waiting for Gemini API key configuration from panel...");
    }
  } catch (err) {
    console.error("[ChamberVoice Service] Fatal error starting server:", err);
    process.exit(1);
  }
  const liveSessionTicker = setInterval(() => {
    if (liveServer.isLinked()) {
      server.pushSessionsToLive();
    }
  }, 3e4);
  const shutdown = async (signal) => {
    clearInterval(liveSessionTicker);
    console.log(`[ChamberVoice Service] Received ${signal}, shutting down gracefully...`);
    await liveServer.stop();
    await server.stop();
    process.exit(0);
  };
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
  process.on("SIGINT", () => void shutdown("SIGINT"));
}
if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err) => {
    console.error("[ChamberVoice Service] Uncaught error in main:", err);
    process.exit(1);
  });
}
export {
  ChamberVoiceLiveServer,
  ChamberVoiceLogger,
  ChamberVoiceServer,
  ConversationCompactor,
  DEFAULT_GEMINI_MODEL,
  DEFAULT_LIVE_PORT,
  DEFAULT_MODEL_PRICING,
  GeminiLiveSession,
  HostClient,
  HostClientError,
  LIVE_PAGE_VERSION,
  LIVE_TOKEN_TTL_MS,
  LOG_MAX_BYTES,
  LOG_MAX_FILES,
  LiveCostTracker,
  LiveSessionTokens,
  PRICING_SCHEDULE,
  REDACTED,
  ROSTER_LIMIT,
  SessionReader,
  TASKBOARD_TOOL_DECLARATION,
  TOOL_DECLARATIONS,
  TaskboardManager,
  TaskboardReader,
  ToolExecutor,
  TranscriptLog,
  UI_ACTIONS,
  buildLiveSystemPrompt,
  buildRoster,
  buildStartSessionRequest,
  calculateLiveSessionCost,
  formatDurationHuman,
  formatLastActive,
  formatRelativeTime,
  formatRunningSince,
  formatTranscriptForClipboard,
  formatUsd,
  generateSilentWav,
  getLogger,
  getToolDeclarations,
  isTaskboardInstalled,
  loadInitialConfig,
  migrateLegacyGuestStorage,
  modelDisplayName,
  normalizeGeminiModel,
  readLiveMarkup,
  readLiveScript,
  readLiveStyles,
  readLiveWorklet,
  renderLivePage,
  renderRosterForPrompt,
  renderWebManifest,
  resolveDataDir,
  resolveGeminiApiKey,
  resolveHostOrigin,
  resolveHostPassword,
  resolveLivePort,
  resolveLivePublicOrigin,
  resolvePricing,
  resolveProjectDirectory,
  rosterEntryForTool,
  sanitizeBranchName,
  sanitizeLogValue,
  searchRoster,
  setLogger,
  synthesizeSessionPrompt,
  worktreeLabel
};
