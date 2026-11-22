"use strict";
(() => {
  // node_modules/@openchamber/sdk/dist/api-version.js
  var OPENCHAMBER_SDK_CHANNEL = "openchamber.sdk";
  var OPENCHAMBER_SDK_API_VERSION = 1;

  // node_modules/@openchamber/sdk/dist/scrollbar-style.js
  var GUEST_SCROLLING_ATTRIBUTE = "data-oc-scrolling";
  var GUEST_SCROLLBAR_CSS = `
:root {
  /* Quiet at rest like the app's own thumbs; hover gives a clear grab target. */
  --oc-scrollbar-thumb: color-mix(in srgb, var(--oc-muted, currentColor) 18%, transparent);
  --oc-scrollbar-thumb-hover: color-mix(in srgb, var(--oc-muted, currentColor) 36%, transparent);
  scrollbar-gutter: stable;
}
* {
  scrollbar-width: thin;
  scrollbar-color: transparent transparent;
}
:hover, [${GUEST_SCROLLING_ATTRIBUTE}] {
  scrollbar-color: var(--oc-scrollbar-thumb) transparent;
}
/* Chromium's standard scrollbar properties otherwise override its pseudo-elements. */
@supports selector(::-webkit-scrollbar) {
  *, :hover, [${GUEST_SCROLLING_ATTRIBUTE}] { scrollbar-width: auto; scrollbar-color: auto; }
  ::-webkit-scrollbar { width: 6px; height: 6px; background: transparent; }
  ::-webkit-scrollbar-track { background: transparent; }
  ::-webkit-scrollbar-thumb {
    background: transparent;
    border-radius: 999px;
    min-width: 24px;
    min-height: 24px;
  }
  :hover::-webkit-scrollbar-thumb, [${GUEST_SCROLLING_ATTRIBUTE}]::-webkit-scrollbar-thumb { background: var(--oc-scrollbar-thumb); }
  ::-webkit-scrollbar-thumb:hover { background: var(--oc-scrollbar-thumb-hover); }
  ::-webkit-scrollbar-corner { background: transparent; }
  ::-webkit-scrollbar-button { display: none; width: 0; height: 0; }
}
@media (forced-colors: active) {
  *, :hover, [${GUEST_SCROLLING_ATTRIBUTE}] { scrollbar-color: auto; }
  ::-webkit-scrollbar-thumb, ::-webkit-scrollbar-thumb:hover { background: CanvasText; }
}
`;
  function installGuestScrollbarActivity(doc) {
    const root = doc.documentElement;
    if (root.hasAttribute("data-oc-scrollbar-activity"))
      return;
    root.setAttribute("data-oc-scrollbar-activity", "");
    const timers = /* @__PURE__ */ new WeakMap();
    doc.addEventListener("scroll", (event) => {
      const target = event.target === doc ? root : event.target;
      if (!(target instanceof Element))
        return;
      if (!target.hasAttribute("data-oc-scrolling"))
        target.setAttribute("data-oc-scrolling", "");
      const pending = timers.get(target);
      if (pending !== void 0)
        clearTimeout(pending);
      timers.set(target, setTimeout(() => {
        timers.delete(target);
        target.removeAttribute("data-oc-scrolling");
      }, 1e3));
    }, { capture: true, passive: true });
  }
  var GUEST_SCROLLBAR_SCRIPT = `(${installGuestScrollbarActivity.toString()})(document);`;

  // node_modules/@openchamber/sdk/dist/workspace.js
  var GUEST_STORAGE_KEY_MAX = 128;
  var GUEST_STORAGE_VALUE_BYTES = 65536;

  // node_modules/@openchamber/sdk/dist/shells.js
  var GUEST_SHELL_ID_MAX = 128;
  var GUEST_SHELL_OUTPUT_TAIL_MAX = 65536;

  // node_modules/@openchamber/sdk/dist/microphone.js
  var GUEST_MICROPHONE_SAMPLE_RATE_MIN = 8e3;
  var GUEST_MICROPHONE_SAMPLE_RATE_MAX = 192e3;
  var GUEST_MICROPHONE_OPEN_TIMEOUT_MS = 12e4;
  var createSampleQueue = (capacity) => {
    const chunks = [];
    let offset = 0;
    let queued = 0;
    return {
      push: (samples) => {
        chunks.push(samples);
        queued += samples.length;
        while (queued - offset > capacity && chunks.length > 1) {
          const dropped = chunks.shift();
          queued -= dropped?.length ?? 0;
          offset = 0;
        }
      },
      /** Fills `out` from the queue and pads the rest with silence. */
      pull: (out) => {
        let written = 0;
        while (written < out.length && chunks.length > 0) {
          const head = chunks[0];
          const count = Math.min(out.length - written, head.length - offset);
          out.set(head.subarray(offset, offset + count), written);
          written += count;
          offset += count;
          if (offset >= head.length) {
            chunks.shift();
            queued -= head.length;
            offset = 0;
          }
        }
        out.fill(0, written);
      },
      clear: () => {
        chunks.length = 0;
        offset = 0;
        queued = 0;
      },
      get size() {
        return queued - offset;
      }
    };
  };

  // node_modules/@openchamber/sdk/dist/status-controls.js
  var GUEST_STATUS_CONTROLS_MAX = 4;
  var GUEST_STATUS_CONTROL_ID = /^[a-z][a-z0-9-]{0,39}$/;
  var GUEST_STATUS_CONTROL_LABEL_MAX = 60;
  var GUEST_STATUS_CONTROL_OPTIONS_MAX = 16;
  var GUEST_STATUS_CONTROL_VALUE_MAX = 80;
  var isControlObject = (value) => Object(value) === value && !Array.isArray(value);
  var hasOnlyKeys = (value, keys) => Object.keys(value).every((key) => keys.includes(key));
  var isLabel = (value) => String(value) === value && value.length >= 1 && value.length <= GUEST_STATUS_CONTROL_LABEL_MAX;
  var isValue = (value) => String(value) === value && value.length >= 1 && value.length <= GUEST_STATUS_CONTROL_VALUE_MAX;
  var isGuestStatusControls = (controls) => {
    if (!Array.isArray(controls) || controls.length > GUEST_STATUS_CONTROLS_MAX)
      return false;
    const ids = /* @__PURE__ */ new Set();
    for (const control of controls) {
      if (!isControlObject(control) || !GUEST_STATUS_CONTROL_ID.test(control.id) || !isLabel(control.label))
        return false;
      if (control.disabled !== void 0 && control.disabled !== true && control.disabled !== false)
        return false;
      if (ids.has(control.id))
        return false;
      ids.add(control.id);
      if (control.kind === "button") {
        if (!hasOnlyKeys(control, ["kind", "id", "label", "disabled"]))
          return false;
        continue;
      }
      if (control.kind !== "select" || !hasOnlyKeys(control, ["kind", "id", "label", "value", "options", "disabled"]))
        return false;
      if (!isValue(control.value) || !Array.isArray(control.options) || control.options.length < 1 || control.options.length > GUEST_STATUS_CONTROL_OPTIONS_MAX)
        return false;
      const values = /* @__PURE__ */ new Set();
      for (const option of control.options) {
        if (!isControlObject(option) || !hasOnlyKeys(option, ["value", "label"]) || !isValue(option.value) || !isLabel(option.label) || values.has(option.value))
          return false;
        values.add(option.value);
      }
      if (!values.has(control.value))
        return false;
    }
    return true;
  };

  // node_modules/@openchamber/sdk/dist/manifest.js
  var GUEST_PROVIDER_LOGO_BYTES_MAX = 1024 * 1024;
  var TRACKER_URL_TOKENS = ["{id}", "{segment}", "{segments+}"];
  var TRACKER_URL_TOKEN_SET = new Set(TRACKER_URL_TOKENS);

  // node_modules/@openchamber/sdk/dist/session-events.js
  var GUEST_SESSION_EVENT_TYPES = [
    "turn-finished",
    "turn-failed",
    "permission-asked",
    "question-asked",
    "turn-started",
    "session-created",
    "session-archived",
    "session-deleted"
  ];
  var SESSION_EVENTS_IDLE_MS = 10 * 6e4;
  var EVENT_TYPES = new Set(GUEST_SESSION_EVENT_TYPES);

  // node_modules/@openchamber/sdk/dist/service-host.js
  var SERVICE_SCHEDULE_IDLE_MS = 10 * 6e4;
  var MENTIONS_IDLE_MS = 10 * 6e4;

  // node_modules/@openchamber/sdk/dist/file-editor.js
  var GUEST_FILE_EDITOR_CONTENT_MAX = 2e7;
  var GUEST_FILE_EDITOR_VERSION_MAX = 256;
  var fileEditorPayloadSize = (value) => "bytes" in value ? value.bytes.byteLength : value.content.length;
  var sameFileEditorDocument = (left, right) => {
    if (left.path !== right.path || left.readOnly !== right.readOnly)
      return false;
    if (left.encoding === "text" || right.encoding === "text") {
      return left.encoding === "text" && right.encoding === "text" && left.content === right.content;
    }
    if (left.bytes.byteLength !== right.bytes.byteLength)
      return false;
    for (let index = 0; index < left.bytes.byteLength; index += 1) {
      if (left.bytes[index] !== right.bytes[index])
        return false;
    }
    return true;
  };

  // node_modules/@openchamber/sdk/dist/popover.js
  var GUEST_POPOVER_ID = /^[A-Za-z0-9_-]{1,80}$/;
  var GUEST_POPOVER_COORDINATE_MAX = 1e5;
  var GUEST_POPOVER_WIDTH_MIN = 160;
  var GUEST_POPOVER_WIDTH_MAX = 640;
  var GUEST_POPOVER_HEIGHT_MIN = 48;
  var GUEST_POPOVER_HEIGHT_MAX = 480;
  var GUEST_POPOVER_DATA_MAX = 16e3;
  var GUEST_POPOVER_DATA_DEPTH_MAX = 32;
  var GUEST_POPOVER_SIDES = ["left", "right", "top", "bottom"];
  var hasBoundedJsonTree = (value, depth = 0, budget = { remaining: GUEST_POPOVER_DATA_MAX }) => {
    if (--budget.remaining < 0 || depth >= GUEST_POPOVER_DATA_DEPTH_MAX)
      return false;
    if (value === null)
      return true;
    const children = Array.isArray(value) ? value : Object(value) === value ? Object.values(value) : [];
    for (const item of children) {
      if (!hasBoundedJsonTree(item, depth + 1, budget))
        return false;
    }
    return true;
  };
  var isFiniteJson = (value) => {
    if (value === null || value === true || value === false)
      return true;
    if (Array.isArray(value))
      return Object.keys(value).every((key) => /^(0|[1-9]\d*)$/.test(key) && Number(key) < value.length) && value.every(isFiniteJson);
    if (Object(value) === value) {
      const prototype = Object.getPrototypeOf(value);
      return (prototype === null || prototype === Object.prototype) && Object.values(value).every(isFiniteJson);
    }
    return String(value) === value || Number.isFinite(value);
  };
  var isGuestPopoverRequest = (request) => {
    try {
      if (String(request.id) !== request.id || !GUEST_POPOVER_ID.test(request.id) || !Number.isFinite(request.anchor.x) || Math.abs(request.anchor.x) > GUEST_POPOVER_COORDINATE_MAX || !Number.isFinite(request.anchor.y) || Math.abs(request.anchor.y) > GUEST_POPOVER_COORDINATE_MAX || !Number.isFinite(request.anchor.width) || !Number.isFinite(request.anchor.height) || request.anchor.width <= 0 || request.anchor.height <= 0 || request.anchor.width > GUEST_POPOVER_COORDINATE_MAX || request.anchor.height > GUEST_POPOVER_COORDINATE_MAX || !Number.isInteger(request.width) || request.width < GUEST_POPOVER_WIDTH_MIN || request.width > GUEST_POPOVER_WIDTH_MAX || !Number.isInteger(request.height) || request.height < GUEST_POPOVER_HEIGHT_MIN || request.height > GUEST_POPOVER_HEIGHT_MAX || request.side !== void 0 && !GUEST_POPOVER_SIDES.includes(request.side) || request.focus !== void 0 && request.focus !== true && request.focus !== false || !hasBoundedJsonTree(request.data) || !isFiniteJson(request.data))
        return false;
      return JSON.stringify(request.data).length <= GUEST_POPOVER_DATA_MAX;
    } catch {
      return false;
    }
  };

  // node_modules/@openchamber/sdk/dist/contract.js
  var GUEST_BLOCK_ANSWER_MAX = 2e3;
  var GUEST_FILE_STAT_KINDS = ["file", "directory", "other", "missing"];
  var isStartSessionResult = (value) => Boolean(value && "sessionId" in value);
  var isPromptResult = (value) => Boolean(value && "sent" in value && !("sessionId" in value));
  var GUEST_COMMIT_SHA = /^[0-9a-f]{7,64}$/i;
  var isGuestCommitSha = (value) => GUEST_COMMIT_SHA.test(value);
  var GUEST_TOAST_MAX = 500;
  var GUEST_CLIPBOARD_TEXT_MAX = 32e3;
  var GUEST_COMPOSE_TEXT_MAX = 16e3;
  var GUEST_ATTACH_ID_MAX = 128;
  var GUEST_ATTACH_TITLE_MAX = 200;
  var GUEST_ATTACH_URL_MAX = 2e3;
  var GUEST_ATTACH_TEXT_MAX = 16e3;
  var GUEST_ATTACH_AUTHOR_MAX = 80;
  var GUEST_ATTACH_BRANCH_MAX = 200;
  var GUEST_ATTACH_DATA_MAX = 16e3;
  var GUEST_REQUEST_PATH_MAX = 2e3;
  var GUEST_REQUEST_TIMEOUT_MS = 2e4;
  var GUEST_FILE_PATH_MAX = 1024;
  var GUEST_FILE_CONTENT_MAX = 2e6;
  var GUEST_GENERATE_PROMPT_MAX = 64e3;
  var GUEST_GENERATE_SYSTEM_MAX = 8e3;
  var GUEST_GENERATE_OUTPUT_TOKENS_MAX = 4e3;
  var GUEST_GENERATE_TIMEOUT_MS = 96e4;
  var GUEST_GENERATE_LATE_KEEP_MS = 60 * 6e4;
  var GUEST_BADGE_MAX = 999;
  var GUEST_FRAME_HEIGHT_MAX = 1e4;
  var GUEST_RESOLVE_ERROR_MAX = 500;
  var HOST_REQUEST_ERROR_CODES = [
    "HOST_UNAVAILABLE",
    "HOST_TIMEOUT",
    "HOST_REJECTED",
    "DISCONNECTED",
    "DISABLED",
    "BAD_PATH",
    "NO_INTEGRATION",
    "NO_SERVICE",
    "SERVICE_FAILED",
    "REQUEST_FAILED",
    "RESPONSE_TOO_LARGE",
    "NO_SESSION",
    "SESSION_BUSY",
    "NOT_GRANTED",
    "NO_DIRECTORY",
    "NOT_FOUND",
    "FILE_TOO_LARGE",
    "DENIED",
    "NO_MODEL",
    "MODEL_FAILED",
    "UNSUPPORTED"
  ];
  var SERVICE_STATUS_VALUES = ["stopped", "starting", "ready", "failed"];
  var hostRequestErrorCodeSet = new Set(HOST_REQUEST_ERROR_CODES);
  var isHostRequestErrorCode = (value) => hostRequestErrorCodeSet.has(value);
  var resolveHostRequestErrorCode = (value) => value && isHostRequestErrorCode(value) ? value : "HOST_REJECTED";
  var isJsonValue = (value) => {
    if (value === void 0)
      return false;
    if (value === null || value === true || value === false)
      return true;
    if (String(value) === value)
      return true;
    if (Number(value) === value)
      return Number.isFinite(value);
    if (Array.isArray(value))
      return value.every(isJsonValue);
    if (Object(value) === value)
      return Object.values(value).every(isJsonValue);
    return false;
  };
  var isAttachData = (value) => isJsonValue(value) && JSON.stringify(value).length <= GUEST_ATTACH_DATA_MAX;
  var clampBranch = (value) => value?.trim().slice(0, GUEST_ATTACH_BRANCH_MAX) ?? "";
  var clampAttachRequest = (request) => {
    const id = request.id.trim().slice(0, GUEST_ATTACH_ID_MAX);
    const title = request.title.trim().slice(0, GUEST_ATTACH_TITLE_MAX);
    const url = request.url.trim().slice(0, GUEST_ATTACH_URL_MAX);
    const text = request.text?.trim().slice(0, GUEST_ATTACH_TEXT_MAX);
    const author = request.author?.trim().slice(0, GUEST_ATTACH_AUTHOR_MAX);
    const kind = request.kind === "pull" ? "pull" : "issue";
    const next = {
      providerId: request.providerId.trim(),
      id,
      title: title || id,
      url,
      kind
    };
    if (text) {
      next.text = text;
    }
    if (author) {
      next.author = author;
    }
    if (kind === "pull") {
      const head = clampBranch(request.branches?.head);
      const base = clampBranch(request.branches?.base);
      if (head && base) {
        next.branches = { head, base };
      }
    }
    if (isAttachData(request.data)) {
      next.data = request.data;
    }
    return next;
  };
  var clampStartSessionRequest = (request) => {
    const next = clampAttachRequest(request);
    if (request.projectId)
      next.projectId = request.projectId;
    if (request.navigation)
      next.navigation = request.navigation;
    if (request.worktree) {
      next.worktree = request.worktree;
    }
    return next;
  };
  var clampPromptRequest = (request) => {
    const next = {
      text: request.text.trim().slice(0, GUEST_COMPOSE_TEXT_MAX)
    };
    if (request.send) {
      next.send = true;
    }
    return next;
  };
  var clampBadgeCount = (count) => {
    if (count === null || !Number.isFinite(count))
      return null;
    return Math.min(GUEST_BADGE_MAX, Math.max(0, Math.round(count)));
  };
  var clampFrameHeight = (height) => {
    if (!Number.isFinite(height))
      return 0;
    return Math.min(GUEST_FRAME_HEIGHT_MAX, Math.max(0, Math.ceil(height)));
  };
  var isGuestFilePath = (value) => value.length > 0 && value.length <= GUEST_FILE_PATH_MAX && !value.includes("\0") && !value.includes("\\");
  var isGuestRequestPath = (value) => {
    if (!value.startsWith("/") || value.includes("\0") || value.includes("\\") || value.includes("://")) {
      return false;
    }
    if (value.length > GUEST_REQUEST_PATH_MAX) {
      return false;
    }
    const segments = value.split("/");
    return !segments.some((segment) => segment === "." || segment === "..");
  };
  var serviceStatusSet = new Set(SERVICE_STATUS_VALUES);
  var isServiceStatusResult = (value) => Boolean(value && "status" in value && serviceStatusSet.has(String(value.status)) && !("body" in value));
  var isGuestRequestResult = (value) => Boolean(value && "status" in value && "body" in value && Number.isInteger(value.status));
  var isFileReadResult = (value) => Boolean(value && "content" in value && String(value.content) === value.content);
  var isFileWriteResult = (value) => Boolean(value && "written" in value && value.written === true);
  var isFileListResult = (value) => Boolean(value && "entries" in value && Array.isArray(value.entries));
  var fileStatKindSet = new Set(GUEST_FILE_STAT_KINDS);
  var isFileStatResult = (value) => Boolean(value && "kind" in value && "size" in value && fileStatKindSet.has(String(value.kind)) && Number.isFinite(value.size));
  var isGenerateResult = (value) => Boolean(value && "text" in value && String(value.text) === value.text && !("status" in value));
  var HOST_PUSH_TYPES = /* @__PURE__ */ new Set([
    "workspace",
    "shells",
    "ready",
    "directory",
    "session",
    "connection",
    "settings",
    "session-lifecycle",
    "item",
    "resolve",
    "action",
    "service-event",
    "status-control-event",
    "popover-closed",
    "file-open",
    "file-snapshot",
    "file-saved",
    "generate-late",
    "microphone-audio",
    "microphone-ended"
  ]);
  var asWireRecord = (data) => Object(data) === data ? data : null;
  var isNonEmptyString = (value) => String(value) === value && value.length > 0;
  var readResultMessage = (wire) => {
    if (!isNonEmptyString(wire.id))
      return null;
    if (wire.ok === true) {
      const message = {
        channel: OPENCHAMBER_SDK_CHANNEL,
        v: OPENCHAMBER_SDK_API_VERSION,
        type: "result",
        id: wire.id,
        ok: true
      };
      if (Object(wire.payload) === wire.payload) {
        message.payload = wire.payload;
      }
      return message;
    }
    if (wire.ok === false && isNonEmptyString(wire.error)) {
      return {
        channel: OPENCHAMBER_SDK_CHANNEL,
        v: OPENCHAMBER_SDK_API_VERSION,
        type: "result",
        id: wire.id,
        ok: false,
        error: wire.error,
        code: resolveHostRequestErrorCode(isNonEmptyString(wire.code) ? wire.code : void 0)
      };
    }
    return null;
  };
  var readHostMessage = (data) => {
    const wire = asWireRecord(data);
    if (!wire || wire.channel !== OPENCHAMBER_SDK_CHANNEL || wire.v !== OPENCHAMBER_SDK_API_VERSION)
      return null;
    if (wire.type === "result")
      return readResultMessage(wire);
    if (!HOST_PUSH_TYPES.has(String(wire.type)) || Object(wire.payload) !== wire.payload)
      return null;
    return wire;
  };

  // node_modules/@openchamber/sdk/dist/host.js
  var isKeyEvent = (event) => "key" in event && "metaKey" in event && "ctrlKey" in event;
  var isSaveShortcut = (event) => (event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "s";
  var HostRequestError = class extends Error {
    code;
    constructor(code, message) {
      super(message);
      this.name = "HostRequestError";
      this.code = code;
    }
  };
  var rejectBadPath = () => Promise.reject(new HostRequestError("BAD_PATH", 'Request path must start with "/" and stay on the declared origin.'));
  var rejectBadFilePath = () => Promise.reject(new HostRequestError("BAD_PATH", `File path must be 1 to ${GUEST_FILE_PATH_MAX} characters without NUL or backslash.`));
  var deviceStorageScope = (options) => {
    if (options === void 0)
      return void 0;
    if (Object(options) !== options || Array.isArray(options) || options.scope !== void 0 && options.scope !== "instance" && options.scope !== "device") {
      throw new HostRequestError("HOST_REJECTED", 'Storage scope must be "instance" or "device".');
    }
    return options.scope === "device" ? "device" : void 0;
  };
  var nextId = (n) => {
    n.value += 1;
    return `oc-${n.value}`;
  };
  var connectHost = (options = {}) => {
    const target = options.target ?? ("window" in globalThis ? window : null);
    if (!target) {
      throw new HostRequestError("HOST_UNAVAILABLE", "No window. connectHost runs in a browser frame.");
    }
    const acceptSource = options.acceptSource ?? ((source) => source === target.parent);
    const requestTimeoutMs = options.requestTimeoutMs ?? GUEST_REQUEST_TIMEOUT_MS;
    const readyListeners = /* @__PURE__ */ new Set();
    const directoryListeners = /* @__PURE__ */ new Set();
    const sessionListeners = /* @__PURE__ */ new Set();
    const lifecycleListeners = /* @__PURE__ */ new Set();
    const connectionListeners = /* @__PURE__ */ new Set();
    const settingsListeners = /* @__PURE__ */ new Set();
    const itemListeners = /* @__PURE__ */ new Set();
    const blockListeners = /* @__PURE__ */ new Set();
    const serviceEventListeners = /* @__PURE__ */ new Set();
    const statusControlListeners = /* @__PURE__ */ new Set();
    const popoverClosedListeners = /* @__PURE__ */ new Set();
    const lateGenerateListeners = /* @__PURE__ */ new Set();
    const unclaimedLateGenerate = [];
    let resolveHandler = null;
    let actionHandler = null;
    const fileOpenListeners = /* @__PURE__ */ new Set();
    const fileSavedListeners = /* @__PURE__ */ new Set();
    let fileSnapshotHandler = null;
    let lastFile = null;
    let saveShortcutInstalled = false;
    const pending = /* @__PURE__ */ new Map();
    const workspaceListeners = /* @__PURE__ */ new Map();
    const shellsListeners = /* @__PURE__ */ new Map();
    let disposed2 = false;
    const ids = { value: 0 };
    let lastReady = null;
    let lastLifecycle = null;
    let popoverPointerActive = false;
    let popoverFocusActive = false;
    let popoverActivityReported = null;
    let microphone = null;
    const lifecycleFromSession = (session2) => {
      if (!session2)
        return null;
      return {
        sessionId: session2.id,
        phase: session2.busy ? "started" : "completed"
      };
    };
    const post = (message) => {
      target.parent.postMessage(message, "*");
    };
    const listenForLateGenerate = () => {
      if (disposed2 || target.parent === target || lateGenerateListeners.size === 0 || lastReady?.features?.lateGenerateResults !== true)
        return;
      post({ channel: OPENCHAMBER_SDK_CHANNEL, v: OPENCHAMBER_SDK_API_VERSION, type: "generate-late-listen" });
    };
    const emit = (listeners, value) => {
      for (const listener of listeners) {
        try {
          listener(value);
        } catch (error) {
          console.error(error);
        }
      }
    };
    const onMessage = (event) => {
      if (!(event instanceof MessageEvent))
        return;
      if (!acceptSource(event.source))
        return;
      const message = readHostMessage(event.data);
      if (!message)
        return;
      if (message.type === "workspace") {
        const listener = workspaceListeners.get(message.payload.subscriptionId);
        if (listener)
          emit([listener], message.payload.snapshot);
        return;
      }
      if (message.type === "shells") {
        const listener = shellsListeners.get(message.payload.subscriptionId);
        if (listener)
          emit([listener], message.payload.snapshot);
        return;
      }
      if (message.type === "microphone-audio") {
        microphone?.queue.push(message.payload.samples);
        return;
      }
      if (message.type === "microphone-ended") {
        const open = microphone;
        if (!open)
          return;
        microphone = null;
        open.release();
        emit(open.endedListeners, message.payload.reason);
        return;
      }
      if (message.type === "ready") {
        lastReady = message.payload;
        lastLifecycle = lifecycleFromSession(message.payload.session);
        emit(readyListeners, message.payload);
        emit(directoryListeners, message.payload.directory);
        emit(sessionListeners, message.payload.session);
        if (lastLifecycle) {
          emit(lifecycleListeners, lastLifecycle);
        }
        emit(connectionListeners, message.payload.connection);
        emit(settingsListeners, message.payload.settings);
        emit(itemListeners, message.payload.item);
        if (message.payload.block)
          emit(blockListeners, message.payload.block);
        listenForLateGenerate();
        return;
      }
      if (message.type === "service-event") {
        emit(serviceEventListeners, message.payload);
        return;
      }
      if (message.type === "generate-late") {
        if (lateGenerateListeners.size === 0)
          unclaimedLateGenerate.push(message.payload);
        else
          emit(lateGenerateListeners, message.payload);
        return;
      }
      if (message.type === "directory") {
        if (lastReady) {
          lastReady = { ...lastReady, directory: message.payload.directory };
        }
        emit(directoryListeners, message.payload.directory);
        return;
      }
      if (message.type === "session") {
        if (lastReady) {
          lastReady = { ...lastReady, session: message.payload.session };
        }
        if (!message.payload.session) {
          lastLifecycle = null;
        } else if (lastLifecycle?.sessionId !== message.payload.session.id) {
          lastLifecycle = lifecycleFromSession(message.payload.session);
        }
        emit(sessionListeners, message.payload.session);
        return;
      }
      if (message.type === "session-lifecycle") {
        lastLifecycle = message.payload;
        emit(lifecycleListeners, message.payload);
        return;
      }
      if (message.type === "connection") {
        if (lastReady) {
          lastReady = { ...lastReady, connection: message.payload.connection };
        }
        emit(connectionListeners, message.payload.connection);
        return;
      }
      if (message.type === "settings") {
        if (lastReady) {
          lastReady = { ...lastReady, settings: message.payload.settings };
        }
        emit(settingsListeners, message.payload.settings);
        return;
      }
      if (message.type === "item") {
        if (lastReady) {
          lastReady = { ...lastReady, item: message.payload.item };
        }
        emit(itemListeners, message.payload.item);
        return;
      }
      if (message.type === "status-control-event") {
        emit(statusControlListeners, message.payload);
        return;
      }
      if (message.type === "popover-closed") {
        emit(popoverClosedListeners, message.payload);
        return;
      }
      if (message.type === "action") {
        const answer = (payload) => {
          if (!disposed2)
            post({
              channel: OPENCHAMBER_SDK_CHANNEL,
              v: OPENCHAMBER_SDK_API_VERSION,
              type: "action-result",
              id: message.id,
              payload
            });
        };
        const handler = actionHandler;
        if (!handler) {
          answer({ ok: false, error: "This extension does not handle background actions." });
          return;
        }
        Promise.resolve().then(() => handler(message.payload)).then(() => answer({ ok: true }), (error) => {
          const text = (error instanceof Error ? error.message : String(error)).trim();
          answer({ ok: false, error: (text || "Action failed.").slice(0, GUEST_RESOLVE_ERROR_MAX) });
        });
        return;
      }
      if (message.type === "file-open") {
        const next = message.payload;
        if (lastFile && sameFileEditorDocument(lastFile, next))
          return;
        lastFile = next;
        emit(fileOpenListeners, message.payload);
        return;
      }
      if (message.type === "file-saved") {
        emit(fileSavedListeners, message.payload.version);
        return;
      }
      if (message.type === "file-snapshot") {
        const answer = (payload) => {
          if (!disposed2)
            post({
              channel: OPENCHAMBER_SDK_CHANNEL,
              v: OPENCHAMBER_SDK_API_VERSION,
              type: "file-snapshot-result",
              id: message.id,
              payload
            });
        };
        const fail = (text) => answer({ error: (text.trim() || "Could not read the edited file.").slice(0, GUEST_RESOLVE_ERROR_MAX) });
        const handler = fileSnapshotHandler;
        if (!handler) {
          fail("This extension does not edit files.");
          return;
        }
        Promise.resolve().then(() => handler(message.payload.purpose)).then((snapshot) => {
          if (fileEditorPayloadSize(snapshot) > GUEST_FILE_EDITOR_CONTENT_MAX) {
            fail(`The file is over ${GUEST_FILE_EDITOR_CONTENT_MAX} ${"bytes" in snapshot ? "bytes" : "characters"}.`);
            return;
          }
          if (snapshot.version.length > GUEST_FILE_EDITOR_VERSION_MAX) {
            fail(`The snapshot version is over ${GUEST_FILE_EDITOR_VERSION_MAX} characters.`);
            return;
          }
          answer({ snapshot: "bytes" in snapshot ? { bytes: snapshot.bytes, version: snapshot.version } : { content: snapshot.content, version: snapshot.version } });
        }, (error) => fail(error instanceof Error ? error.message : String(error)));
        return;
      }
      if (message.type === "resolve") {
        const answer = (payload) => {
          post({
            channel: OPENCHAMBER_SDK_CHANNEL,
            v: OPENCHAMBER_SDK_API_VERSION,
            type: "resolve-result",
            id: message.id,
            payload
          });
        };
        const handler = resolveHandler;
        if (!handler) {
          answer({ error: "This extension does not resolve commands." });
          return;
        }
        Promise.resolve().then(() => handler(message.payload)).then((item) => answer({ item: item ? clampAttachRequest(item) : null }), (error) => {
          const text = (error instanceof Error ? error.message : String(error)).trim();
          answer({ error: (text || "Command failed.").slice(0, GUEST_RESOLVE_ERROR_MAX) });
        });
        return;
      }
      const waiter = pending.get(message.id);
      if (!waiter)
        return;
      clearTimeout(waiter.timer);
      pending.delete(message.id);
      if (message.ok) {
        waiter.resolve(message.payload);
        return;
      }
      waiter.reject(new HostRequestError(message.code, message.error));
    };
    target.addEventListener("message", onMessage);
    post({
      channel: OPENCHAMBER_SDK_CHANNEL,
      v: OPENCHAMBER_SDK_API_VERSION,
      type: "hello"
    });
    const send = (message, timeoutMs = requestTimeoutMs) => {
      if (disposed2 || target.parent === target) {
        return Promise.reject(new HostRequestError("HOST_UNAVAILABLE", "No host frame. This page is not in an iframe."));
      }
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          pending.delete(message.id);
          reject(new HostRequestError("HOST_TIMEOUT", "Host did not answer in time."));
        }, timeoutMs);
        pending.set(message.id, { resolve, reject, timer });
        post(message);
      });
    };
    const request = (message) => send(message).then(() => void 0);
    const envelope = { channel: OPENCHAMBER_SDK_CHANNEL, v: OPENCHAMBER_SDK_API_VERSION };
    const notify = (message) => {
      if (!disposed2 && target.parent !== target)
        post(message);
    };
    const requestFileSave = () => notify({ ...envelope, type: "file-save" });
    const postMicrophoneClose = () => {
      if (!disposed2 && target.parent !== target)
        post({ ...envelope, type: "microphone-close", id: nextId(ids) });
    };
    const openMicrophone = async () => {
      if (microphone)
        throw new HostRequestError("HOST_REJECTED", "The microphone is already open in this frame.");
      if (lastReady?.features?.microphone !== true) {
        throw new HostRequestError("UNSUPPORTED", "This OpenChamber cannot share the microphone with extensions.");
      }
      const AudioContextCtor = globalThis.AudioContext;
      if (typeof AudioContextCtor !== "function")
        throw new HostRequestError("UNSUPPORTED", "This frame has no Web Audio.");
      const context = new AudioContextCtor();
      if (context.sampleRate < GUEST_MICROPHONE_SAMPLE_RATE_MIN || context.sampleRate > GUEST_MICROPHONE_SAMPLE_RATE_MAX) {
        void context.close().catch(() => void 0);
        throw new HostRequestError("UNSUPPORTED", `Audio at ${context.sampleRate} Hz is not supported.`);
      }
      const resumed = context.state === "suspended" ? context.resume().catch(() => void 0) : void 0;
      const queue = createSampleQueue(Math.round(context.sampleRate / 4));
      const processor = context.createScriptProcessor(1024, 1, 1);
      processor.onaudioprocess = (event) => queue.pull(event.outputBuffer.getChannelData(0));
      const destination = context.createMediaStreamDestination();
      processor.connect(destination);
      const endedListeners = /* @__PURE__ */ new Set();
      const open = {
        queue,
        endedListeners,
        release: () => {
          processor.onaudioprocess = null;
          processor.disconnect();
          queue.clear();
          for (const track of destination.stream.getTracks())
            track.stop();
          void context.close().catch(() => void 0);
        }
      };
      microphone = open;
      try {
        const result = await send(
          { ...envelope, type: "microphone-open", id: nextId(ids), payload: { sampleRate: context.sampleRate } },
          // The host may be waiting on the system's permission prompt.
          GUEST_MICROPHONE_OPEN_TIMEOUT_MS
        );
        if (!result || !("opened" in result) || result.opened !== true) {
          throw new HostRequestError("HOST_REJECTED", "Host did not open the microphone.");
        }
        await resumed;
        if (microphone !== open)
          throw new HostRequestError("DISCONNECTED", "The microphone closed while it was opening.");
      } catch (error) {
        if (microphone === open)
          microphone = null;
        open.release();
        postMicrophoneClose();
        throw error;
      }
      return {
        stream: destination.stream,
        close: () => {
          if (microphone !== open)
            return;
          microphone = null;
          open.release();
          postMicrophoneClose();
        },
        onEnded: (listener) => {
          endedListeners.add(listener);
          return () => {
            endedListeners.delete(listener);
          };
        }
      };
    };
    const onSaveShortcut = (event) => {
      if (!isKeyEvent(event) || !isSaveShortcut(event))
        return;
      event.preventDefault();
      requestFileSave();
    };
    const onPopoverEscape = (event) => {
      if (!isKeyEvent(event) || event.key !== "Escape" || lastReady?.surface !== "popover" || !lastReady.popover)
        return;
      event.preventDefault();
      void closePopover(lastReady.popover.id, "escape").catch(() => void 0);
    };
    const reportPopoverActivity = () => {
      const popover = lastReady?.surface === "popover" ? lastReady.popover : void 0;
      if (!popover)
        return;
      const active2 = popoverPointerActive || popoverFocusActive;
      if (popoverActivityReported === active2)
        return;
      popoverActivityReported = active2;
      void setPopoverAnchorActive(popover.id, active2).catch(() => void 0);
    };
    const onPopoverPointerOver = () => {
      if (lastReady?.surface !== "popover" || popoverPointerActive)
        return;
      popoverPointerActive = true;
      reportPopoverActivity();
    };
    const onPopoverPointerOut = (event) => {
      if (lastReady?.surface !== "popover" || event.relatedTarget !== null || !popoverPointerActive)
        return;
      popoverPointerActive = false;
      reportPopoverActivity();
    };
    const onPopoverFocus = () => {
      if (lastReady?.surface !== "popover" || popoverFocusActive)
        return;
      popoverFocusActive = true;
      reportPopoverActivity();
    };
    const onPopoverBlur = () => {
      if (lastReady?.surface !== "popover" || !popoverFocusActive)
        return;
      popoverFocusActive = false;
      reportPopoverActivity();
    };
    const requireIdentity = (value, maximum = 1024) => {
      if (!value.trim() || value.length > maximum)
        throw new HostRequestError("HOST_REJECTED", `Identity must contain 1 to ${maximum} characters.`);
    };
    const readWorkspace = async (query) => {
      if (query.kind !== "projects")
        requireIdentity(query.projectId);
      const result = await send({ ...envelope, type: "workspace-read", id: nextId(ids), payload: query });
      if (!result || !("kind" in result) || !("state" in result) || result.kind !== query.kind) {
        throw new HostRequestError("HOST_REJECTED", "Host did not return workspace data.");
      }
      return result;
    };
    const subscribeWorkspace = async (query, listener) => {
      if (query.kind !== "projects")
        requireIdentity(query.projectId);
      const subscriptionId = nextId(ids);
      workspaceListeners.set(subscriptionId, listener);
      try {
        await request({ ...envelope, type: "workspace-subscribe", id: nextId(ids), payload: { subscriptionId, query } });
      } catch (error) {
        workspaceListeners.delete(subscriptionId);
        if (!disposed2)
          post({ ...envelope, type: "workspace-unsubscribe", id: nextId(ids), payload: { subscriptionId } });
        throw error;
      }
      return () => {
        if (!workspaceListeners.delete(subscriptionId) || disposed2)
          return;
        post({ ...envelope, type: "workspace-unsubscribe", id: nextId(ids), payload: { subscriptionId } });
      };
    };
    const subscribeShells = async (scope, listener) => {
      if (scope.kind === "session")
        requireIdentity(scope.sessionId);
      if (scope.kind === "project")
        requireIdentity(scope.projectId);
      const subscriptionId = nextId(ids);
      shellsListeners.set(subscriptionId, listener);
      try {
        await request({ ...envelope, type: "shells-subscribe", id: nextId(ids), payload: { subscriptionId, scope } });
      } catch (error) {
        shellsListeners.delete(subscriptionId);
        if (!disposed2)
          post({ ...envelope, type: "shells-unsubscribe", id: nextId(ids), payload: { subscriptionId } });
        throw error;
      }
      return () => {
        if (!shellsListeners.delete(subscriptionId) || disposed2)
          return;
        post({ ...envelope, type: "shells-unsubscribe", id: nextId(ids), payload: { subscriptionId } });
      };
    };
    const storage = async (payload) => {
      if ("key" in payload && (payload.key.length === 0 || payload.key.length > GUEST_STORAGE_KEY_MAX)) {
        throw new HostRequestError("HOST_REJECTED", "Storage key must contain 1 to 128 characters.");
      }
      if (payload.op === "set" && !isJsonValue(payload.value)) {
        throw new HostRequestError("HOST_REJECTED", "Storage values must be JSON.");
      }
      if (payload.op === "set" && new TextEncoder().encode(JSON.stringify(payload.value)).length > GUEST_STORAGE_VALUE_BYTES) {
        throw new HostRequestError("HOST_REJECTED", "Storage value exceeds 64 KiB.");
      }
      if (payload.scope === "device" && lastReady?.features?.deviceStorage !== true) {
        throw new HostRequestError("UNSUPPORTED", "This host does not support device storage.");
      }
      const result = await send({ ...envelope, type: "storage", id: nextId(ids), payload });
      if (!result || !("storage" in result) || result.op !== payload.op)
        throw new HostRequestError("HOST_REJECTED", "Host did not return storage data.");
      return result;
    };
    const closePopover = (id, reason) => lastReady?.features?.popovers !== true && !(lastReady?.surface === "popover" && lastReady.popover?.id === id) ? Promise.reject(new HostRequestError("UNSUPPORTED", "This host does not support popovers.")) : request({ ...envelope, type: "popover-close", id: nextId(ids), payload: reason ? { id, reason } : { id } });
    const setPopoverAnchorActive = (id, active2) => lastReady?.features?.popovers !== true && !(lastReady?.surface === "popover" && lastReady.popover?.id === id) ? Promise.reject(new HostRequestError("UNSUPPORTED", "This host does not support popovers.")) : request({ ...envelope, type: "popover-anchor", id: nextId(ids), payload: { id, active: active2 } });
    target.addEventListener("keydown", onPopoverEscape, true);
    target.addEventListener("pointerover", onPopoverPointerOver);
    target.addEventListener("pointermove", onPopoverPointerOver);
    target.addEventListener("pointerout", onPopoverPointerOut);
    target.addEventListener("focus", onPopoverFocus);
    target.addEventListener("blur", onPopoverBlur);
    return {
      onAction: (handler) => {
        actionHandler = handler;
        return () => {
          if (actionHandler === handler)
            actionHandler = null;
        };
      },
      listProjects: async () => {
        const result = await readWorkspace({ kind: "projects" });
        if (result.kind !== "projects")
          throw new HostRequestError("HOST_REJECTED", "Expected projects.");
        return result;
      },
      listWorktrees: async (projectId) => {
        const result = await readWorkspace({ kind: "worktrees", projectId });
        if (result.kind !== "worktrees")
          throw new HostRequestError("HOST_REJECTED", "Expected worktrees.");
        return result;
      },
      listSessions: async (projectId) => {
        const result = await readWorkspace({ kind: "sessions", projectId });
        if (result.kind !== "sessions")
          throw new HostRequestError("HOST_REJECTED", "Expected sessions.");
        return result;
      },
      onProjects: (listener) => subscribeWorkspace({ kind: "projects" }, (snapshot) => {
        if (snapshot.kind === "projects")
          listener(snapshot);
      }),
      onWorktrees: (projectId, listener) => subscribeWorkspace({ kind: "worktrees", projectId }, (snapshot) => {
        if (snapshot.kind === "worktrees")
          listener(snapshot);
      }),
      onSessions: (projectId, listener) => subscribeWorkspace({ kind: "sessions", projectId }, (snapshot) => {
        if (snapshot.kind === "sessions")
          listener(snapshot);
      }),
      onRunningShells: (scope, listener) => subscribeShells(scope, listener),
      readShellOutput: async (shellId, options2) => {
        requireIdentity(shellId, GUEST_SHELL_ID_MAX);
        const cursor = options2?.cursor;
        if (cursor !== void 0 && (!Number.isInteger(cursor) || cursor < 0)) {
          throw new HostRequestError("HOST_REJECTED", "Shell output cursor must be a non-negative integer.");
        }
        const tailBytes = options2?.tailBytes;
        if (tailBytes !== void 0 && (!Number.isInteger(tailBytes) || tailBytes < 1 || tailBytes > GUEST_SHELL_OUTPUT_TAIL_MAX)) {
          throw new HostRequestError("HOST_REJECTED", `Shell output tailBytes must be an integer between 1 and ${GUEST_SHELL_OUTPUT_TAIL_MAX}.`);
        }
        const result = await send({ ...envelope, type: "shell-output", id: nextId(ids), payload: { shellId, cursor, tailBytes } });
        const output = result;
        if (!output || typeof output.output !== "string" || !Number.isFinite(output.cursor)) {
          throw new HostRequestError("HOST_REJECTED", "Host did not return shell output.");
        }
        return output;
      },
      stopShell: async (shellId) => {
        requireIdentity(shellId, GUEST_SHELL_ID_MAX);
        const result = await send({ ...envelope, type: "shell-stop", id: nextId(ids), payload: { shellId } });
        if (result?.stopped !== true)
          throw new HostRequestError("HOST_REJECTED", "Host did not stop the shell.");
        return { stopped: true };
      },
      openSession: async (sessionId) => {
        requireIdentity(sessionId);
        await request({ ...envelope, type: "open-session", id: nextId(ids), payload: { sessionId } });
      },
      storage: {
        get: async (key, options2) => {
          const scope = deviceStorageScope(options2);
          const payload = { op: "get", key };
          if (scope)
            payload.scope = scope;
          const result = await storage(payload);
          return result.op === "get" && result.found ? result.value : void 0;
        },
        set: async (key, value, options2) => {
          const scope = deviceStorageScope(options2);
          const payload = { op: "set", key, value };
          if (scope)
            payload.scope = scope;
          await storage(payload);
        },
        delete: async (key, options2) => {
          const scope = deviceStorageScope(options2);
          const payload = { op: "delete", key };
          if (scope)
            payload.scope = scope;
          await storage(payload);
        },
        keys: async (options2) => {
          const scope = deviceStorageScope(options2);
          const payload = { op: "keys" };
          if (scope)
            payload.scope = scope;
          const result = await storage(payload);
          if (result.op !== "keys")
            throw new HostRequestError("HOST_REJECTED", "Expected storage keys.");
          return result.keys;
        }
      },
      onReady: (listener) => {
        readyListeners.add(listener);
        if (lastReady)
          listener(lastReady);
        return () => {
          readyListeners.delete(listener);
        };
      },
      onDirectory: (listener) => {
        directoryListeners.add(listener);
        if (lastReady)
          listener(lastReady.directory);
        return () => {
          directoryListeners.delete(listener);
        };
      },
      onSession: (listener) => {
        sessionListeners.add(listener);
        if (lastReady)
          listener(lastReady.session);
        return () => {
          sessionListeners.delete(listener);
        };
      },
      onSessionLifecycle: (listener) => {
        lifecycleListeners.add(listener);
        if (lastLifecycle)
          listener(lastLifecycle);
        return () => {
          lifecycleListeners.delete(listener);
        };
      },
      onConnection: (listener) => {
        connectionListeners.add(listener);
        if (lastReady)
          listener(lastReady.connection);
        return () => {
          connectionListeners.delete(listener);
        };
      },
      onSettings: (listener) => {
        settingsListeners.add(listener);
        if (lastReady)
          listener(lastReady.settings);
        return () => {
          settingsListeners.delete(listener);
        };
      },
      onItem: (listener) => {
        itemListeners.add(listener);
        if (lastReady)
          listener(lastReady.item);
        return () => {
          itemListeners.delete(listener);
        };
      },
      onBlock: (listener) => {
        blockListeners.add(listener);
        if (lastReady?.block)
          listener(lastReady.block);
        return () => {
          blockListeners.delete(listener);
        };
      },
      onServiceEvent: (listener) => {
        serviceEventListeners.add(listener);
        return () => {
          serviceEventListeners.delete(listener);
        };
      },
      onStatusControl: (listener) => {
        statusControlListeners.add(listener);
        return () => {
          statusControlListeners.delete(listener);
        };
      },
      onPopoverClosed: (listener) => {
        popoverClosedListeners.add(listener);
        return () => {
          popoverClosedListeners.delete(listener);
        };
      },
      setStatusControls: (controls) => {
        if (lastReady?.features?.statusControls !== true) {
          return Promise.reject(new HostRequestError("UNSUPPORTED", "This host does not support status controls."));
        }
        if (!isGuestStatusControls(controls)) {
          return Promise.reject(new HostRequestError("HOST_REJECTED", "Status controls must have unique bounded ids and valid selected options."));
        }
        return request({ ...envelope, type: "status-controls", id: nextId(ids), payload: { controls } });
      },
      openPopover: (payload) => {
        if (lastReady?.features?.popovers !== true) {
          return Promise.reject(new HostRequestError("UNSUPPORTED", "This host does not support popovers."));
        }
        if (!isGuestPopoverRequest(payload)) {
          return Promise.reject(new HostRequestError("HOST_REJECTED", "Popover requests need bounded geometry and JSON data."));
        }
        return request({ ...envelope, type: "popover-open", id: nextId(ids), payload });
      },
      closePopover,
      setPopoverAnchorActive,
      onResolve: (handler) => {
        resolveHandler = handler;
        return () => {
          if (resolveHandler === handler)
            resolveHandler = null;
        };
      },
      toast: (payload) => {
        const message = payload.message.trim();
        if (!message || message.length > GUEST_TOAST_MAX) {
          return Promise.reject(new HostRequestError("HOST_REJECTED", `Toast message must contain 1 to ${GUEST_TOAST_MAX} characters.`));
        }
        if (payload.copy && payload.copy !== true && (!payload.copy.text.length || payload.copy.text.length > GUEST_CLIPBOARD_TEXT_MAX)) {
          return Promise.reject(new HostRequestError("HOST_REJECTED", `Toast copy text must contain 1 to ${GUEST_CLIPBOARD_TEXT_MAX} characters.`));
        }
        return request({
          channel: OPENCHAMBER_SDK_CHANNEL,
          v: OPENCHAMBER_SDK_API_VERSION,
          type: "toast",
          id: nextId(ids),
          payload: { ...payload, message }
        });
      },
      openUrl: (url) => request({
        channel: OPENCHAMBER_SDK_CHANNEL,
        v: OPENCHAMBER_SDK_API_VERSION,
        type: "open-url",
        id: nextId(ids),
        payload: { url }
      }),
      openCommit: (sha) => isGuestCommitSha(sha) ? request({
        channel: OPENCHAMBER_SDK_CHANNEL,
        v: OPENCHAMBER_SDK_API_VERSION,
        type: "open-commit",
        id: nextId(ids),
        payload: { sha }
      }) : Promise.reject(new HostRequestError("HOST_REJECTED", "Commit id must be 7 to 64 hex characters.")),
      answerBlock: (text) => request({
        channel: OPENCHAMBER_SDK_CHANNEL,
        v: OPENCHAMBER_SDK_API_VERSION,
        type: "block-answer",
        id: nextId(ids),
        payload: { text: text.trim().slice(0, GUEST_BLOCK_ANSWER_MAX) }
      }),
      openSurface: (surfaceId) => request({
        channel: OPENCHAMBER_SDK_CHANNEL,
        v: OPENCHAMBER_SDK_API_VERSION,
        type: "open-surface",
        id: nextId(ids),
        payload: { surfaceId }
      }),
      writeClipboard: (text) => request({
        channel: OPENCHAMBER_SDK_CHANNEL,
        v: OPENCHAMBER_SDK_API_VERSION,
        type: "clipboard-write",
        id: nextId(ids),
        payload: { text }
      }),
      compose: (payload) => request({
        channel: OPENCHAMBER_SDK_CHANNEL,
        v: OPENCHAMBER_SDK_API_VERSION,
        type: "compose",
        id: nextId(ids),
        payload
      }),
      attach: (payload) => request({
        channel: OPENCHAMBER_SDK_CHANNEL,
        v: OPENCHAMBER_SDK_API_VERSION,
        type: "attach",
        id: nextId(ids),
        payload: clampAttachRequest(payload)
      }),
      startSession: async (payload) => {
        if (payload.projectId !== void 0)
          requireIdentity(payload.projectId);
        const worktree = payload.worktree;
        if (worktree && worktree !== true) {
          if (worktree.kind === "existing")
            requireIdentity(worktree.directory);
          else {
            if (worktree.name !== void 0)
              requireIdentity(worktree.name, 200);
            if (worktree.baseBranch !== void 0)
              requireIdentity(worktree.baseBranch, 200);
          }
        }
        const result = await send({
          channel: OPENCHAMBER_SDK_CHANNEL,
          v: OPENCHAMBER_SDK_API_VERSION,
          type: "start-session",
          id: nextId(ids),
          payload: clampStartSessionRequest(payload)
        }, options.requestTimeoutMs ?? 18e4);
        if (!isStartSessionResult(result)) {
          throw new HostRequestError("HOST_REJECTED", "Host did not return a session.");
        }
        return result;
      },
      prompt: (payload) => send({
        channel: OPENCHAMBER_SDK_CHANNEL,
        v: OPENCHAMBER_SDK_API_VERSION,
        type: "prompt",
        id: nextId(ids),
        payload: clampPromptRequest(payload)
      }).then((result) => {
        if (!isPromptResult(result)) {
          throw new HostRequestError("HOST_REJECTED", "Host did not return a prompt result.");
        }
        return result;
      }),
      sessionLink: (payload) => request({
        channel: OPENCHAMBER_SDK_CHANNEL,
        v: OPENCHAMBER_SDK_API_VERSION,
        type: "session-link",
        id: nextId(ids),
        payload: clampAttachRequest(payload)
      }),
      close: () => request({
        channel: OPENCHAMBER_SDK_CHANNEL,
        v: OPENCHAMBER_SDK_API_VERSION,
        type: "close",
        id: nextId(ids)
      }),
      oauthStart: () => request({
        channel: OPENCHAMBER_SDK_CHANNEL,
        v: OPENCHAMBER_SDK_API_VERSION,
        type: "oauth-start",
        id: nextId(ids)
      }),
      oauthDisconnect: () => request({
        channel: OPENCHAMBER_SDK_CHANNEL,
        v: OPENCHAMBER_SDK_API_VERSION,
        type: "oauth-disconnect",
        id: nextId(ids)
      }),
      request: (payload) => (isGuestRequestPath(payload.path) ? send({
        channel: OPENCHAMBER_SDK_CHANNEL,
        v: OPENCHAMBER_SDK_API_VERSION,
        type: "request",
        id: nextId(ids),
        payload
      }) : rejectBadPath()).then((result) => {
        if (!isGuestRequestResult(result)) {
          throw new HostRequestError("HOST_REJECTED", "Host request result was empty.");
        }
        return result;
      }),
      serviceRequest: (payload) => (isGuestRequestPath(payload.path) ? send({
        channel: OPENCHAMBER_SDK_CHANNEL,
        v: OPENCHAMBER_SDK_API_VERSION,
        type: "service-request",
        id: nextId(ids),
        payload
      }) : rejectBadPath()).then((result) => {
        if (!isGuestRequestResult(result)) {
          throw new HostRequestError("HOST_REJECTED", "Host service request result was empty.");
        }
        return result;
      }),
      serviceStatus: () => send({
        channel: OPENCHAMBER_SDK_CHANNEL,
        v: OPENCHAMBER_SDK_API_VERSION,
        type: "service-status",
        id: nextId(ids)
      }).then((result) => {
        if (!isServiceStatusResult(result)) {
          throw new HostRequestError("HOST_REJECTED", "Host did not return service status.");
        }
        return result;
      }),
      readFile: (path) => (isGuestFilePath(path) ? send({
        channel: OPENCHAMBER_SDK_CHANNEL,
        v: OPENCHAMBER_SDK_API_VERSION,
        type: "file-read",
        id: nextId(ids),
        payload: { path }
      }) : rejectBadFilePath()).then((result) => {
        if (!isFileReadResult(result)) {
          throw new HostRequestError("HOST_REJECTED", "Host did not return file content.");
        }
        return result;
      }),
      writeFile: (path, content) => {
        if (!isGuestFilePath(path)) {
          return rejectBadFilePath();
        }
        if (content.length > GUEST_FILE_CONTENT_MAX) {
          return Promise.reject(new HostRequestError("FILE_TOO_LARGE", `Content is over ${GUEST_FILE_CONTENT_MAX} characters.`));
        }
        return send({
          channel: OPENCHAMBER_SDK_CHANNEL,
          v: OPENCHAMBER_SDK_API_VERSION,
          type: "file-write",
          id: nextId(ids),
          payload: { path, content }
        }).then((result) => {
          if (!isFileWriteResult(result)) {
            throw new HostRequestError("HOST_REJECTED", "Host did not confirm the write.");
          }
          return result;
        });
      },
      listDir: (path) => (isGuestFilePath(path) ? send({
        channel: OPENCHAMBER_SDK_CHANNEL,
        v: OPENCHAMBER_SDK_API_VERSION,
        type: "file-list",
        id: nextId(ids),
        payload: { path }
      }) : rejectBadFilePath()).then((result) => {
        if (!isFileListResult(result)) {
          throw new HostRequestError("HOST_REJECTED", "Host did not return directory entries.");
        }
        return result;
      }),
      stat: (path) => (isGuestFilePath(path) ? send({
        channel: OPENCHAMBER_SDK_CHANNEL,
        v: OPENCHAMBER_SDK_API_VERSION,
        type: "file-stat",
        id: nextId(ids),
        payload: { path }
      }) : rejectBadFilePath()).then((result) => {
        if (!isFileStatResult(result)) {
          throw new HostRequestError("HOST_REJECTED", "Host did not return file status.");
        }
        return result;
      }),
      generate: (input) => {
        const prompt = input.prompt.trim();
        const system = input.system?.trim();
        if (prompt.length === 0 || prompt.length > GUEST_GENERATE_PROMPT_MAX) {
          return Promise.reject(new HostRequestError("HOST_REJECTED", `Prompt must be 1 to ${GUEST_GENERATE_PROMPT_MAX} characters.`));
        }
        if (system !== void 0 && (system.length === 0 || system.length > GUEST_GENERATE_SYSTEM_MAX)) {
          return Promise.reject(new HostRequestError("HOST_REJECTED", `System prompt must be 1 to ${GUEST_GENERATE_SYSTEM_MAX} characters.`));
        }
        const maxOutputTokens = input.maxOutputTokens === void 0 ? void 0 : Math.min(GUEST_GENERATE_OUTPUT_TOKENS_MAX, Math.max(1, Math.floor(input.maxOutputTokens)));
        if (maxOutputTokens !== void 0 && !Number.isFinite(maxOutputTokens)) {
          return Promise.reject(new HostRequestError("HOST_REJECTED", "maxOutputTokens must be a number."));
        }
        const payload = { prompt };
        if (system !== void 0)
          payload.system = system;
        if (maxOutputTokens !== void 0)
          payload.maxOutputTokens = maxOutputTokens;
        return send({
          channel: OPENCHAMBER_SDK_CHANNEL,
          v: OPENCHAMBER_SDK_API_VERSION,
          type: "generate",
          id: nextId(ids),
          payload
        }, options.requestTimeoutMs ?? GUEST_GENERATE_TIMEOUT_MS).then((result) => {
          if (!isGenerateResult(result)) {
            throw new HostRequestError("HOST_REJECTED", "Host did not return generated text.");
          }
          return result;
        });
      },
      onLateGenerateResult: (listener) => {
        lateGenerateListeners.add(listener);
        for (const result of unclaimedLateGenerate.splice(0))
          emit([listener], result);
        listenForLateGenerate();
        return () => {
          lateGenerateListeners.delete(listener);
        };
      },
      openMicrophone,
      setBadge: (count) => request({
        channel: OPENCHAMBER_SDK_CHANNEL,
        v: OPENCHAMBER_SDK_API_VERSION,
        type: "badge",
        id: nextId(ids),
        payload: { count: clampBadgeCount(count) }
      }),
      setHeight: (height) => request({
        channel: OPENCHAMBER_SDK_CHANNEL,
        v: OPENCHAMBER_SDK_API_VERSION,
        type: "resize",
        id: nextId(ids),
        payload: { height: clampFrameHeight(height) }
      }),
      onFileOpen: (listener) => {
        fileOpenListeners.add(listener);
        if (!saveShortcutInstalled) {
          saveShortcutInstalled = true;
          target.addEventListener("keydown", onSaveShortcut, true);
        }
        if (lastFile)
          listener(lastFile);
        return () => {
          fileOpenListeners.delete(listener);
        };
      },
      onFileSnapshot: (handler) => {
        fileSnapshotHandler = handler;
        return () => {
          if (fileSnapshotHandler === handler)
            fileSnapshotHandler = null;
        };
      },
      onFileSaved: (listener) => {
        fileSavedListeners.add(listener);
        return () => {
          fileSavedListeners.delete(listener);
        };
      },
      reportFileChange: (change) => notify({ ...envelope, type: "file-change", payload: { dirty: change.dirty, edited: change.edited } }),
      requestFileSave,
      reportFileUnsupported: () => notify({ ...envelope, type: "file-unsupported" }),
      dispose: () => {
        for (const subscriptionId of workspaceListeners.keys()) {
          post({ ...envelope, type: "workspace-unsubscribe", id: nextId(ids), payload: { subscriptionId } });
        }
        workspaceListeners.clear();
        for (const subscriptionId of shellsListeners.keys()) {
          post({ ...envelope, type: "shells-unsubscribe", id: nextId(ids), payload: { subscriptionId } });
        }
        shellsListeners.clear();
        if (microphone) {
          postMicrophoneClose();
          microphone.release();
          microphone = null;
        }
        disposed2 = true;
        resolveHandler = null;
        actionHandler = null;
        fileSnapshotHandler = null;
        fileOpenListeners.clear();
        fileSavedListeners.clear();
        if (saveShortcutInstalled)
          target.removeEventListener("keydown", onSaveShortcut, true);
        target.removeEventListener("message", onMessage);
        target.removeEventListener("keydown", onPopoverEscape, true);
        target.removeEventListener("pointerover", onPopoverPointerOver);
        target.removeEventListener("pointermove", onPopoverPointerOver);
        target.removeEventListener("pointerout", onPopoverPointerOut);
        target.removeEventListener("focus", onPopoverFocus);
        target.removeEventListener("blur", onPopoverBlur);
        for (const waiter of pending.values()) {
          clearTimeout(waiter.timer);
          waiter.reject(new HostRequestError("HOST_UNAVAILABLE", "Host client was disposed."));
        }
        pending.clear();
        readyListeners.clear();
        directoryListeners.clear();
        sessionListeners.clear();
        lifecycleListeners.clear();
        connectionListeners.clear();
        settingsListeners.clear();
        itemListeners.clear();
        blockListeners.clear();
        serviceEventListeners.clear();
        statusControlListeners.clear();
        popoverClosedListeners.clear();
        lateGenerateListeners.clear();
        unclaimedLateGenerate.length = 0;
      }
    };
  };

  // node_modules/@openchamber/sdk/dist/service-providers.js
  var BROWSER_CONTROL_ACTIONS = [
    "browser.open",
    "browser.snapshot",
    "browser.click",
    "browser.type",
    "browser.select",
    "browser.scroll",
    "browser.back",
    "browser.forward",
    "browser.inspect",
    "browser.capture",
    "browser.resize",
    "browser.close"
  ];
  var BROWSER_PROVIDER_IDLE_MS = 10 * 6e4;
  var CONTROL_ACTIONS = new Set(BROWSER_CONTROL_ACTIONS);
  var SOURCE_CONTROL_PROVIDER_IDLE_MS = 10 * 6e4;
  var NOTIFICATIONS_PROVIDER_IDLE_MS = 10 * 6e4;
  var TRACKER_PROVIDER_IDLE_MS = 10 * 6e4;
  var QUOTA_PROVIDER_IDLE_MS = 10 * 6e4;

  // node_modules/@openchamber/sdk/dist/service-surface.js
  var SURFACE_CONTROLLERS = ["none", "agent", "user"];
  var CONTROLLERS = new Set(SURFACE_CONTROLLERS);

  // node_modules/@openchamber/sdk/dist/ui/theme.js
  var TOKEN_VARS = [
    ["--oc-bg", "background"],
    ["--oc-elevated", "elevated"],
    ["--oc-fg", "foreground"],
    ["--oc-muted", "muted"],
    ["--oc-subtle", "subtle"],
    ["--oc-border", "border"],
    ["--oc-hover", "hover"],
    ["--oc-selection", "selection"],
    ["--oc-focus", "focus"],
    ["--oc-primary", "primary"],
    ["--oc-muted-surface", "mutedSurface"],
    ["--oc-elevated-fg", "elevatedForeground"],
    ["--oc-active", "active"],
    ["--oc-selection-fg", "selectionForeground"],
    ["--oc-primary-fg", "primaryForeground"],
    ["--oc-primary-text", "primaryText"],
    ["--oc-success-text", "successText"],
    ["--oc-warning-text", "warningText"],
    ["--oc-error-text", "errorText"],
    ["--oc-info-text", "infoText"],
    ["--oc-success", "success"],
    ["--oc-warning", "warning"],
    ["--oc-error", "error"],
    ["--oc-info", "info"],
    ["--oc-font", "font"],
    ["--oc-mono", "mono"],
    ["--oc-radius", "radius"],
    ["--surface-background", "background"],
    ["--surface-elevated", "elevated"],
    ["--surface-foreground", "foreground"],
    ["--surface-muted-foreground", "muted"],
    ["--surface-subtle", "subtle"],
    ["--interactive-border", "border"],
    ["--interactive-hover", "hover"],
    ["--interactive-selection", "selection"],
    ["--interactive-focus-ring", "focus"],
    ["--primary", "primary"],
    ["--surface-muted", "mutedSurface"],
    ["--surface-elevated-foreground", "elevatedForeground"],
    ["--interactive-active", "active"],
    ["--interactive-selection-foreground", "selectionForeground"],
    ["--primary-foreground", "primaryForeground"],
    ["--primary-text", "primaryText"],
    ["--success-text", "successText"],
    ["--warning-text", "warningText"],
    ["--error-text", "errorText"],
    ["--info-text", "infoText"],
    ["--status-success", "success"],
    ["--status-warning", "warning"],
    ["--status-error", "error"],
    ["--status-info", "info"],
    ["--font-sans", "font"],
    ["--font-mono", "mono"],
    ["--radius", "radius"]
  ];
  var SYNTAX_TOKEN_VARS = [
    ["--oc-syntax-keyword", "--syntax-keyword", "syntaxKeyword"],
    ["--oc-syntax-string", "--syntax-string", "syntaxString"],
    ["--oc-syntax-number", "--syntax-number", "syntaxNumber"],
    ["--oc-syntax-function", "--syntax-function", "syntaxFunction"],
    ["--oc-syntax-type", "--syntax-type", "syntaxType"],
    ["--oc-syntax-comment", "--syntax-comment", "syntaxComment"],
    ["--oc-syntax-variable", "--syntax-variable", "syntaxVariable"],
    ["--oc-syntax-operator", "--syntax-operator", "syntaxOperator"]
  ];
  var applyHostTheme = (theme, root) => {
    root.style.colorScheme = theme.mode;
    for (const [name, key] of TOKEN_VARS) {
      root.style.setProperty(name, theme.tokens[key]);
    }
    for (const [alias, hostName, key] of SYNTAX_TOKEN_VARS) {
      const value = theme.tokens[key] ?? "";
      root.style.setProperty(alias, value);
      root.style.setProperty(hostName, value);
    }
    root.style.setProperty("font-family", theme.tokens.font);
    root.style.setProperty("font-size", theme.tokens.fontSize ?? "0.875rem");
    root.style.setProperty("line-height", "1.45");
    root.style.setProperty("color", theme.tokens.foreground);
  };
  var applyHostReady = (ctx, root) => {
    applyHostTheme(ctx.theme, root);
    if (root.dataset) {
      root.dataset.ocSurface = ctx.surface;
      root.dataset.ocTheme = ctx.theme.mode;
    }
  };

  // node_modules/@openchamber/sdk/dist/ui/style.js
  var OC_ALIAS = {
    "surface-background": "bg",
    "surface-elevated": "elevated",
    "surface-elevated-foreground": "elevated-fg",
    "surface-foreground": "fg",
    "surface-muted-foreground": "muted",
    "surface-muted": "muted-surface",
    "surface-subtle": "subtle",
    "interactive-border": "border",
    "interactive-hover": "hover",
    "interactive-active": "active",
    "interactive-selection": "selection",
    "interactive-selection-foreground": "selection-fg",
    "interactive-focus-ring": "focus",
    "primary": "primary",
    "primary-foreground": "primary-fg",
    "primary-text": "primary-text",
    "success-text": "success-text",
    "warning-text": "warning-text",
    "error-text": "error-text",
    "info-text": "info-text",
    "status-success": "success",
    "status-warning": "warning",
    "status-error": "error",
    "status-info": "info",
    "font-sans": "font",
    "font-mono": "mono",
    "radius": "radius"
  };
  var v = (name, fallback) => `var(--${name}, var(--oc-${OC_ALIAS[name]}, ${fallback}))`;
  var bg = v("surface-background", "transparent");
  var elevated = v("surface-elevated", "transparent");
  var elevatedFg = v("surface-elevated-foreground", "inherit");
  var fg = v("surface-foreground", "inherit");
  var muted = v("surface-muted-foreground", "gray");
  var secondary = v("surface-muted", "transparent");
  var border = v("interactive-border", "currentColor");
  var hover = v("interactive-hover", "transparent");
  var active = v("interactive-active", "transparent");
  var selection = v("interactive-selection", "transparent");
  var selectionFg = v("interactive-selection-foreground", "inherit");
  var primary = v("primary", "currentColor");
  var primaryText = v("primary-text", "inherit");
  var errorText = v("error-text", "inherit");
  var font = v("font-sans", "inherit");
  var mono = v("font-mono", "monospace");
  var radius = v("radius", "9px");
  var controlRadius = `calc(${radius} - 2px)`;
  var smallRadius = `calc(${radius} - 4px)`;
  var mix = (color, pct, base = "transparent") => `color-mix(in srgb, ${color} ${pct}%, ${base})`;
  var focusFill = `background-image: linear-gradient(${hover}, ${hover});`;
  var field = (edge, width = "0.5px") => `box-shadow: inset 0 0 0 ${width} ${edge}, var(--oc-sdk-field-lift);`;
  var raised = "border-color: var(--oc-sdk-edge); box-shadow: var(--oc-sdk-raised-lift);";
  var litButton = "box-shadow: var(--oc-sdk-lit);";
  var darkLift = `inset 0 0.5px 0 0 ${mix(fg, 8)}, 0 1px 2px 0 rgb(0 0 0 / 0.4)`;
  var THEME_VARS = `
:root {
  --oc-sdk-edge: ${mix(fg, 16)};
  --oc-sdk-field-bg: ${elevated};
  --oc-sdk-raised-bg: ${bg};
  --oc-sdk-field-lift: inset 0 1px 2px 0 rgb(0 0 0 / 0.04);
  --oc-sdk-raised-lift: 0 1px 1.5px 0 rgb(0 0 0 / 0.08);
  --oc-sdk-lit: inset 0 1px 0 0 rgb(255 255 255 / 0.2), 0 1px 1.5px 0 rgb(0 0 0 / 0.1);
  --oc-sdk-float-edge: rgb(0 0 0 / 0.14);
  --oc-sdk-float: inset 0 1px 0 0 rgb(255 255 255 / 0.7), 0 1px 2px -0.5px rgb(0 0 0 / 0.06), 0 4px 8px -2px rgb(0 0 0 / 0.08), 0 12px 20px -4px rgb(0 0 0 / 0.06);
}
:root[data-oc-theme="dark"] {
  --oc-sdk-edge: ${mix(fg, 14)};
  --oc-sdk-field-bg: ${mix(bg, 50, elevated)};
  --oc-sdk-raised-bg: ${elevated};
  --oc-sdk-field-lift: ${darkLift};
  --oc-sdk-raised-lift: ${darkLift};
  --oc-sdk-lit: ${darkLift};
  --oc-sdk-float-edge: rgb(0 0 0 / 0.55);
  --oc-sdk-float: inset 0 1px 0 0 rgb(255 255 255 / 0.04), inset 0 0 0 0.5px rgb(255 255 255 / 0.08), 0 8px 16px 0 rgb(0 0 0 / 0.25), 0 4px 8px 0 rgb(0 0 0 / 0.25);
}`;
  var tone = (name) => {
    const color = v(`status-${name}`, "currentColor");
    return `
.oc-sdk[data-tone="${name}"], .oc-sdk [data-tone="${name}"] { --oc-sdk-tone: ${color}; --oc-sdk-tone-text: ${v(`${name}-text`, "inherit")}; }`;
  };
  var len = (px) => `calc(${px}rem / 14)`;
  var UI_SIZE_CSS = `
.oc-sdk { box-sizing: border-box; font-size: 0.875rem; line-height: 1.45; }
.oc-sdk *, .oc-sdk *::before, .oc-sdk *::after { box-sizing: border-box; }
/* :where() keeps the reset at zero specificity so every primitive class below overrides it. */
:where(.oc-sdk) :where(button, input, textarea), :where(button.oc-sdk, input.oc-sdk, textarea.oc-sdk) { font: inherit; color: inherit; margin: 0; }
:where(.oc-sdk) :where(button), :where(button.oc-sdk) { cursor: pointer; background: none; border: 0; padding: 0; }
.oc-sdk button:disabled, button.oc-sdk:disabled, .oc-sdk[aria-disabled="true"], .oc-sdk [aria-disabled="true"] { opacity: .5; pointer-events: none; }

.oc-sdk-btn { display: inline-flex; align-items: center; justify-content: center; gap: ${len(8)}; height: ${len(32)}; padding: 0 ${len(12)}; border: 1px solid transparent; font-size: 0.875rem; font-weight: 500; line-height: 1; white-space: nowrap; }
.oc-sdk-btn[data-size="sm"] { gap: ${len(6)}; height: ${len(28)}; padding: 0 ${len(10)}; font-size: 0.8125rem; }
.oc-sdk-btn[data-size="xs"] { gap: ${len(4)}; height: ${len(24)}; padding: 0 ${len(8)}; font-size: 0.75rem; }
.oc-sdk-btn[data-loading="true"] { opacity: .5; pointer-events: none; }
.oc-sdk-btn > .oc-sdk-spinner-ring { width: ${len(14)}; height: ${len(14)}; }

.oc-sdk-field { display: flex; flex-direction: column; gap: ${len(4)}; min-width: 0; }
.oc-sdk-field-label { font-size: 0.8125rem; font-weight: 500; }
.oc-sdk-field-note { font-size: 0.75rem; }
.oc-sdk-input { display: block; width: 100%; min-width: 0; height: ${len(32)}; padding: 0 ${len(10)}; border: 0; font-size: 0.875rem; line-height: 1.45; appearance: none; }
textarea.oc-sdk-input { height: auto; padding: ${len(8)} ${len(10)}; resize: vertical; }

.oc-sdk-search { position: relative; min-width: 0; }
.oc-sdk-search .oc-sdk-input { padding-left: ${len(34)}; padding-right: ${len(34)}; }
.oc-sdk-search-icon { position: absolute; left: ${len(11)}; top: 50%; transform: translateY(-50%); pointer-events: none; }
.oc-sdk-search-clear { position: absolute; right: ${len(6)}; top: 50%; transform: translateY(-50%); display: none; align-items: center; justify-content: center; width: ${len(24)}; height: ${len(24)}; }
.oc-sdk-search[data-active="true"] .oc-sdk-search-clear { display: inline-flex; }

.oc-sdk-select { position: relative; display: flex; flex-direction: column; gap: ${len(4)}; min-width: 0; }
.oc-sdk-trigger { display: inline-flex; align-items: center; gap: ${len(6)}; align-self: flex-start; width: auto; max-width: 100%; min-width: 0; height: ${len(28)}; padding: 0 ${len(10)}; border: 1px solid transparent; font-size: 0.8125rem; text-align: left; }
.oc-sdk-trigger-value { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.oc-sdk-trigger-chevron { flex: 0 0 auto; }
.oc-sdk-popup { position: fixed; z-index: 50; display: flex; flex-direction: column; gap: ${len(2)}; min-width: ${len(160)}; max-width: calc(100vw - ${len(16)}); max-height: min(${len(320)}, calc(100vh - ${len(16)})); overflow: auto; padding: ${len(4)}; border: 1px solid transparent; }
.oc-sdk-popup-search { flex: 0 0 auto; padding: ${len(2)} ${len(2)} ${len(4)}; }
.oc-sdk-popup-search .oc-sdk-input { height: ${len(28)}; font-size: 0.8125rem; }
.oc-sdk-option { display: flex; align-items: center; gap: ${len(8)}; width: 100%; padding: ${len(6)} ${len(8)}; font-size: 0.8125rem; text-align: left; }
.oc-sdk-option-label { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.oc-sdk-option-hint { flex: 0 0 auto; font-size: 0.75rem; }
.oc-sdk-option-check { flex: 0 0 auto; display: inline-flex; width: ${len(14)}; visibility: hidden; }
.oc-sdk-option[aria-selected="true"] > .oc-sdk-option-check { visibility: visible; }
.oc-sdk-popup-empty { padding: ${len(8)}; font-size: 0.8125rem; }

.oc-sdk-check { display: inline-flex; align-items: flex-start; gap: ${len(8)}; width: 100%; text-align: left; }
.oc-sdk-check-box { flex: 0 0 auto; display: inline-flex; align-items: center; justify-content: center; width: ${len(14)}; height: ${len(14)}; margin-top: ${len(3)}; border: 1px solid transparent; }
.oc-sdk-check-box > svg { display: none; }
.oc-sdk-check[aria-checked="true"] .oc-sdk-check-box > svg { display: block; }
.oc-sdk-check-thumb { flex: 0 0 auto; position: relative; width: ${len(36)}; height: ${len(20)}; --oc-sdk-thumb-travel: ${len(16)}; }
.oc-sdk-check-thumb::after { content: ""; position: absolute; top: ${len(2)}; left: ${len(2)}; width: ${len(16)}; height: ${len(16)}; }
.oc-sdk-check-text { display: flex; flex-direction: column; min-width: 0; }
.oc-sdk-check-label { font-size: 0.875rem; }
.oc-sdk-check-desc { font-size: 0.75rem; }

.oc-sdk-tabs { display: inline-flex; gap: ${len(2)}; padding: ${len(2)}; max-width: 100%; overflow: auto; }
.oc-sdk-tab { display: inline-flex; align-items: center; gap: ${len(6)}; height: ${len(28)}; padding: 0 ${len(10)}; border: 1px solid transparent; font-size: 0.8125rem; font-weight: 500; white-space: nowrap; }
.oc-sdk-tab-count { font-size: 0.75rem; font-variant-numeric: tabular-nums; }

.oc-sdk-badge { display: inline-flex; align-items: center; padding: ${len(1)} ${len(6)}; font-size: ${len(11)}; font-weight: 500; line-height: ${len(16)}; white-space: nowrap; }

.oc-sdk-list { display: flex; flex-direction: column; gap: 1px; min-width: 0; }
.oc-sdk-row { display: flex; align-items: center; gap: ${len(8)}; width: 100%; padding: ${len(6)} ${len(8)}; text-align: left; }
.oc-sdk-row-lead { flex: 0 0 auto; width: ${len(64)}; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 0.75rem; }
.oc-sdk-row-main { flex: 1 1 auto; min-width: 0; display: flex; flex-direction: column; }
.oc-sdk-row-title { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.oc-sdk-row-sub { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 0.75rem; }
.oc-sdk-row-meta { flex: 0 0 auto; font-size: 0.75rem; font-variant-numeric: tabular-nums; }
.oc-sdk-list-empty { padding: ${len(16)} ${len(8)}; text-align: center; font-size: 0.8125rem; }

.oc-sdk-empty { display: flex; flex-direction: column; align-items: center; justify-content: center; gap: ${len(4)}; padding: ${len(40)} ${len(16)}; text-align: center; }
.oc-sdk-empty-title { margin: 0; font-size: 0.8125rem; font-weight: 600; }
.oc-sdk-empty-body { margin: 0; max-width: 32rem; font-size: 0.8125rem; }
.oc-sdk-empty-action { margin-top: ${len(12)}; }

@keyframes oc-sdk-spin { to { transform: rotate(360deg); } }
.oc-sdk-spinner { display: inline-flex; align-items: center; gap: ${len(8)}; font-size: 0.8125rem; }
.oc-sdk-spinner-ring { width: ${len(16)}; height: ${len(16)}; border: 2px solid transparent; animation: oc-sdk-spin .8s linear infinite; }
.oc-sdk-spinner[data-size="sm"] .oc-sdk-spinner-ring { width: ${len(12)}; height: ${len(12)}; }

.oc-sdk-banner { display: flex; align-items: flex-start; gap: ${len(12)}; padding: ${len(8)} ${len(12)}; border: 1px solid transparent; }
.oc-sdk-banner-text { flex: 1 1 auto; min-width: 0; display: flex; flex-direction: column; gap: ${len(2)}; }
.oc-sdk-banner-title { font-size: 0.8125rem; font-weight: 500; }
.oc-sdk-banner-body { font-size: 0.8125rem; }
.oc-sdk-banner-action { flex: 0 0 auto; }

.oc-sdk-separator { display: flex; align-items: center; gap: ${len(8)}; width: 100%; margin: ${len(8)} 0; font-size: 0.75rem; }
.oc-sdk-separator::before, .oc-sdk-separator::after { content: ""; flex: 1 1 auto; height: 1px; }
.oc-sdk-separator[data-labeled="false"]::after { display: none; }
.oc-sdk-popup > .oc-sdk-separator { margin: ${len(4)} 0; }

.oc-sdk-progress { display: flex; flex-direction: column; gap: ${len(4)}; min-width: 0; }
.oc-sdk-progress-label { display: flex; justify-content: space-between; font-size: 0.75rem; font-variant-numeric: tabular-nums; }
.oc-sdk-progress-track { height: ${len(6)}; overflow: hidden; }
.oc-sdk-progress-fill { height: 100%; transform-origin: left; transition: transform 200ms ease-out; }
.oc-sdk-progress-value { display: inline-flex; align-items: center; gap: ${len(2)}; }
.oc-sdk-progress[data-done="true"] .oc-sdk-progress-value { font-weight: 600; }

.oc-sdk-menu { position: relative; display: inline-flex; }

.oc-sdk-text { white-space: pre-wrap; overflow-wrap: anywhere; }
.oc-sdk-text img { display: block; max-width: 100%; margin: ${len(8)} 0; }

/* Under a finger the controls reach the app's touch sizes: rows and options 44px like its sheets, every other
   control at least 36px. Inputs keep 16px text, below which iOS zooms the page on focus. */
@media (pointer: coarse) {
  .oc-sdk-btn, .oc-sdk-input { height: ${len(40)}; }
  .oc-sdk-btn[data-size="sm"], .oc-sdk-btn[data-size="xs"], .oc-sdk-trigger, .oc-sdk-tab, .oc-sdk-popup-search .oc-sdk-input { height: ${len(36)}; }
  .oc-sdk-input, .oc-sdk-popup-search .oc-sdk-input { font-size: max(16px, 0.875rem); }
  .oc-sdk-search-clear { width: ${len(36)}; height: ${len(36)}; right: 0; }
  .oc-sdk-row, .oc-sdk-option { min-height: ${len(44)}; }
  .oc-sdk-check { min-height: ${len(36)}; padding: ${len(8)} 0; }
}
`;
  var GUEST_UI_LOOK_CSS = `${THEME_VARS}
.oc-sdk { color: ${fg}; font-family: ${font}; }
.oc-sdk :focus-visible, .oc-sdk:focus-visible { outline: none; }
.oc-sdk :where(button, a[href], [role="button"], [role="tab"], [role="option"]):focus-visible, button.oc-sdk:focus-visible { ${focusFill} }
.oc-sdk-mono { font-family: ${mono}; }
.oc-sdk-muted { color: ${muted}; }
${tone("success")}${tone("warning")}${tone("error")}${tone("info")}
.oc-sdk[data-tone="primary"], .oc-sdk [data-tone="primary"] { --oc-sdk-tone: ${primary}; --oc-sdk-tone-text: ${primaryText}; }

.oc-sdk-btn { border-radius: ${controlRadius}; transition: background 150ms ease-out, color 150ms ease-out; }
.oc-sdk-btn[data-size="xs"] { border-radius: ${smallRadius}; }
.oc-sdk-btn[data-variant="default"] { color: ${primaryText}; background: ${mix(primary, 10, bg)}; border-color: ${mix(primary, 12)}; ${litButton} }
.oc-sdk-btn[data-variant="default"]:hover { background: ${mix(primary, 16, bg)}; }
.oc-sdk-btn[data-variant="default"]:active { background: ${mix(primary, 22, bg)}; box-shadow: none; }
.oc-sdk-btn[data-variant="secondary"] { background: ${secondary}; color: var(--oc-fg); }
.oc-sdk-btn[data-variant="secondary"]:hover { background-image: linear-gradient(${hover}, ${hover}); }
.oc-sdk-btn[data-variant="secondary"]:active { background-image: linear-gradient(${active}, ${active}); }
.oc-sdk-btn[data-variant="outline"] { background: var(--oc-sdk-raised-bg); color: ${elevatedFg}; ${raised} }
.oc-sdk-btn[data-variant="outline"]:hover { background-image: linear-gradient(${hover}, ${hover}); }
.oc-sdk-btn[data-variant="outline"]:active { background-image: linear-gradient(${active}, ${active}); box-shadow: none; }
.oc-sdk-btn[data-variant="ghost"] { background: transparent; }
.oc-sdk-btn[data-variant="ghost"]:hover { background: ${hover}; }
.oc-sdk-btn[data-variant="ghost"]:active { background: ${active}; }
.oc-sdk-btn[data-variant="destructive"] { --oc-sdk-tone: ${v("status-error", "red")}; color: ${errorText}; background: ${mix("var(--oc-sdk-tone)", 7, bg)}; border-color: ${mix("var(--oc-sdk-tone)", 12)}; ${litButton} }
.oc-sdk-btn[data-variant="destructive"]:hover { background: ${mix("var(--oc-sdk-tone)", 9, bg)}; }
.oc-sdk-btn[data-variant="destructive"]:active { background: ${mix("var(--oc-sdk-tone)", 11, bg)}; box-shadow: none; }

.oc-sdk-field-note { color: ${muted}; }
.oc-sdk-field[data-invalid="true"] .oc-sdk-field-note { color: ${errorText}; }
.oc-sdk-input { border-radius: ${controlRadius}; background: var(--oc-sdk-field-bg); color: ${elevatedFg}; ${field("var(--oc-sdk-edge)")} transition: background 150ms ease-out; }
.oc-sdk-input::placeholder { color: ${muted}; }
.oc-sdk-input:hover:not(:focus) { background-image: linear-gradient(${hover}, ${hover}); }
.oc-sdk-input:focus, .oc-sdk-input:focus-visible { ${field(mix(fg, 26), "1px")} }
.oc-sdk-field[data-invalid="true"] .oc-sdk-input, .oc-sdk-field[data-invalid="true"] .oc-sdk-input:focus { ${field(v("status-error", "red"), "1px")} }
.oc-sdk-input[data-mono="true"] { font-family: ${mono}; }

.oc-sdk-search-icon { color: ${muted}; }
.oc-sdk-search[data-active="true"] .oc-sdk-search-icon { color: ${primary}; }
.oc-sdk-search-clear { border-radius: ${smallRadius}; color: ${muted}; }
.oc-sdk-search-clear:hover { background: ${hover}; color: ${fg}; }

.oc-sdk-trigger { border-radius: ${controlRadius}; background: var(--oc-sdk-raised-bg); color: ${elevatedFg}; ${raised} transition: background 150ms ease-out; }
.oc-sdk-trigger:hover { background-image: linear-gradient(${hover}, ${hover}); }
.oc-sdk-trigger[aria-expanded="true"] { background-image: linear-gradient(${active}, ${active}); }
.oc-sdk-trigger-value[data-empty="true"] { color: ${muted}; }
.oc-sdk-trigger-chevron { color: ${muted}; }
/* The app's floating level: the glass edge (a hairline ring and a lit top line, dark outside and light inside in dark themes) over soft shadows. The outer ring is the border, over the page like the app's. */
.oc-sdk-popup { --surface-foreground: ${elevatedFg}; border-color: var(--oc-sdk-float-edge); border-radius: 12px; background: ${elevated}; background-clip: padding-box; color: ${elevatedFg}; box-shadow: var(--oc-sdk-float); }
.oc-sdk-option { border-radius: 8px; }
.oc-sdk-option[data-active="true"] { background: ${hover}; }
/* A selected option shows a check mark in the text colour, like the app's own pickers. Options without the mark come
   from bundles built before it existed and keep the selection fill as their only sign of the choice. */
.oc-sdk-option[aria-selected="true"]:not([data-mark]) { background: ${selection}; color: ${selectionFg}; }
.oc-sdk-option-check { color: ${fg}; }
.oc-sdk-option[data-destructive="true"] { color: ${errorText}; }
.oc-sdk-option[data-destructive="true"][data-active="true"] { background: ${mix(v("status-error", "red"), 10)}; }
.oc-sdk-option-hint { color: ${muted}; }
.oc-sdk-popup-empty { color: ${muted}; }

/* Checked stays neutral: the mark carries the state, and the primary colour stays with primary actions. */
.oc-sdk-check-box { border-color: ${border}; border-radius: 4px; color: ${fg}; transition: border-color 150ms ease-out; }
.oc-sdk-check[aria-checked="true"] .oc-sdk-check-box { border-color: ${mix(fg, 60, border)}; }
.oc-sdk-check-thumb { border-radius: 9999px; background: ${border}; transition: background 150ms ease-out; }
.oc-sdk-check-thumb::after { border-radius: 9999px; background: ${bg}; transition: transform 150ms ease-out; }
.oc-sdk-check[aria-checked="true"] .oc-sdk-check-thumb { background: ${primary}; }
.oc-sdk-check[aria-checked="true"] .oc-sdk-check-thumb::after { transform: translateX(var(--oc-sdk-thumb-travel, 16px)); }
.oc-sdk-check:focus-visible { box-shadow: none; }
.oc-sdk-check:focus-visible .oc-sdk-check-box, .oc-sdk-check:focus-visible .oc-sdk-check-thumb { ${focusFill} }
.oc-sdk-check-desc { color: ${muted}; }

.oc-sdk-tabs { border-radius: 10px; }
.oc-sdk-tabs[data-track="true"] { background: ${mix(fg, 4)}; box-shadow: inset 0 1px 2px 0 rgb(0 0 0 / 0.16); }
.oc-sdk-tab { border-radius: 8px; color: ${muted}; transition: color 150ms ease-out, background 150ms ease-out; }
.oc-sdk-tab:hover { color: ${fg}; }
.oc-sdk-tab[aria-selected="true"] { color: ${selectionFg}; background: ${selection}; border-color: ${border}; }
.oc-sdk-tabs[data-track="true"] .oc-sdk-tab[aria-selected="true"] { color: ${elevatedFg}; background: var(--oc-sdk-raised-bg); ${raised} }
.oc-sdk-tab-count { color: ${muted}; }

/* The app's neutral badge: a step of the text colour, the same in every theme. */
.oc-sdk-badge { border-radius: 9999px; background: ${mix(fg, 6)}; color: ${muted}; }
.oc-sdk-badge[data-tone] { color: var(--oc-sdk-tone-text, var(--oc-sdk-tone)); background: ${mix("var(--oc-sdk-tone)", 15)}; }

.oc-sdk-row { border-radius: 6px; transition: background 120ms ease-out; }
.oc-sdk-row:hover, .oc-sdk-row[data-active="true"] { background: ${hover}; }
.oc-sdk-row[aria-selected="true"] { background: ${selection}; color: ${selectionFg}; }
.oc-sdk-row-lead { font-family: ${mono}; color: ${muted}; }
.oc-sdk-row-sub { color: ${muted}; }
.oc-sdk-row-meta { color: ${muted}; }
.oc-sdk-row[aria-selected="true"] .oc-sdk-row-lead, .oc-sdk-row[aria-selected="true"] .oc-sdk-row-sub, .oc-sdk-row[aria-selected="true"] .oc-sdk-row-meta { color: inherit; opacity: .75; }
.oc-sdk-list-empty { color: ${muted}; }

.oc-sdk-empty-body { color: ${muted}; }

.oc-sdk-spinner { color: ${muted}; }
.oc-sdk-spinner-ring { border-color: ${border}; border-top-color: ${primary}; border-radius: 9999px; }

/* Set apart by its tint alone, like the app's banners. */
.oc-sdk-banner { border-color: transparent; border-radius: 8px; background: ${mix("var(--oc-sdk-tone)", 10)}; }
.oc-sdk-banner-title { color: var(--oc-sdk-tone-text, var(--oc-sdk-tone)); }
.oc-sdk-banner-body { color: ${muted}; }

.oc-sdk-separator { color: ${muted}; }
.oc-sdk-separator::before, .oc-sdk-separator::after { background: ${mix(border, 40)}; }

.oc-sdk-progress-label { color: ${muted}; }
/* The app's progress: a groove a step of the text colour, green once done. Older bundles mark done only through aria-valuenow. */
.oc-sdk-progress-track { border-radius: 9999px; background: ${mix(fg, 6)}; }
.oc-sdk-progress-fill { border-radius: 9999px; background: var(--oc-sdk-tone, ${primary}); }
.oc-sdk-progress-track[aria-valuenow="100"] > .oc-sdk-progress-fill:not([data-tone]) { background: ${v("status-success", "currentColor")}; }
.oc-sdk-progress[data-done="true"] .oc-sdk-progress-value { color: ${v("success-text", "inherit")}; }

.oc-sdk-text a { color: ${primaryText}; text-decoration: underline; text-underline-offset: 2px; }
.oc-sdk-text img { border-radius: 8px; border: 1px solid ${mix(border, 60)}; }
`;
  var UI_CSS = `
${GUEST_SCROLLBAR_CSS}
${UI_SIZE_CSS}
${GUEST_UI_LOOK_CSS}`;

  // panel/orb.ts
  var ORB_PALETTES = {
    idle: {
      c0: [226, 232, 240],
      c1: [100, 116, 139],
      c2: [51, 65, 85],
      c3: [15, 23, 42],
      glow: [100, 116, 139],
      glowAlpha: 0.12,
      node1: [100, 116, 139],
      node1Alpha: 0.35,
      node2: [148, 163, 184],
      node2Alpha: 0.2,
      wave: [148, 163, 184],
      waveAlpha: 0.18,
      spark: [148, 163, 184]
    },
    connecting: {
      c0: [241, 245, 249],
      c1: [203, 213, 225],
      c2: [100, 116, 139],
      c3: [30, 41, 59],
      glow: [148, 163, 184],
      glowAlpha: 0.08,
      node1: [203, 213, 225],
      node1Alpha: 0.25,
      node2: [148, 163, 184],
      node2Alpha: 0.12,
      wave: [148, 163, 184],
      waveAlpha: 0.08,
      spark: [148, 163, 184]
    },
    paused: {
      c0: [226, 232, 240],
      c1: [148, 163, 184],
      c2: [71, 85, 105],
      c3: [15, 23, 42],
      glow: [100, 116, 139],
      glowAlpha: 0.05,
      node1: [100, 116, 139],
      node1Alpha: 0.15,
      node2: [100, 116, 139],
      node2Alpha: 0.08,
      wave: [100, 116, 139],
      waveAlpha: 0.05,
      spark: [100, 116, 139]
    },
    // The assistant speaking: ChamberVoice blue.
    model: {
      c0: [219, 234, 254],
      c1: [96, 165, 250],
      c2: [37, 99, 235],
      c3: [23, 37, 84],
      glow: [59, 130, 246],
      glowAlpha: 0.2,
      node1: [96, 165, 250],
      node1Alpha: 0.45,
      node2: [147, 197, 253],
      node2Alpha: 0.3,
      wave: [147, 197, 253],
      waveAlpha: 0.34,
      spark: [96, 165, 250]
    },
    // The user speaking: emerald, matching the panel's success state.
    client: {
      c0: [209, 250, 229],
      c1: [52, 211, 153],
      c2: [5, 150, 105],
      c3: [6, 59, 46],
      glow: [16, 185, 129],
      glowAlpha: 0.2,
      node1: [52, 211, 153],
      node1Alpha: 0.5,
      node2: [167, 243, 208],
      node2Alpha: 0.3,
      wave: [167, 243, 208],
      waveAlpha: 0.35,
      spark: [52, 211, 153]
    }
  };
  function parseRgb(value) {
    const match = value.match(/rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/i);
    if (!match) return null;
    return [Number(match[1]), Number(match[2]), Number(match[3])];
  }
  function hostAccent() {
    try {
      if (typeof getComputedStyle !== "function") return null;
      if (typeof document === "undefined" || !document.body) return null;
      const probe = document.createElement("span");
      probe.style.position = "absolute";
      probe.style.visibility = "hidden";
      probe.style.color = "var(--primary)";
      document.body.appendChild(probe);
      const resolved = getComputedStyle(probe).color;
      document.body.removeChild(probe);
      return parseRgb(resolved);
    } catch {
      return null;
    }
  }
  function mixRgb(from, to, t) {
    return [
      Math.round(from[0] + (to[0] - from[0]) * t),
      Math.round(from[1] + (to[1] - from[1]) * t),
      Math.round(from[2] + (to[2] - from[2]) * t)
    ];
  }
  var WHITE = [255, 255, 255];
  var BLACK = [0, 0, 0];
  var NEUTRAL = [120, 126, 138];
  function accentPalettes(accent) {
    if (!accent) return ORB_PALETTES;
    const lit = mixRgb(accent, WHITE, 0.72);
    const soft = mixRgb(accent, WHITE, 0.42);
    const bright = mixRgb(accent, WHITE, 0.16);
    const deep = mixRgb(accent, BLACK, 0.62);
    const dim = mixRgb(accent, NEUTRAL, 0.55);
    return {
      idle: {
        c0: mixRgb(accent, WHITE, 0.55),
        c1: dim,
        c2: mixRgb(accent, BLACK, 0.4),
        c3: mixRgb(accent, BLACK, 0.78),
        glow: dim,
        glowAlpha: 0.12,
        node1: dim,
        node1Alpha: 0.35,
        node2: mixRgb(dim, WHITE, 0.3),
        node2Alpha: 0.2,
        wave: mixRgb(dim, WHITE, 0.3),
        waveAlpha: 0.18,
        spark: mixRgb(dim, WHITE, 0.3)
      },
      connecting: {
        c0: mixRgb(accent, WHITE, 0.74),
        c1: mixRgb(accent, WHITE, 0.45),
        c2: mixRgb(accent, NEUTRAL, 0.4),
        c3: mixRgb(accent, BLACK, 0.6),
        glow: mixRgb(accent, NEUTRAL, 0.35),
        glowAlpha: 0.08,
        node1: mixRgb(accent, WHITE, 0.45),
        node1Alpha: 0.25,
        node2: mixRgb(accent, NEUTRAL, 0.4),
        node2Alpha: 0.12,
        wave: mixRgb(accent, NEUTRAL, 0.4),
        waveAlpha: 0.08,
        spark: mixRgb(accent, NEUTRAL, 0.4)
      },
      paused: {
        c0: mixRgb(accent, WHITE, 0.5),
        c1: mixRgb(accent, NEUTRAL, 0.6),
        c2: mixRgb(accent, BLACK, 0.45),
        c3: mixRgb(accent, BLACK, 0.8),
        glow: dim,
        glowAlpha: 0.05,
        node1: dim,
        node1Alpha: 0.15,
        node2: dim,
        node2Alpha: 0.08,
        wave: dim,
        waveAlpha: 0.05,
        spark: dim
      },
      model: {
        c0: lit,
        c1: soft,
        c2: accent,
        c3: deep,
        glow: bright,
        glowAlpha: 0.2,
        node1: soft,
        node1Alpha: 0.45,
        node2: mixRgb(accent, WHITE, 0.6),
        node2Alpha: 0.3,
        wave: mixRgb(accent, WHITE, 0.6),
        waveAlpha: 0.34,
        spark: soft
      },
      client: ORB_PALETTES.client
    };
  }
  function createOrb(canvas) {
    const maybeCtx = canvas.getContext("2d");
    if (!maybeCtx) {
      return {
        setVolume: function() {
        },
        setSpeaker: function() {
        },
        setStatus: function() {
        },
        setAccent: function() {
        },
        stop: function() {
        }
      };
    }
    const ctx = maybeCtx;
    let accent = hostAccent();
    let palettes = accentPalettes(accent);
    const motionQuery = typeof window.matchMedia === "function" ? window.matchMedia("(prefers-reduced-motion: reduce)") : null;
    let volume = 1;
    let speaker = "none";
    let status = "connecting";
    let frame = 0;
    let running = true;
    let reduceMotion = motionQuery?.matches === true;
    let t = 0;
    let sparks = [];
    let renderedBaseRadius = 64;
    let renderedDistortion = 0.015;
    let renderedDt = 8e-3;
    let lastWidth = 0;
    let lastHeight = 0;
    function clonePalette(p) {
      return {
        c0: p.c0.slice(),
        c1: p.c1.slice(),
        c2: p.c2.slice(),
        c3: p.c3.slice(),
        glow: p.glow.slice(),
        glowAlpha: p.glowAlpha,
        node1: p.node1.slice(),
        node1Alpha: p.node1Alpha,
        node2: p.node2.slice(),
        node2Alpha: p.node2Alpha,
        wave: p.wave.slice(),
        waveAlpha: p.waveAlpha,
        spark: p.spark.slice()
      };
    }
    function activePalette() {
      if (status === "connecting") return palettes.connecting;
      if (status === "paused") return palettes.paused;
      if (speaker === "model") return palettes.model;
      if (speaker === "client") return palettes.client;
      return palettes.idle;
    }
    let current = clonePalette(activePalette());
    function lerpVal(cur, target, speed) {
      return cur + (target - cur) * (speed === void 0 ? 0.06 : speed);
    }
    function lerpRGB(cur, target, speed) {
      return [
        lerpVal(cur[0], target[0], speed || 0.05),
        lerpVal(cur[1], target[1], speed || 0.05),
        lerpVal(cur[2], target[2], speed || 0.05)
      ];
    }
    function rgba(rgb, alpha) {
      return "rgba(" + Math.round(rgb[0]) + "," + Math.round(rgb[1]) + "," + Math.round(rgb[2]) + "," + (alpha === void 0 ? 1 : alpha) + ")";
    }
    function wobblyPoints(cx, cy, baseRadius, numPoints, timeVal, distortion) {
      const points = [];
      for (let i = 0; i < numPoints; i++) {
        const angle = i / numPoints * Math.PI * 2;
        const waveSum = Math.sin(timeVal * 1.3 + i * 0.8) * 0.45 + Math.cos(timeVal * 0.6 - i * 1.1) * 0.35 + Math.sin(timeVal * 2 + i * 0.5) * 0.2;
        const r = baseRadius * (1 + waveSum * distortion);
        points.push({ x: cx + Math.cos(angle) * r, y: cy + Math.sin(angle) * r });
      }
      return points;
    }
    function traceShape(points) {
      const num = points.length;
      if (num < 3) return;
      ctx.beginPath();
      ctx.moveTo((points[0].x + points[num - 1].x) / 2, (points[0].y + points[num - 1].y) / 2);
      for (let i = 0; i < num; i++) {
        const next = points[(i + 1) % num];
        ctx.quadraticCurveTo(points[i].x, points[i].y, (points[i].x + next.x) / 2, (points[i].y + next.y) / 2);
      }
      ctx.closePath();
    }
    function drawFrame(snap = false) {
      const rect = canvas.getBoundingClientRect();
      const w = rect.width || 240;
      const h = rect.height || 240;
      if (w !== lastWidth || h !== lastHeight) {
        const dpr = window.devicePixelRatio || 1;
        canvas.width = w * dpr;
        canvas.height = h * dpr;
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.scale(dpr, dpr);
        lastWidth = w;
        lastHeight = h;
      }
      const cx = w / 2;
      const cy = h / 2;
      const baseScale = Math.min(w, h) / 240;
      ctx.clearRect(0, 0, w, h);
      const vol = volume;
      let targetDt = 8e-3;
      if (status === "paused") targetDt = 2e-3;
      else if (status === "connecting") targetDt = 0.012;
      else if (speaker !== "none") targetDt = 0.012 + (vol - 1) * 0.03;
      let targetBaseRadius = 64 * baseScale;
      if (status === "connecting") targetBaseRadius = (58 + Math.sin(t * 1.5) * 1.5) * baseScale;
      else if (speaker !== "none") targetBaseRadius = (62 + (vol - 1) * 22) * baseScale;
      else targetBaseRadius = (64 + Math.sin(t * 0.8) * 1) * baseScale;
      let targetDistortion = 0.015;
      if (status === "paused") targetDistortion = 5e-3;
      else if (status === "connecting") targetDistortion = 0.01;
      else if (speaker === "model") targetDistortion = 0.03 + (vol - 1) * 0.06;
      else if (speaker === "client") targetDistortion = 0.035 + (vol - 1) * 0.08;
      renderedBaseRadius = snap ? targetBaseRadius : lerpVal(renderedBaseRadius, targetBaseRadius, 0.07);
      renderedDistortion = snap ? targetDistortion : lerpVal(renderedDistortion, targetDistortion, 0.07);
      renderedDt = snap ? targetDt : lerpVal(renderedDt, targetDt, 0.06);
      t += renderedDt;
      let target = activePalette();
      const colorSpeed = snap ? 1 : void 0;
      const alphaSpeed = snap ? 1 : 0.05;
      current.c0 = lerpRGB(current.c0, target.c0, colorSpeed);
      current.c1 = lerpRGB(current.c1, target.c1, colorSpeed);
      current.c2 = lerpRGB(current.c2, target.c2, colorSpeed);
      current.c3 = lerpRGB(current.c3, target.c3, colorSpeed);
      current.glow = lerpRGB(current.glow, target.glow, colorSpeed);
      current.glowAlpha = lerpVal(current.glowAlpha, target.glowAlpha, alphaSpeed);
      current.node1 = lerpRGB(current.node1, target.node1, colorSpeed);
      current.node1Alpha = lerpVal(current.node1Alpha, target.node1Alpha, alphaSpeed);
      current.node2 = lerpRGB(current.node2, target.node2, colorSpeed);
      current.node2Alpha = lerpVal(current.node2Alpha, target.node2Alpha, alphaSpeed);
      current.wave = lerpRGB(current.wave, target.wave, colorSpeed);
      current.waveAlpha = lerpVal(current.waveAlpha, target.waveAlpha, alphaSpeed);
      current.spark = lerpRGB(current.spark, target.spark, colorSpeed);
      ctx.save();
      const outerGlow = ctx.createRadialGradient(cx, cy, renderedBaseRadius * 0.5, cx, cy, renderedBaseRadius * 1.5);
      outerGlow.addColorStop(0, rgba(current.glow, current.glowAlpha));
      outerGlow.addColorStop(1, "rgba(255,255,255,0)");
      ctx.fillStyle = outerGlow;
      ctx.beginPath();
      ctx.arc(cx, cy, renderedBaseRadius * 1.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
      if (status === "connecting") {
        ctx.save();
        ctx.translate(cx, cy);
        ctx.rotate(t * 0.6);
        ctx.beginPath();
        ctx.arc(0, 0, renderedBaseRadius * 1.35, 0, Math.PI * 2);
        ctx.strokeStyle = rgba(current.glow, current.glowAlpha * 2.5);
        ctx.lineWidth = 1.5 * baseScale;
        ctx.setLineDash([4 * baseScale, 10 * baseScale]);
        ctx.stroke();
        ctx.restore();
      }
      if (status !== "paused") {
        ctx.save();
        traceShape(wobblyPoints(cx, cy, renderedBaseRadius * 1.05, 8, t + 2.5, renderedDistortion * 0.65));
        ctx.fillStyle = rgba(current.glow, current.glowAlpha * 0.7);
        ctx.fill();
        ctx.restore();
      }
      ctx.save();
      traceShape(wobblyPoints(cx, cy, renderedBaseRadius * 0.96, 8, t, renderedDistortion));
      const gradX = cx - renderedBaseRadius * 0.16 + Math.sin(t * 0.7) * 3 * baseScale;
      const gradY = cy - renderedBaseRadius * 0.16 + Math.cos(t * 0.7) * 3 * baseScale;
      const coreGrad = ctx.createRadialGradient(gradX, gradY, renderedBaseRadius * 0.05, cx, cy, renderedBaseRadius * 1.15);
      coreGrad.addColorStop(0, rgba(current.c0));
      coreGrad.addColorStop(0.3, rgba(current.c1));
      coreGrad.addColorStop(0.8, rgba(current.c2));
      coreGrad.addColorStop(1, rgba(current.c3));
      ctx.fillStyle = coreGrad;
      ctx.shadowColor = rgba(current.c2, 0.25);
      ctx.shadowBlur = 12 * baseScale;
      ctx.fill();
      ctx.shadowBlur = 0;
      ctx.globalCompositeOperation = "source-atop";
      if (status !== "paused") {
        const s1x = cx + Math.sin(t * 1.1) * renderedBaseRadius * 0.28;
        const s1y = cy + Math.cos(t * 0.8) * renderedBaseRadius * 0.28;
        const n1 = ctx.createRadialGradient(s1x, s1y, 2 * baseScale, s1x, s1y, renderedBaseRadius * 0.52);
        n1.addColorStop(0, rgba(current.node1, current.node1Alpha));
        n1.addColorStop(1, "rgba(255,255,255,0)");
        ctx.fillStyle = n1;
        ctx.beginPath();
        ctx.arc(s1x, s1y, renderedBaseRadius * 0.52, 0, Math.PI * 2);
        ctx.fill();
        const s2x = cx + Math.cos(t * 1.3 + 1.5) * renderedBaseRadius * 0.22;
        const s2y = cy + Math.sin(t * 0.9 + 0.5) * renderedBaseRadius * 0.22;
        const n2 = ctx.createRadialGradient(s2x, s2y, 2 * baseScale, s2x, s2y, renderedBaseRadius * 0.42);
        n2.addColorStop(0, rgba(current.node2, current.node2Alpha));
        n2.addColorStop(1, "rgba(255,255,255,0)");
        ctx.fillStyle = n2;
        ctx.beginPath();
        ctx.arc(s2x, s2y, renderedBaseRadius * 0.42, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.beginPath();
      const amplitude = (vol - 1) * renderedBaseRadius * 0.38 + (speaker !== "none" ? 5 : 2) * baseScale;
      const frequency = 0.08 + (vol - 1) * 0.04;
      for (let i = 0; i <= 80; i++) {
        const xOffset = -renderedBaseRadius + i / 80 * (renderedBaseRadius * 2);
        const damp = Math.cos(xOffset / renderedBaseRadius * (Math.PI / 2));
        const y = cy + Math.sin(xOffset * frequency + t * 4) * amplitude * damp;
        if (i === 0) ctx.moveTo(cx + xOffset, y);
        else ctx.lineTo(cx + xOffset, y);
      }
      ctx.strokeStyle = rgba(current.wave, current.waveAlpha);
      ctx.lineWidth = (speaker !== "none" ? 2 : 1.2) * baseScale;
      ctx.stroke();
      ctx.globalCompositeOperation = "source-over";
      ctx.restore();
      ctx.save();
      const specX = cx - renderedBaseRadius * 0.32;
      const specY = cy - renderedBaseRadius * 0.32;
      const specRad = renderedBaseRadius * 0.2;
      const spec = ctx.createRadialGradient(specX, specY, 0, specX, specY, specRad);
      spec.addColorStop(0, "rgba(255,255,255,0.6)");
      spec.addColorStop(0.3, "rgba(255,255,255,0.25)");
      spec.addColorStop(1, "rgba(255,255,255,0)");
      ctx.fillStyle = spec;
      ctx.beginPath();
      ctx.arc(specX, specY, specRad, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
      if (!snap && !reduceMotion && speaker !== "none" && vol > 1.03 && Math.random() < 0.22) {
        const angle = Math.random() * Math.PI * 2;
        const speed = (0.5 + Math.random() * 1.2) * baseScale;
        sparks.push({
          x: cx + Math.cos(angle) * renderedBaseRadius * 0.8,
          y: cy + Math.sin(angle) * renderedBaseRadius * 0.8,
          vx: Math.cos(angle) * speed,
          vy: Math.sin(angle) * speed - 0.2 * baseScale,
          radius: (1.2 + Math.random() * 2.5) * baseScale,
          alpha: 0.8,
          color: rgba(current.spark, 0.8),
          life: 45 + Math.floor(Math.random() * 25),
          maxLife: 70
        });
      }
      const alive = [];
      for (const p of sparks) {
        p.x += p.vx;
        p.y += p.vy;
        p.vx += (Math.random() - 0.5) * 0.05 * baseScale;
        p.vy -= 0.01 * baseScale;
        p.life--;
        p.alpha = Math.max(0, p.life / p.maxLife) * 0.75;
        if (p.life > 0) alive.push(p);
      }
      sparks = alive;
      for (const sp of sparks) {
        ctx.save();
        const sparkGrad = ctx.createRadialGradient(sp.x, sp.y, 0, sp.x, sp.y, sp.radius);
        sparkGrad.addColorStop(0, sp.color);
        sparkGrad.addColorStop(1, "rgba(255,255,255,0)");
        ctx.fillStyle = sparkGrad;
        ctx.globalAlpha = sp.alpha;
        ctx.beginPath();
        ctx.arc(sp.x, sp.y, sp.radius, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }
    }
    function render() {
      frame = 0;
      if (!running) return;
      drawFrame(reduceMotion);
      if (!reduceMotion) frame = window.requestAnimationFrame(render);
    }
    function cancelFrame() {
      if (frame) {
        window.cancelAnimationFrame(frame);
        frame = 0;
      }
    }
    const redraw = () => {
      if (!running || !reduceMotion) return;
      cancelFrame();
      drawFrame(true);
    };
    const onMotionPreferenceChange = () => {
      const next = motionQuery?.matches === true;
      if (next === reduceMotion) return;
      reduceMotion = next;
      if (reduceMotion) {
        cancelFrame();
        if (running) drawFrame(true);
      } else if (running && !frame) {
        frame = window.requestAnimationFrame(render);
      }
    };
    if (motionQuery) {
      if (typeof motionQuery.addEventListener === "function") {
        motionQuery.addEventListener("change", onMotionPreferenceChange);
      } else if (typeof motionQuery.addListener === "function") {
        motionQuery.addListener(onMotionPreferenceChange);
      }
    }
    render();
    return {
      setVolume: function(v2) {
        volume = 1 + Math.max(0, Math.min(1, v2)) * 0.6;
      },
      setSpeaker: function(s) {
        if (s === speaker) return;
        speaker = s;
        redraw();
      },
      setStatus: function(s) {
        if (s === status) return;
        status = s;
        redraw();
      },
      setAccent: function(next) {
        accent = next;
        palettes = accentPalettes(accent);
        current = clonePalette(activePalette());
        redraw();
      },
      stop: function() {
        running = false;
        cancelFrame();
        if (motionQuery) {
          if (typeof motionQuery.removeEventListener === "function") {
            motionQuery.removeEventListener("change", onMotionPreferenceChange);
          } else if (typeof motionQuery.removeListener === "function") {
            motionQuery.removeListener(onMotionPreferenceChange);
          }
        }
      }
    };
  }

  // panel/combobox.ts
  var sequence = 0;
  function uid(prefix) {
    sequence += 1;
    return `${prefix}-${sequence}`;
  }
  function findOption(options, id) {
    if (id === null) return null;
    return options.find((option) => option.id === id) ?? null;
  }
  function mountCombobox(config2) {
    const { control, kind, labelId } = config2;
    const input = kind === "editable" ? control : null;
    const toggle = config2.toggle ?? null;
    const typeAheadMode = config2.typeAhead ?? "select";
    let options = config2.options ? [...config2.options] : [];
    let value = config2.value ?? options[0]?.id ?? "";
    let expanded = false;
    let activeId = value;
    let disabled = false;
    let popup = null;
    let query = "";
    let typeBuffer = "";
    let typeTimer = null;
    control.setAttribute("role", "combobox");
    control.setAttribute("aria-haspopup", "listbox");
    control.setAttribute("aria-expanded", "false");
    control.setAttribute("aria-labelledby", labelId);
    if (input) {
      control.setAttribute("aria-autocomplete", "list");
      input.autocomplete = "off";
      if (config2.placeholder) input.placeholder = config2.placeholder;
    } else if (!control.hasAttribute("tabindex")) {
      control.setAttribute("tabindex", "0");
    }
    let valueEl = null;
    function valueNode() {
      if (valueEl) return valueEl;
      const found = control.querySelector(".cv-trigger-value");
      if (found) {
        valueEl = found;
        return found;
      }
      const created = document.createElement("span");
      created.className = "cv-trigger-value";
      control.appendChild(created);
      valueEl = created;
      return created;
    }
    function paintValue() {
      if (input) {
        if (input.value !== value) input.value = value;
        return;
      }
      const item = findOption(options, value);
      valueNode().textContent = item ? item.label : value || config2.placeholder || "Select";
    }
    function visibleOptions() {
      if (kind !== "editable") return options;
      const needle = query.trim().toLowerCase();
      if (!needle) return options;
      return options.filter(
        (option) => option.label.toLowerCase().includes(needle) || option.id.toLowerCase().includes(needle)
      );
    }
    function setActive(id) {
      activeId = id;
      if (!popup) {
        control.removeAttribute("aria-activedescendant");
        return;
      }
      const rows = Array.from(popup.querySelectorAll(".cv-option"));
      let activeRow = null;
      for (const row of rows) {
        if (id !== null && row.getAttribute("data-id") === id) {
          row.setAttribute("data-active", "true");
          activeRow = row;
        } else {
          row.removeAttribute("data-active");
        }
      }
      if (activeRow) {
        control.setAttribute("aria-activedescendant", activeRow.id);
        if (typeof activeRow.scrollIntoView === "function") {
          activeRow.scrollIntoView({ block: "nearest" });
        }
      } else {
        control.removeAttribute("aria-activedescendant");
      }
    }
    function makeRow(option, index) {
      const row = document.createElement("div");
      row.className = "cv-option";
      row.id = `${popup?.id ?? "cv-popup"}-option-${index}`;
      row.setAttribute("role", "option");
      row.setAttribute("data-id", option.id);
      row.setAttribute("aria-selected", option.id === value ? "true" : "false");
      row.title = option.label;
      const label = document.createElement("span");
      label.className = "cv-option-label";
      label.textContent = option.label;
      row.appendChild(label);
      if (option.hint) {
        const hint = document.createElement("span");
        hint.className = "cv-option-hint";
        hint.textContent = option.hint;
        row.appendChild(hint);
      }
      const check = document.createElement("span");
      check.className = "cv-check";
      check.setAttribute("aria-hidden", "true");
      check.textContent = "\u2713";
      row.appendChild(check);
      row.addEventListener("mousedown", (event) => event.preventDefault());
      row.addEventListener("pointerenter", () => {
        if (!disabled) setActive(option.id);
      });
      row.addEventListener("click", () => {
        if (!disabled) pick(option.id);
      });
      return row;
    }
    function paintOptions() {
      if (!popup) return;
      for (const child of Array.from(popup.children)) popup.removeChild(child);
      const visible = visibleOptions();
      if (visible.length === 0) {
        const empty = document.createElement("div");
        empty.className = "cv-empty";
        empty.textContent = kind === "editable" ? "No matches \u2014 the typed value is kept." : "No matches";
        popup.appendChild(empty);
        setActive(null);
        return;
      }
      visible.forEach((option, index) => popup?.appendChild(makeRow(option, index)));
      if (kind === "editable") {
        if (!findOption(visible, activeId)) activeId = null;
      } else if (!findOption(visible, activeId)) {
        activeId = visible[0]?.id ?? null;
      }
      setActive(activeId);
      if (expanded) place();
    }
    function popupHost() {
      const dialog = typeof control.closest === "function" ? control.closest('[role="dialog"]') : null;
      return dialog ?? document.body;
    }
    function place() {
      if (!popup) return;
      popup.style.maxHeight = "";
      const rect = control.getBoundingClientRect();
      const viewportWidth = window.innerWidth || document.documentElement.clientWidth || 360;
      const viewportHeight = window.innerHeight || document.documentElement.clientHeight || 640;
      const pad = 8;
      const width = Math.min(
        Math.max(Math.round(rect.width), 160),
        Math.max(160, viewportWidth - pad * 2)
      );
      popup.style.minWidth = `${width}px`;
      let left = rect.left;
      if (left + width > viewportWidth - pad) left = viewportWidth - width - pad;
      if (left < pad) left = pad;
      popup.style.left = `${Math.round(left)}px`;
      const top = rect.bottom + 4;
      popup.style.top = `${Math.round(top)}px`;
      const height = popup.offsetHeight;
      if (height > 0 && top + height > viewportHeight - pad) {
        const above = rect.top - height - 4;
        if (above >= pad) popup.style.top = `${Math.round(above)}px`;
        else popup.style.maxHeight = `${Math.max(96, viewportHeight - top - pad)}px`;
      }
    }
    function open(filtered = false) {
      if (expanded || disabled) return;
      if (input) query = filtered ? input.value : "";
      if (kind === "editable") activeId = null;
      popup = document.createElement("div");
      popup.className = "cv-popup";
      popup.id = uid("cv-popup");
      popup.setAttribute("role", "listbox");
      popup.setAttribute("aria-labelledby", labelId);
      popup.setAttribute("tabindex", "-1");
      popupHost().appendChild(popup);
      paintOptions();
      place();
      expanded = true;
      control.setAttribute("aria-expanded", "true");
      control.setAttribute("aria-controls", popup.id);
      toggle?.setAttribute("aria-expanded", "true");
    }
    function close() {
      if (!expanded) return;
      expanded = false;
      if (popup) popup.remove();
      popup = null;
      query = "";
      activeId = value;
      control.setAttribute("aria-expanded", "false");
      control.removeAttribute("aria-controls");
      control.removeAttribute("aria-activedescendant");
      toggle?.setAttribute("aria-expanded", "false");
    }
    function pick(id) {
      const item = findOption(options, id);
      if (!item || disabled) return;
      value = item.id;
      if (input) input.value = item.id;
      close();
      paintValue();
      control.focus();
      config2.onSelect?.(item.id);
    }
    function move(step) {
      const visible = visibleOptions();
      if (visible.length === 0) return;
      const index = visible.findIndex((option) => option.id === activeId);
      if (index === -1) {
        const fallback = step === "previous" || step === "last" ? visible[visible.length - 1] : visible[0];
        setActive(fallback?.id ?? null);
        return;
      }
      const nextIndex = step === "next" ? Math.min(visible.length - 1, index + 1) : step === "previous" ? Math.max(0, index - 1) : step === "first" ? 0 : visible.length - 1;
      setActive(visible[nextIndex]?.id ?? null);
    }
    function typeAhead(char) {
      typeBuffer += char.toLowerCase();
      if (typeTimer) clearTimeout(typeTimer);
      typeTimer = setTimeout(() => {
        typeBuffer = "";
      }, 600);
      let candidates = options.filter(
        (option) => option.label.toLowerCase().startsWith(typeBuffer) || option.id.toLowerCase().startsWith(typeBuffer)
      );
      if (candidates.length === 0 && typeBuffer.length > 1) {
        typeBuffer = char.toLowerCase();
        candidates = options.filter(
          (option) => option.label.toLowerCase().startsWith(typeBuffer) || option.id.toLowerCase().startsWith(typeBuffer)
        );
      }
      const match = candidates[0];
      if (!match) return;
      if (expanded) {
        setActive(match.id);
        return;
      }
      if (typeAheadMode === "highlight") {
        open();
        setActive(match.id);
        return;
      }
      value = match.id;
      paintValue();
      config2.onSelect?.(match.id);
    }
    function onKey(event) {
      if (disabled) return;
      const key = typeof event.key === "string" ? event.key : "";
      if (key === "Escape") {
        if (expanded) {
          event.preventDefault();
          event.stopPropagation();
          close();
        }
        return;
      }
      if (key === "Tab") {
        if (expanded) close();
        return;
      }
      if (kind === "editable") {
        if (key === "ArrowDown" || key === "ArrowUp") {
          event.preventDefault();
          if (!expanded) open();
          move(key === "ArrowDown" ? "next" : "previous");
          return;
        }
        if (key === "Enter" && expanded) {
          event.preventDefault();
          if (activeId !== null && findOption(visibleOptions(), activeId)) pick(activeId);
          else close();
        }
        return;
      }
      if (key === "ArrowDown" || key === "ArrowUp" || key === "Home" || key === "End") {
        event.preventDefault();
        if (!expanded) {
          open();
          if (key === "Home" || key === "End") {
            const visible = visibleOptions();
            const target = key === "Home" ? visible[0] : visible[visible.length - 1];
            setActive(target?.id ?? null);
          } else {
            move(key === "ArrowDown" ? "next" : "previous");
          }
        } else {
          move(
            key === "ArrowDown" ? "next" : key === "ArrowUp" ? "previous" : key === "Home" ? "first" : "last"
          );
        }
        return;
      }
      if (key === "Enter" || key === " ") {
        event.preventDefault();
        if (!expanded) open();
        else if (activeId !== null) pick(activeId);
        return;
      }
      if (key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) {
        event.preventDefault();
        typeAhead(key);
      }
    }
    function onInput() {
      if (disabled || !input) return;
      value = input.value;
      query = input.value;
      if (!expanded) open(true);
      else paintOptions();
    }
    function onFocusOut(event) {
      if (!expanded) return;
      const to = event.relatedTarget;
      if (to && (control.contains(to) || popup && popup.contains(to))) return;
      close();
    }
    control.addEventListener("keydown", onKey);
    control.addEventListener("focusout", onFocusOut);
    if (kind === "choice") {
      control.addEventListener("click", () => {
        if (disabled) return;
        control.focus();
        if (expanded) close();
        else open();
      });
    } else {
      control.addEventListener("input", onInput);
      control.addEventListener("click", () => {
        if (disabled) return;
        if (!expanded) open();
      });
    }
    if (toggle) {
      toggle.addEventListener("mousedown", (event) => event.preventDefault());
      toggle.addEventListener("click", () => {
        if (disabled) return;
        if (expanded) close();
        else {
          open();
          control.focus();
        }
      });
    }
    document.addEventListener(
      "pointerdown",
      (event) => {
        if (!expanded) return;
        const target = event.target;
        if (target && (control.contains(target) || popup && popup.contains(target))) return;
        if (target && toggle?.contains(target)) return;
        close();
      },
      true
    );
    window.addEventListener("resize", () => {
      if (expanded) close();
    });
    window.addEventListener(
      "scroll",
      (event) => {
        if (!expanded) return;
        const target = event.target;
        if (popup && target && popup.contains(target)) return;
        close();
      },
      true
    );
    function setValue(next) {
      value = next;
      if (!expanded) activeId = next;
      paintValue();
      if (expanded) paintOptions();
    }
    function setOptions(next) {
      options = [...next];
      if (expanded) paintOptions();
      else paintValue();
    }
    function setDisabled(next) {
      disabled = next;
      if (next) control.setAttribute("aria-disabled", "true");
      else control.removeAttribute("aria-disabled");
      control.classList.toggle("is-disabled", next);
      if (input) input.disabled = next;
      else control.setAttribute("tabindex", next ? "-1" : "0");
      if (toggle) toggle.disabled = next;
      if (next) close();
    }
    if (kind === "choice") {
      Object.defineProperty(control, "value", {
        configurable: true,
        get: () => value,
        set: (next) => setValue(String(next ?? ""))
      });
      Object.defineProperty(control, "disabled", {
        configurable: true,
        get: () => disabled,
        set: (next) => setDisabled(Boolean(next))
      });
    }
    paintValue();
    return {
      setValue,
      getValue: () => value,
      setOptions,
      setDisabled,
      close,
      isOpen: () => expanded
    };
  }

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

  // shared/selector-options.ts
  var MODEL_SUGGESTIONS = {
    "gemini-live": [
      "gemini-3.8-live",
      "gemini-3.8-live-extended-thinking",
      "gemini-3.1-flash-live-preview"
    ],
    "openai-realtime": ["gpt-realtime"]
  };
  var VOICE_SUGGESTIONS = {
    "gemini-live": ["Puck", "Charon", "Aoede", "Fenrir", "Kore"],
    "openai-realtime": ["marin"]
  };

  // shared/protocol.ts
  var PROVIDER_IDS = ["gemini-live", "openai-realtime"];
  var PROVIDER_LABELS = {
    "gemini-live": "Gemini",
    "openai-realtime": "OpenAI",
    composed: "Composed"
  };
  var SCOPE_CONFIRMATION_CAPABILITY = "scope-confirmation.v1";
  var TOOL_SETTLEMENT_CAPABILITY = "tool-settlement.v1";
  var POSITION_REPAIR_CAPABILITY = "position-repair.v2";
  var SCOPE_MODES = ["session", "project", "workspace"];
  function defaultSessionScope(directory = null) {
    return { mode: "session", sessionId: null, directory };
  }
  function sameScope(a, b) {
    return a.mode === b.mode && a.sessionId === b.sessionId && a.directory === b.directory;
  }
  function validateCallScope(value) {
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
      return { ok: false, field: "scope", message: "`scope` must be an object." };
    }
    const record = value;
    const mode = record.mode;
    if (mode !== "session" && mode !== "project" && mode !== "workspace") {
      return { ok: false, field: "scope.mode", message: "`scope.mode` must be session, project or workspace." };
    }
    const rawSession = record.sessionId;
    if (rawSession !== null && rawSession !== void 0 && typeof rawSession !== "string") {
      return { ok: false, field: "scope.sessionId", message: "`scope.sessionId` must be a string or null." };
    }
    const rawDirectory = record.directory;
    if (rawDirectory !== null && rawDirectory !== void 0 && typeof rawDirectory !== "string") {
      return { ok: false, field: "scope.directory", message: "`scope.directory` must be a string or null." };
    }
    const sessionId = typeof rawSession === "string" ? rawSession.trim() : null;
    if (sessionId !== null && (sessionId.length === 0 || sessionId.length > 256)) {
      return { ok: false, field: "scope.sessionId", message: "`scope.sessionId` must be 1\u2013256 characters or null." };
    }
    const directory = typeof rawDirectory === "string" ? rawDirectory.trim() : null;
    if (directory !== null && directory.length > 4096) {
      return { ok: false, field: "scope.directory", message: "`scope.directory` is too long." };
    }
    if (mode === "project" && (directory === null || directory.length === 0)) {
      return { ok: false, field: "scope.directory", message: "Project scope needs a project directory." };
    }
    if (mode === "workspace") {
      return { ok: true, scope: { mode, sessionId: null, directory } };
    }
    if (mode === "project") {
      return { ok: true, scope: { mode, sessionId: null, directory } };
    }
    return { ok: true, scope: { mode, sessionId, directory } };
  }
  var LIMITS = {
    uplinkChunkMs: 200,
    downlinkQueueMs: 4e3,
    downlinkQueueBytes: 384e3,
    panelToolTimeoutMs: 4e3,
    pollWaitMaxMs: 5e3,
    eventRingSize: 200,
    panelLeaseTtlMs: 1e4,
    controlBodyMaxBytes: 65536
  };

  // panel/copy.ts
  function providerErrorCopy(code, provider) {
    switch (code) {
      // G8: "that action is not available here", not "this provider is not in
      // this build" — the user never sees a provider as a build artefact.
      case "NOT_IMPLEMENTED":
        return { headline: "That action is not available here.", retry: false, silent: false };
      case "INVALID_CONFIG":
        return { headline: "That setting is not valid.", retry: false, silent: false };
      case "MISSING_KEY":
        return {
          headline: `No ${provider ? PROVIDER_LABELS[provider] : "provider"} key is set.`,
          retry: false,
          silent: false
        };
      case "UNAUTHORIZED":
        return { headline: "The provider rejected the key.", retry: false, silent: false };
      case "PAYMENT_REQUIRED":
        return { headline: "The provider account has no credit.", retry: false, silent: false };
      case "RATE_LIMITED":
        return { headline: "Rate limited. Try again in a few seconds.", retry: true, silent: false };
      case "UPSTREAM_UNAVAILABLE":
        return { headline: "The provider is unreachable.", retry: true, silent: false };
      case "SESSION_LIMIT":
        return { headline: "Too many calls are open on that account.", retry: false, silent: false };
      case "SESSION_EXPIRED":
        return { headline: "The call timed out.", retry: true, silent: false };
      case "AUDIO_FORMAT":
        return { headline: "Audio format rejected.", retry: false, silent: false };
      case "FRAME_TOO_LARGE":
        return { headline: "Audio chunk too large.", retry: false, silent: false };
      // §8.1: a per-tool line, never a banner. The model says the tool failed.
      case "TOOL_FAILED":
        return { headline: "A tool failed.", retry: false, silent: true };
      // §8.1: user-caused; nothing is shown.
      case "ABORTED":
        return { headline: "", retry: false, silent: true };
      case "UNKNOWN":
        return { headline: "Something went wrong.", retry: true, silent: false };
      // §13.2 G7: a screen action the service already abandoned is a durable
      // line with no Retry — `retryable:true` means the user may ask again.
      case "TOOL_TIMEOUT":
        return { headline: "The window did not answer in time.", retry: false, silent: false, logOnly: true };
      // §13.2 G8: the pair is reachable with TOOL_TIMEOUT and must not produce a
      // second line for the same event.
      case "TOOL_UNKNOWN_CALL":
        return { headline: "", retry: false, silent: true };
      case "TOOL_OUTPUT_INVALID":
        return { headline: "ChamberVoice could not send that request.", retry: false, silent: true };
      case "CONFIG_FIELD_REFUSED":
        return { headline: "That setting is not accepted.", retry: false, silent: false };
      case "CONFIG_LOCKED":
        return { headline: "This cannot change during a call.", retry: false, silent: false };
      case "CALL_BUSY":
        return { headline: "A call is already open.", retry: false, silent: false };
      case "NO_CALL":
        return { headline: "There is no call to change.", retry: false, silent: false };
      case "SUPERSEDED":
        return { headline: "Another ChamberVoice window took over.", retry: false, silent: false };
      case "BAD_REQUEST":
        return { headline: "ChamberVoice could not send that request.", retry: false, silent: false };
      case "NOT_FOUND":
        return { headline: "ChamberVoice does not handle that request.", retry: false, silent: false };
      case "INTERNAL":
        return { headline: "ChamberVoice could not answer that request. Try again.", retry: true, silent: false };
      case "PANEL_UPDATE_REQUIRED":
        return {
          headline: "This ChamberVoice window is out of date. Reload it before making a call.",
          retry: false,
          silent: false
        };
      case "UNAUTHENTICATED":
        return { headline: "ChamberVoice could not confirm this request. Reload the window and try again.", retry: false, silent: false };
      case "SERVICE_UNAVAILABLE":
        return { headline: "ChamberVoice is not running.", retry: true, silent: false };
      default:
        return { headline: "Something went wrong.", retry: false, silent: false };
    }
  }
  var SUPERSEDED_SENTENCE = providerErrorCopy("SUPERSEDED", null).headline;
  var PANEL_UPDATE_REQUIRED_SENTENCE = providerErrorCopy("PANEL_UPDATE_REQUIRED", null).headline;
  var SERVICE_UPDATE_REQUIRED_SENTENCE = "This ChamberVoice service is out of date. Update it before making a call.";
  var MIC_ERRORS = {
    UNSUPPORTED: {
      sentence: "This OpenChamber build cannot give ChamberVoice the microphone.",
      retry: false
    },
    DENIED: {
      sentence: "Microphone access was refused. Allow it in system settings, then press Connect again.",
      retry: true
    },
    NOT_GRANTED: {
      sentence: "ChamberVoice is not allowed to use the microphone. Approve it in the extension's permissions.",
      retry: false
    },
    NOT_FOUND: {
      sentence: "No microphone found. Connect one, then press Connect again.",
      retry: true
    },
    HOST_REJECTED: {
      sentence: "The microphone is already in use by another ChamberVoice surface. Close it and retry.",
      retry: true
    },
    HOST_TIMEOUT: {
      sentence: "OpenChamber did not answer. The call was not started.",
      retry: true
    },
    DISCONNECTED: {
      sentence: "Lost the connection to OpenChamber.",
      retry: true
    },
    // INVENTED: not one of §8.2's seven. The host microphone opened and the
    // capture graph did not start, which is a connected-and-silent call; it is
    // reported here rather than left as a microphone that never posts.
    NOT_RUNNING: {
      sentence: "The microphone could not start. Check your audio settings, then press Connect again.",
      retry: true
    }
  };
  var MIC_ERROR_CODES = Object.keys(MIC_ERRORS);
  var MIC_UNKNOWN = {
    sentence: "The microphone could not be opened.",
    retry: true
  };
  function micErrorCopy(code) {
    if (code && MIC_ERRORS[code]) return MIC_ERRORS[code];
    return MIC_UNKNOWN;
  }
  function formatUsageCost(usage) {
    if (!usage) return "\u2014";
    const hasUsage = usage.totalTokens > 0 || usage.inputTextTokens > 0 || usage.inputAudioTokens > 0 || usage.outputTextTokens > 0 || usage.outputAudioTokens > 0 || usage.durationMs > 0;
    if (!hasUsage) return "\u2014";
    if (usage.costUsd === 0) return "Not priced";
    const amount = `$${usage.costUsd.toFixed(4)}`;
    return usage.breakdown !== void 0 ? `${amount} voice only` : amount;
  }
  var PANEL_COPY = {
    idle: "Microphone is off.",
    listening: "Listening.",
    /**
     * The service created this call muted because another live call had its
     * microphone open. The host gives a frame no device identity, so the panel
     * cannot know whether the two windows share one input or use two; the line
     * states what is true in both cases and makes Unmute the explicit choice.
     */
    microphoneShared: "Another call has its microphone on. Unmute to use this input too; a shared input reaches both calls.",
    muted: "Microphone muted.",
    standby: "Standing by.",
    connected: "Connected.",
    connecting: "Connecting\u2026",
    speaking: "Assistant speaking.",
    disconnecting: "Ending call\u2026",
    callEnded: "The call ended. Press Call to start again.",
    connectionLost: "Connection lost.",
    connectionUnknown: "Could not confirm the call state. Hang up if the call is silent.",
    degraded: "Connection degraded. Audio may be interrupted.",
    degradedStatus: "Connection degraded.",
    call: "Call",
    hangUp: "Hang up",
    chooseProvider: "Choose a provider in Settings before connecting.",
    chooseModel: "Set a model in Settings before connecting.",
    restoreFailed: "The saved setup could not be restored. Open Settings and save it again.",
    networkSlow: "Network slow: microphone audio is delayed.",
    /**
     * No capture frame reached the panel while the call was open. The panel has
     * already tried to resume the context; the sentence names what is known and
     * offers the only action the person has.
     */
    micStalled: "The microphone stopped sending audio. Check the input device and reconnect if it stays silent.",
    /**
     * Frames arrived, but every sample was exactly zero. This is not "muted" and
     * not "the device is broken": neither is knowable here.
     */
    micSilent: "The microphone is not picking up sound. Check the input device is connected and not covered.",
    /** Accepted by the service but not handed to the provider (a degraded call). */
    micNotForwarded: "Microphone audio is not reaching the model.",
    /** Drop-oldest past the six-second ceiling: the count and duration are measured. */
    uplinkDropped: (count, ms) => `Microphone audio dropped: ${count} chunk${count === 1 ? "" : "s"} (${(ms / 1e3).toFixed(1)} s) could not be sent.`,
    reconnecting: "Reconnecting\u2026",
    /** Reply audio the service had to drop before this window read it. */
    audioGap: (n) => `Reply audio gap: ${n} chunk${n === 1 ? "" : "s"} lost.`,
    /**
     * Reply audio that cannot be replayed and cannot be counted: a deliberate
     * teardown left a tail unread, the backlog outgrew the service's memory, or
     * the service restarted under this window. Saying "some" is the honest form;
     * a number here would be invented.
     */
    audioGapUnknown: "Reply audio gap: some reply speech could not be replayed.",
    unsupportedTool: "That action is not available on this screen.",
    toolMoved: (title) => `Moved to "${title}".`,
    /**
     * The authorized move ran, but the window or the call changed while the host
     * was opening. The open is reportable; the title is not repeated, because
     * the reach that made it visible may be gone. It does not claim a scope
     * change it cannot observe.
     */
    toolOpened: "The requested session was opened.",
    /**
     * A `show` whose position or reach this window cannot confirm: the record
     * arrived without one, or named one it has not adopted. Saying "the window
     * moved" would assert a move that has not been proved, so it does not.
     */
    toolUnconfirmed: "I could not confirm this request still matches your window. Your screen did not move.",
    toolMoveFailed: "I could not confirm that your screen moved.",
    standbyOn: (minutes) => `Standing by for ${minutes} minutes.`,
    standbyOff: "Back on.",
    standbyFailed: "I could not change the standby state.",
    stopNoCall: "There is no call to stop.",
    /**
     * The per-call boundary (see `shared/protocol.ts` `CallScope`). These label
     * the control and the target it names; the service enforces, the panel shows.
     */
    scopeEverything: "every project",
    scopeNoSession: "no session open",
    scopeNoProject: "no project open",
    /** The target when the service cannot enforce any boundary: not a scope claim. */
    scopeUnavailable: "scope unavailable",
    scopeProjectUnavailable: "This window has no project open, so the call cannot be scoped to a project.",
    scopeRefused: "The call kept its previous scope: the window did not accept the change.",
    scopeChanged: "The call changed what it can reach before your screen could move.",
    /**
     * A move decided before the person moved this window. It is not a reach
     * change: in project scope the call may read exactly what it read before,
     * so `scopeChanged` would be false. It names no session.
     */
    windowMoved: "The window moved and this request no longer matches it. Your screen did not move.",
    /** INVENTED: the visible sentence under the control, before any call exists. */
    scopeHint: "What this call can read and act on.",
    /** While a choice is on its way: the control shows it, the target still names what holds. */
    scopePending: "Changing what this call can reach\u2026",
    /** A selection that keeps the boundary already confirmed, sent to overrule an older write. */
    scopeHolding: "Confirming the current boundary with the service\u2026",
    /** The target's tag when a write may have applied and no answer says which boundary holds. */
    scopeUnconfirmedTag: "not confirmed",
    /** The notice when neither the write's reply nor an authoritative read arrived. */
    scopeUnconfirmed: "I could not confirm the change. The scope shown is the last one the service confirmed, and the real boundary may already be different.",
    /** The bar's own explanation of the same state. */
    scopeUnconfirmedHint: "The last confirmed boundary, not a guarantee: a change may still be on its way or may have failed."
  };

  // panel/protocol.ts
  var ApiError = class extends Error {
    code;
    retryable;
    field;
    status;
    constructor(code, message, retryable, status, field2) {
      super(message);
      this.name = "ApiError";
      this.code = code;
      this.retryable = retryable;
      this.field = field2;
      this.status = status;
    }
  };
  var TransportError = class extends Error {
    /** The host's own code when it gave one, so a caller can tell a timeout apart. */
    code;
    constructor(code, message) {
      super(message);
      this.name = "TransportError";
      this.code = code;
    }
  };
  function isServiceErrorCode(value) {
    return typeof value === "string" && value.length > 0;
  }
  function parseErrorBody(status, body) {
    let parsed;
    try {
      parsed = body ? JSON.parse(body) : null;
    } catch {
      parsed = null;
    }
    if (parsed && typeof parsed === "object") {
      const candidate = parsed;
      if (isServiceErrorCode(candidate.code)) {
        return new ApiError(
          candidate.code,
          typeof candidate.message === "string" ? candidate.message : "",
          candidate.retryable === true,
          status,
          typeof candidate.field === "string" ? candidate.field : void 0
        );
      }
      if (typeof candidate.error === "string") {
        return new ApiError("INTERNAL", candidate.error, false, status);
      }
    }
    return new ApiError("INTERNAL", `ChamberVoice sent an unexpected answer (HTTP ${status}).`, false, status);
  }
  function parseOkBody(path, body) {
    try {
      return JSON.parse(body);
    } catch {
      throw new TransportError("BAD_RESPONSE", `The service sent an unreadable reply to ${path}.`);
    }
  }
  var PanelApi = class {
    transport;
    /** §13.2 G13: this window's id, mirrored into the query of the three routes. */
    panelId = "";
    constructor(transport) {
      this.transport = transport;
    }
    /**
     * §13.2 G13. The SDK's `service-request` envelope carries no headers
     * (`sdk/dist/protocol.js:387-392`), so identity travels as `query.panel`.
     * The service reads it as the caller id and supersedes by comparison.
     */
    setPanelId(panelId) {
      this.panelId = panelId;
    }
    /** The identity query merged into a route's own query. */
    identify(query) {
      return { ...query ?? {}, panel: this.panelId };
    }
    async call(call) {
      try {
        return await this.transport(call);
      } catch (err) {
        const code = typeof err?.code === "string" ? err.code : "REQUEST_FAILED";
        const message = err?.message || "The service did not answer.";
        throw new TransportError(code, message);
      }
    }
    async request(call) {
      const result = await this.call(call);
      if (result.status === 200) return parseOkBody(call.path, result.body);
      throw parseErrorBody(result.status, result.body);
    }
    /**
     * §4.1. Readiness only: no provider, no settings, no allocation. Not used to
     * poll. The panel reads it once before attach as its scope-enforcement proof;
     * a 200 whose `scopeConfirmation` is absent or different is a service too old
     * to enforce a per-call boundary.
     */
    health() {
      return this.request({ method: "GET", path: "/health" });
    }
    /**
     * §4.2. The one state read on open.
     *
     * Carries the window id: the service answers with *this* window's call, never
     * a neighbour's. The read itself renews nothing — presence is renewed by the
     * routes the panel actually uses continuously.
     */
    status() {
      return this.request({ method: "GET", path: "/status", query: this.identify() });
    }
    /**
     * §4.4. The single downlink stream. One call at a time, always, and it is the
     * only route that consumes the queue.
     */
    events(since, timeoutMs) {
      return this.request({
        method: "GET",
        path: "/audio/events",
        query: this.identify({ since: String(since), wait: "true", timeout: String(timeoutMs) })
      });
    }
    /** §4.5. One route, nine actions; the reply's `action` narrows the type. */
    control(request) {
      return this.request({
        method: "POST",
        path: "/control",
        query: this.identify(),
        body: JSON.stringify(request)
      });
    }
    /** §4.3. Uplink audio. The reply never carries events (§7.4). */
    audioInput(request) {
      return this.request({
        method: "POST",
        path: "/audio/input",
        query: this.identify(),
        body: JSON.stringify(request)
      });
    }
  };

  // panel/audio-player.ts
  var PLAYBACK_LOOKAHEAD_S = 0.08;
  var AudioPlayer = class {
    audioCtx = null;
    nextPlayTime = 0;
    activeSources = [];
    /** The reply each scheduled source speaks for, so `heldTurns` can name it. */
    sourceTurns = /* @__PURE__ */ new Map();
    /** When each scheduled source ends, so cutting one can reschedule the rest. */
    sourceEnds = /* @__PURE__ */ new Map();
    queue = [];
    options;
    outputGain = null;
    /** Every record with `gen` below this floor is stale (§6.1 step 3). */
    genFloor = 0;
    /**
     * Bumped by `stopAndDiscard()`. A source scheduled before the bump belongs to
     * the call that ended; its `onended` must not pump anything afterwards.
     */
    playbackEpoch = 0;
    constructor(options) {
      this.options = options;
    }
    ensureAudioContext() {
      if (!this.audioCtx || this.audioCtx.state === "closed") {
        this.audioCtx = this.options.createContext ? this.options.createContext() : new AudioContext();
        this.outputGain = this.audioCtx.createGain();
        this.outputGain.connect(this.audioCtx.destination);
      }
      if (this.audioCtx.state === "suspended" && this.audioCtx.resume) {
        void this.audioCtx.resume();
      }
      return this.audioCtx;
    }
    /** Chunks decoded and waiting for their slot. */
    get queued() {
      return this.queue.length;
    }
    get isPlaying() {
      return this.activeSources.length > 0;
    }
    /**
     * Accept one record. Returns false when it belongs to an interrupted
     * generation and was dropped without being scheduled.
     */
    play(record) {
      if (record.gen < this.genFloor) return false;
      let samples;
      try {
        samples = decodePcm16(record.pcmBase64);
      } catch {
        return false;
      }
      if (samples.length < 48) return false;
      const rate = record.sampleRate > 0 ? record.sampleRate : 24e3;
      this.queue.push({
        gen: record.gen,
        samples,
        sampleRate: rate,
        duration: samples.length / rate,
        ...record.turnId ? { turnId: record.turnId } : {}
      });
      this.pump();
      return true;
    }
    /**
     * The replies this player still holds: decoded chunks waiting for a slot,
     * plus sources already scheduled or sounding. A provider `turn_complete` does
     * not remove a reply from this set — only playing it out or stopping it does.
     */
    heldTurns() {
      const turns = /* @__PURE__ */ new Set();
      for (const item of this.queue) {
        if (item.turnId) turns.add(item.turnId);
      }
      for (const turnId of this.sourceTurns.values()) turns.add(turnId);
      return turns;
    }
    /** Schedule whatever fits inside the lookahead horizon. */
    pump(resume = false) {
      if (this.queue.length === 0) return;
      let ctx;
      try {
        ctx = this.ensureAudioContext();
      } catch (err) {
        console.error("[AudioPlayer] no audio context:", err?.message);
        return;
      }
      const now = ctx.currentTime;
      if (this.nextPlayTime < now) {
        this.nextPlayTime = resume ? now : now + PLAYBACK_LOOKAHEAD_S;
      }
      while (this.queue.length > 0 && this.nextPlayTime <= now + PLAYBACK_LOOKAHEAD_S) {
        const next = this.queue.shift();
        if (!next) break;
        if (next.gen < this.genFloor) continue;
        this.schedule(ctx, next);
      }
    }
    schedule(ctx, item) {
      try {
        const audioBuffer = ctx.createBuffer(1, item.samples.length, item.sampleRate);
        audioBuffer.copyToChannel(item.samples, 0);
        let sum = 0;
        for (let i = 0; i < item.samples.length; i++) sum += item.samples[i] * item.samples[i];
        const rms = Math.sqrt(sum / item.samples.length);
        this.options.onVolumeChange?.(Math.min(1, rms * 4));
        const source = ctx.createBufferSource();
        source.buffer = audioBuffer;
        if (this.outputGain) source.connect(this.outputGain);
        else source.connect(ctx.destination);
        source.start(this.nextPlayTime);
        this.activeSources.push(source);
        if (item.turnId) this.sourceTurns.set(source, item.turnId);
        this.options.onPlaybackStateChange?.(true);
        this.nextPlayTime += item.duration;
        this.sourceEnds.set(source, this.nextPlayTime);
        const epoch = this.playbackEpoch;
        source.onended = () => {
          this.sourceTurns.delete(source);
          this.sourceEnds.delete(source);
          if (epoch !== this.playbackEpoch) return;
          const idx = this.activeSources.indexOf(source);
          if (idx !== -1) this.activeSources.splice(idx, 1);
          if (this.activeSources.length === 0) {
            this.options.onPlaybackStateChange?.(false);
            this.options.onVolumeChange?.(0);
          }
          this.pump(true);
        };
      } catch (err) {
        console.error("[AudioPlayer] scheduling failed:", err?.message);
      }
    }
    /**
     * End the call's audio completely: drop every chunk still waiting for a slot,
     * then stop the scheduled sources. The queue goes first because `stop()` fires
     * a real `ended` event for each stopped source, and an `ended` callback that
     * finds those chunks would schedule them again — audio from the ended call
     * playing after teardown.
     *
     * Unlike `dropBelow()`, this does not move the generation floor: the next call
     * may legitimately start at the same generation, and discarding is about this
     * call's bytes, not about rejecting a newer record.
     */
    stopAndDiscard() {
      this.queue = [];
      this.playbackEpoch += 1;
      this.stopPlayback();
    }
    /**
     * §6.1 step 2: stop every scheduled source. The decode queue is left for
     * `dropBelow()` to prune, so the two steps stay separately observable.
     */
    stopPlayback() {
      for (const source of this.activeSources) {
        try {
          source.stop();
          source.disconnect();
        } catch {
        }
      }
      this.activeSources = [];
      this.sourceTurns.clear();
      this.sourceEnds.clear();
      if (this.audioCtx) this.nextPlayTime = this.audioCtx.currentTime;
      this.options.onPlaybackStateChange?.(false);
      this.options.onVolumeChange?.(0);
    }
    /**
     * Cut exactly the named replies: discard their queued chunks and stop the
     * sources that speak for them. A reply that was not named keeps playing and
     * stays queued, which is what a Stop that knows what it held must not touch —
     * the provider may already be generating a newer reply the panel did not
     * receive. Returns how many queued chunks were dropped.
     */
    stopTurns(turnIds) {
      const before = this.queue.length;
      this.queue = this.queue.filter((item) => !(item.turnId && turnIds.has(item.turnId)));
      const kept = [];
      let stoppedAny = false;
      for (const source of this.activeSources) {
        const turnId = this.sourceTurns.get(source);
        if (turnId && turnIds.has(turnId)) {
          this.sourceTurns.delete(source);
          this.sourceEnds.delete(source);
          try {
            source.stop();
            source.disconnect();
          } catch {
          }
          stoppedAny = true;
        } else {
          kept.push(source);
        }
      }
      this.activeSources = kept;
      if (stoppedAny) {
        let end = 0;
        for (const source of kept) end = Math.max(end, this.sourceEnds.get(source) ?? 0);
        if (this.audioCtx) this.nextPlayTime = kept.length === 0 ? this.audioCtx.currentTime : end;
        if (kept.length === 0) {
          this.options.onPlaybackStateChange?.(false);
          this.options.onVolumeChange?.(0);
        }
      }
      return before - this.queue.length;
    }
    /**
     * §6.1 step 3: discard every queued chunk older than `gen`. Returns how many
     * were dropped, and raises the floor so a late-arriving stale record cannot
     * slip into the queue behind it.
     */
    dropBelow(gen) {
      if (gen > this.genFloor) this.genFloor = gen;
      const before = this.queue.length;
      this.queue = this.queue.filter((item) => item.gen >= this.genFloor);
      return before - this.queue.length;
    }
    /**
     * §13.2 G3: sets the floor to exactly what it is given. Only a new `callId`
     * may pass a value below the current floor — the old number described a call
     * that no longer exists. A truncated ring passes `max(panel, service)`, so it
     * clears the queue without lowering the floor; lowering it there would leave
     * the player deaf at the service's live generation while the panel still
     * showed Connected.
     */
    resetGeneration(gen) {
      this.genFloor = Math.max(0, gen);
      this.queue = this.queue.filter((item) => item.gen >= this.genFloor);
    }
    /** Discard everything and release the context. */
    close() {
      this.stopAndDiscard();
      if (this.audioCtx) {
        try {
          this.audioCtx.close?.();
        } catch {
        }
        this.audioCtx = null;
        this.outputGain = null;
      }
    }
  };
  function decodePcm16(base64) {
    if (!base64) return new Float32Array(0);
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    const pcm = new Int16Array(bytes.buffer, bytes.byteOffset, Math.floor(bytes.length / 2));
    const floats = new Float32Array(pcm.length);
    for (let i = 0; i < pcm.length; i++) floats[i] = pcm[i] / 32768;
    return floats;
  }

  // panel/mic.ts
  var VAD_THRESHOLD_DBFS = -38;
  var VAD_SUSTAIN_MS = 120;
  var VAD_RELEASE_MS = 300;
  var UPLINK_CHUNK_MS = 200;
  var UPLINK_QUEUE_MS = 6e3;
  var UPLINK_QUEUE_SLOTS = Math.ceil(UPLINK_QUEUE_MS / UPLINK_CHUNK_MS);
  var UPLINK_SLOW_QUEUE_SLOTS = 3;
  var UPLINK_MAX_ATTEMPTS = 3;
  var UPLINK_RETRY_BACKOFF_MS = [250, 500];
  function dbToLinear(db) {
    return Math.pow(10, db / 20);
  }
  var VAD_THRESHOLD_RMS = dbToLinear(VAD_THRESHOLD_DBFS);
  function downsample(buffer, inputRate, targetRate) {
    if (inputRate === targetRate) return buffer;
    const ratio = inputRate / targetRate;
    const length = Math.round(buffer.length / ratio);
    const result = new Float32Array(length);
    let offsetResult = 0;
    let offsetBuffer = 0;
    while (offsetResult < length) {
      const nextOffset = Math.round((offsetResult + 1) * ratio);
      let accum = 0;
      let count = 0;
      for (let i = offsetBuffer; i < nextOffset && i < buffer.length; i++) {
        accum += buffer[i];
        count++;
      }
      result[offsetResult] = count > 0 ? accum / count : buffer[offsetBuffer] || 0;
      offsetResult++;
      offsetBuffer = nextOffset;
    }
    return result;
  }
  function toBase64Pcm16(floats) {
    const pcm = new Int16Array(floats.length);
    for (let i = 0; i < floats.length; i++) {
      const s = Math.max(-1, Math.min(1, floats[i]));
      pcm[i] = s < 0 ? s * 32768 : s * 32767;
    }
    const bytes = new Uint8Array(pcm.buffer);
    let binary = "";
    const len2 = bytes.length;
    for (let j = 0; j < len2; j += 1024) {
      const sub = bytes.subarray(j, Math.min(j + 1024, len2));
      binary += String.fromCharCode(...sub);
    }
    return btoa(binary);
  }
  function rmsOf(samples) {
    if (samples.length === 0) return 0;
    let sum = 0;
    for (let i = 0; i < samples.length; i++) sum += samples[i] * samples[i];
    return Math.sqrt(sum / samples.length);
  }
  function createVoiceActivity(options = {}) {
    const threshold = options.thresholdRms ?? VAD_THRESHOLD_RMS;
    const sustainMs = options.sustainMs ?? VAD_SUSTAIN_MS;
    const releaseMs = options.releaseMs ?? VAD_RELEASE_MS;
    let voicedMs = 0;
    let quietMs = 0;
    let latched = false;
    return {
      push(rms, durationMs) {
        if (rms >= threshold) {
          quietMs = 0;
          if (latched) return false;
          voicedMs += durationMs;
          if (voicedMs >= sustainMs) {
            latched = true;
            voicedMs = 0;
            return true;
          }
          return false;
        }
        voicedMs = 0;
        if (latched) {
          quietMs += durationMs;
          if (quietMs >= releaseMs) {
            latched = false;
            quietMs = 0;
          }
        }
        return false;
      },
      get active() {
        return latched;
      },
      reset() {
        voicedMs = 0;
        quietMs = 0;
        latched = false;
      }
    };
  }
  var UplinkQueue = class {
    deps;
    maxQueued;
    slowQueued;
    queue = [];
    nextSeq = 0;
    inFlight = false;
    finished = false;
    aborted = false;
    slow = false;
    dropScheduled = false;
    burstDropped = 0;
    burstDroppedMs = 0;
    stats = { dropped: 0, accepted: 0, peakQueued: 0 };
    constructor(deps) {
      this.deps = deps;
      this.maxQueued = deps.maxQueued ?? UPLINK_QUEUE_SLOTS;
      this.slowQueued = Math.max(1, Math.min(UPLINK_SLOW_QUEUE_SLOTS, this.maxQueued));
    }
    /** Chunks waiting behind the in-flight one. */
    get queued() {
      return this.queue.length;
    }
    get busy() {
      return this.inFlight;
    }
    get snapshot() {
      return { ...this.stats };
    }
    /** Queue the remainder of the call. Nothing is accepted after this until reset. */
    finish() {
      this.finished = true;
    }
    /** A new call reuses the object but starts at `seq` 0 again. */
    reset() {
      this.queue.length = 0;
      this.nextSeq = 0;
      this.inFlight = false;
      this.finished = false;
      this.aborted = false;
      this.slow = false;
      this.burstDropped = 0;
      this.burstDroppedMs = 0;
      this.stats = { dropped: 0, accepted: 0, peakQueued: 0 };
    }
    /**
     * Enqueue one chunk. Returns its `seq`, or null when the queue is closed.
     * Drop-oldest happens here, so the `seq` the next accepted chunk carries
     * jumps by exactly the number of dropped chunks and the service reports it.
     */
    push(pcmBase64, samples, final = false) {
      if (this.finished) return null;
      const chunk = { seq: this.nextSeq++, pcmBase64, samples, final };
      if (this.queue.length >= this.maxQueued) {
        const dropped = this.queue.shift();
        if (dropped) this.recordDrop(dropped);
      }
      this.queue.push(chunk);
      if (this.queue.length > this.stats.peakQueued) this.stats.peakQueued = this.queue.length;
      if (!this.slow && this.queue.length >= this.slowQueued) {
        this.slow = true;
        this.deps.onOverflow?.();
      }
      void this.pump();
      return chunk;
    }
    /**
     * Wait until nothing is in flight and the queue is empty.
     *
     * Bounded on purpose: `stop()` must release the microphone on every path
     * (§7.1), so a POST that never answers delays the teardown by at most
     * `timeoutMs` instead of holding the device open forever.
     */
    async drain(timeoutMs = 2e3) {
      const deadline = Date.now() + timeoutMs;
      while (this.inFlight || this.queue.length > 0) {
        if (this.aborted) return false;
        if (Date.now() >= deadline) return false;
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      return true;
    }
    /**
     * §13.2 G12: give up on the queue. Nothing queued is sent, nothing in flight
     * is retried, and a chunk that finishes after teardown is not reported as a
     * failure — a slow uplink on Stop is not an authentication problem.
     */
    abort() {
      this.aborted = true;
      this.finished = true;
      this.queue.length = 0;
      this.flushDrops();
    }
    /**
     * Report queued audio that will never be sent, then leave it to `abort()`.
     * `flush()` calls this when the uplink does not drain before teardown, so the
     * tail is named instead of vanishing with the queue.
     */
    reportPending() {
      const pending = this.queue.splice(0, this.queue.length);
      for (const chunk of pending) this.recordDrop(chunk);
      this.flushDrops();
    }
    /**
     * Count one lost chunk and report the overflow once per synchronous burst.
     *
     * Drops inside one `push` loop (or one refused `record`) land in the same
     * microtask, so the caller sees `onDropped(count, ms)` once with the total,
     * never one call per chunk.
     */
    recordDrop(chunk) {
      this.stats.dropped += 1;
      this.burstDropped += 1;
      this.burstDroppedMs += this.chunkMs(chunk);
      if (this.dropScheduled) return;
      this.dropScheduled = true;
      void Promise.resolve().then(() => this.flushDrops());
    }
    flushDrops() {
      this.dropScheduled = false;
      const count = this.burstDropped;
      const ms = this.burstDroppedMs;
      this.burstDropped = 0;
      this.burstDroppedMs = 0;
      if (count > 0) this.deps.onDropped?.(count, ms);
    }
    chunkMs(chunk) {
      if (this.deps.chunkDurationMs) return this.deps.chunkDurationMs(chunk);
      return chunk.samples > 0 ? UPLINK_CHUNK_MS : 0;
    }
    async pump() {
      if (this.inFlight || this.aborted) return;
      const chunk = this.queue.shift();
      if (!chunk) return;
      if (this.queue.length === 0 && this.slow) {
        this.slow = false;
        this.deps.onRecovered?.();
      }
      this.inFlight = true;
      try {
        await this.deliver(chunk);
      } finally {
        this.inFlight = false;
        if (this.queue.length > 0 && !this.aborted) void this.pump();
      }
    }
    async deliver(chunk) {
      let attempt = 0;
      for (; ; ) {
        if (this.aborted) return;
        attempt += 1;
        try {
          const result = await this.deps.send(chunk);
          if (this.aborted) return;
          this.record(chunk, result);
          return;
        } catch (err) {
          if (this.aborted) return;
          if (this.isAuthFailure(err)) {
            this.stats.dropped += 1;
            this.deps.onFatal?.(err);
            return;
          }
          if (this.isSuperseded(err)) {
            this.stats.dropped += 1;
            this.abort();
            this.deps.onSuperseded?.(err);
            return;
          }
          if (this.isNoCall(err)) {
            this.stats.dropped += 1;
            return;
          }
          if (this.isBug(err)) {
            this.stats.dropped += 1;
            this.deps.onBug?.(chunk, err);
            return;
          }
          if (attempt < UPLINK_MAX_ATTEMPTS && this.isRetryable(err)) {
            const backoff = UPLINK_RETRY_BACKOFF_MS[attempt - 1] ?? 0;
            await this.wait(backoff);
            if (this.aborted) return;
            continue;
          }
          this.stats.dropped += 1;
          this.deps.onLost?.(chunk);
          return;
        }
      }
    }
    record(chunk, result) {
      if (result.accepted) {
        this.stats.accepted += 1;
        if (typeof result.gap === "number" && result.gap > 0) this.deps.onGap?.(result.gap);
        return;
      }
      const reason = result.reason ?? "not-ready";
      if (reason === "not-ready" || reason === "stale") {
        if (chunk.seq === this.nextSeq - 1 && this.queue.length === 0) {
          this.nextSeq = chunk.seq;
        } else {
          this.recordDrop(chunk);
        }
      }
      this.deps.onRefused?.(reason);
    }
    isAuthFailure(err) {
      return err instanceof ApiError && err.code === "UNAUTHENTICATED";
    }
    isSuperseded(err) {
      return err instanceof ApiError && err.code === "SUPERSEDED";
    }
    isNoCall(err) {
      return err instanceof ApiError && err.code === "NO_CALL";
    }
    isRetryable(err) {
      if (err instanceof TransportError) return true;
      if (err instanceof ApiError) return err.status >= 500;
      return false;
    }
    wait(ms) {
      if (this.deps.wait) return this.deps.wait(ms);
      return new Promise((resolve) => setTimeout(resolve, ms));
    }
    /** §13.1 F2: the service refused our own framing. A bug, not a user error. */
    isBug(err) {
      if (!(err instanceof ApiError)) return false;
      if (err.code === "AUDIO_FORMAT" || err.code === "FRAME_TOO_LARGE") return true;
      return err.status === 400 || err.status === 413;
    }
  };
  var RESUME_TIMEOUT_MS = 2e3;
  var CAPTURE_STALL_MS = 1500;
  var CAPTURE_SILENCE_MS = 1e3;
  var CAPTURE_FRAME = 4096;
  async function waitAtMost(promise, ms) {
    let timer = null;
    try {
      await Promise.race([
        promise,
        new Promise((resolve) => {
          timer = setTimeout(resolve, ms);
        })
      ]);
    } finally {
      if (timer !== null) clearTimeout(timer);
    }
  }
  var MicSession = class {
    deps;
    handle = null;
    ctx = null;
    source = null;
    processor = null;
    sink = null;
    vad = createVoiceActivity();
    queue;
    /** Every refusal the service sent, in order, for a caller that wants to log it. */
    refusals = [];
    gate = "open";
    targetRate = 0;
    chunkSamples = 0;
    call = null;
    pending = new Float32Array(0);
    streaming = false;
    closed = false;
    detachEnded = null;
    lastFrameAt = 0;
    stallTimer = null;
    stalledEpisode = false;
    silenceTimer = null;
    zeroSince = null;
    silentEpisode = false;
    stateListener = null;
    constructor(deps) {
      this.deps = deps;
      this.queue = new UplinkQueue({
        send: (chunk) => {
          if (!this.call) {
            return Promise.resolve({
              ok: true,
              v: 2,
              accepted: false,
              reason: "not-ready",
              forwarded: false
            });
          }
          return this.deps.send(chunk, this.call);
        },
        onOverflow: () => this.deps.onOverflow?.(),
        onDropped: (count, ms) => this.deps.onDropped?.(count, ms),
        onRecovered: () => this.deps.onRecovered?.(),
        chunkDurationMs: (chunk) => this.targetRate > 0 ? chunk.samples / this.targetRate * 1e3 : UPLINK_CHUNK_MS,
        onLost: (chunk) => this.deps.onLost?.(chunk),
        onBug: (chunk, err) => this.deps.onBug?.(chunk, err),
        onGap: (missing) => this.deps.onGap?.(missing),
        onFatal: (err) => this.deps.onFatal?.(err),
        onSuperseded: () => this.deps.onSuperseded?.(),
        // §13.1 F4: a refusal is not news. The session already caches the gate
        // from `call_state` / `microphone` and stops posting when it is closed;
        // this callback exists only so a harness can see the refusal happened.
        onRefused: (reason) => {
          this.refusals.push(reason);
        }
      });
    }
    /** The frame's own capture rate, for the record and for a test. */
    get deviceRate() {
      return this.ctx?.sampleRate ?? 0;
    }
    /** The provider's declared input rate, once `start()` has run. */
    get inputRate() {
      return this.targetRate;
    }
    get queued() {
      return this.queue.queued;
    }
    get stats() {
      return this.queue.snapshot;
    }
    /** Refusals the service sent, in order (§13.1 F4: never a `/status` read). */
    get refused() {
      return [...this.refusals];
    }
    /**
     * Open the host microphone and build the capture graph. Throws the SDK's
     * rejection untouched so the caller can render its sentence (§8.2).
     */
    async open() {
      if (this.handle) return;
      const handle = await this.deps.open();
      this.handle = handle;
      try {
        const ctx = this.deps.createContext();
        this.ctx = ctx;
        if (ctx.state === "suspended" && ctx.resume) {
          try {
            await waitAtMost(ctx.resume(), RESUME_TIMEOUT_MS);
          } catch {
          }
        }
        if (ctx.state !== "running") {
          throw Object.assign(new Error("The capture context is not running."), { code: "NOT_RUNNING" });
        }
        this.attachGraph(ctx, handle.stream);
        this.attachContextWatcher(ctx);
      } catch (err) {
        this.teardown();
        throw err;
      }
      this.detachEnded = handle.onEnded((reason) => {
        this.deps.onEnded?.(reason);
      });
    }
    attachGraph(ctx, stream) {
      if (typeof ctx.createScriptProcessor !== "function") {
        throw new Error("NO_CAPTURE_NODE");
      }
      const source = ctx.createMediaStreamSource(stream);
      const sink = ctx.createGain();
      sink.gain.value = 0;
      sink.connect(ctx.destination);
      const processor = ctx.createScriptProcessor(CAPTURE_FRAME, 1, 1);
      processor.onaudioprocess = (event) => {
        const output = event.outputBuffer.getChannelData(0);
        output.fill(0);
        this.handleFrame(event.inputBuffer.getChannelData(0));
      };
      source.connect(processor);
      processor.connect(sink);
      this.source = source;
      this.processor = processor;
      this.sink = sink;
    }
    /**
     * Begin posting. `sampleRate` comes from the `connect` reply's
     * `capabilities.inputAudio.sampleRate` and nowhere else.
     */
    start(call) {
      this.call = call;
      this.targetRate = call.sampleRate;
      this.chunkSamples = Math.round(call.sampleRate * UPLINK_CHUNK_MS / 1e3);
      this.pending = new Float32Array(0);
      this.vad.reset();
      this.queue.reset();
      this.streaming = true;
      this.closed = false;
      this.resetWatchdog();
      this.lastFrameAt = this.now();
      this.armStallTimer();
    }
    /**
     * §7.5/§13 R14. The panel stops posting while the gate is not open, and
     * discards whatever partial chunk it was holding so an unmute never splices
     * pre-mute audio onto post-mute audio.
     */
    setGate(gate) {
      if (this.gate === gate) return;
      this.gate = gate;
      this.resetWatchdog();
      if (gate !== "open") {
        this.pending = new Float32Array(0);
        this.vad.reset();
        return;
      }
      this.lastFrameAt = this.now();
      this.armStallTimer();
    }
    /** One capture frame, already at the device rate. */
    handleFrame(samples) {
      if (this.closed) return;
      const ctx = this.ctx;
      if (!ctx) return;
      const level = rmsOf(samples);
      this.deps.onLevel?.(level);
      this.noteFrame(samples, level);
      if (!this.streaming || this.gate !== "open" || !this.call) return;
      const frameMs = ctx.sampleRate > 0 ? samples.length / ctx.sampleRate * 1e3 : 0;
      if (this.vad.push(level, frameMs)) this.deps.onSpeechStart();
      const resampled = downsample(samples, ctx.sampleRate, this.targetRate);
      if (resampled.length === 0) return;
      const merged = new Float32Array(this.pending.length + resampled.length);
      merged.set(this.pending, 0);
      merged.set(resampled, this.pending.length);
      this.pending = merged;
      while (this.pending.length >= this.chunkSamples) {
        const chunk = this.pending.slice(0, this.chunkSamples);
        this.pending = this.pending.slice(this.chunkSamples);
        this.queue.push(toBase64Pcm16(chunk), chunk.length, false);
      }
    }
    // ---------- capture watchdog ----------
    now() {
      return this.deps.now ? this.deps.now() : Date.now();
    }
    setTimer(callback, ms) {
      if (this.deps.setTimer) return this.deps.setTimer(callback, ms);
      return setTimeout(callback, ms);
    }
    clearTimer(handle) {
      if (this.deps.clearTimer) this.deps.clearTimer(handle);
      else clearTimeout(handle);
    }
    /** True only while frames are supposed to be moving audio into the uplink. */
    captureActive() {
      return this.streaming && this.gate === "open" && !this.closed && this.call !== null;
    }
    resetWatchdog() {
      if (this.stallTimer !== null) {
        this.clearTimer(this.stallTimer);
        this.stallTimer = null;
      }
      this.stalledEpisode = false;
      this.resetSilence();
    }
    resetSilence() {
      if (this.silenceTimer !== null) {
        this.clearTimer(this.silenceTimer);
        this.silenceTimer = null;
      }
      this.zeroSince = null;
      this.silentEpisode = false;
    }
    /** Watch the capture context's own state, not just the frames it produces. */
    attachContextWatcher(ctx) {
      if (typeof ctx.addEventListener !== "function") return;
      const listener = () => this.handleContextStateChange();
      this.stateListener = listener;
      try {
        ctx.addEventListener("statechange", listener);
      } catch {
        this.stateListener = null;
      }
    }
    handleContextStateChange() {
      const ctx = this.ctx;
      if (!ctx || !this.captureActive()) return;
      if (ctx.state !== "suspended" && ctx.state !== "interrupted") return;
      if (typeof ctx.resume !== "function") {
        this.reportStalled();
        return;
      }
      let resumed;
      try {
        resumed = Promise.resolve(ctx.resume());
      } catch {
        this.reportStalled();
        return;
      }
      void resumed.then(() => {
        if (this.ctx !== ctx || this.closed || !this.captureActive()) return;
        if (ctx.state !== "running") this.reportStalled();
      }).catch(() => {
        if (this.ctx === ctx && !this.closed && this.captureActive()) this.reportStalled();
      });
    }
    /** One frame arrived, so the stall episode is over; silence is measured here. */
    noteFrame(samples, level) {
      this.lastFrameAt = this.now();
      this.stalledEpisode = false;
      this.armStallTimer();
      if (!this.captureActive() || samples.length === 0) {
        this.resetSilence();
        return;
      }
      if (level !== 0) {
        this.resetSilence();
        return;
      }
      if (this.zeroSince === null) this.zeroSince = this.now();
      this.armSilenceTimer();
    }
    armStallTimer() {
      if (!this.captureActive() || this.stalledEpisode) return;
      if (this.stallTimer !== null) this.clearTimer(this.stallTimer);
      this.stallTimer = this.setTimer(() => this.checkStalled(), CAPTURE_STALL_MS);
    }
    checkStalled() {
      this.stallTimer = null;
      if (!this.captureActive() || this.stalledEpisode) return;
      if (this.now() - this.lastFrameAt < CAPTURE_STALL_MS) {
        this.armStallTimer();
        return;
      }
      const ctx = this.ctx;
      if (ctx && ctx.state !== "running" && typeof ctx.resume === "function") {
        try {
          void Promise.resolve(ctx.resume()).catch(() => void 0);
        } catch {
        }
      }
      this.reportStalled();
    }
    reportStalled() {
      if (!this.captureActive() || this.stalledEpisode) return;
      this.stalledEpisode = true;
      this.deps.onCaptureStalled?.();
    }
    armSilenceTimer() {
      if (!this.captureActive() || this.silentEpisode || this.zeroSince === null) return;
      if (this.silenceTimer !== null) this.clearTimer(this.silenceTimer);
      const remaining = Math.max(0, CAPTURE_SILENCE_MS - (this.now() - this.zeroSince));
      this.silenceTimer = this.setTimer(() => this.checkSilent(), remaining);
    }
    checkSilent() {
      this.silenceTimer = null;
      if (!this.captureActive() || this.silentEpisode || this.zeroSince === null) return;
      const now = this.now();
      if (now - this.zeroSince < CAPTURE_SILENCE_MS) {
        this.armSilenceTimer();
        return;
      }
      if (now - this.lastFrameAt >= CAPTURE_SILENCE_MS) return;
      this.silentEpisode = true;
      this.deps.onSilentCapture?.();
    }
    /**
     * §7.6: flush with `final: true`, then stop. The remainder may be shorter
     * than a chunk (the service accepts a final chunk of any length); when there
     * is no remainder at all a zero-sample final chunk is sent so the service
     * still sees the end of the call.
     *
     * The final chunk is queued **before** the queue is closed, so `finish()`
     * cannot refuse it — and closing it afterwards means no later frame can be
     * accepted behind it, so drop-oldest can never discard it.
     */
    async flush() {
      if (!this.streaming) return;
      this.streaming = false;
      this.resetWatchdog();
      const remainder = this.pending;
      this.pending = new Float32Array(0);
      if (remainder.length > 0) {
        this.queue.push(toBase64Pcm16(remainder), remainder.length, true);
      } else {
        this.queue.push("", 0, true);
      }
      this.queue.finish();
      const drained = await this.queue.drain();
      if (!drained) {
        this.queue.reportPending();
        this.queue.abort();
      }
    }
    /** Stop capture, post the tail, and release the host microphone. */
    async stop() {
      if (this.handle) {
        try {
          await this.flush();
        } catch {
        }
      }
      this.teardown();
    }
    /** Release everything without a flush; used on a fatal error path. */
    abort() {
      this.streaming = false;
      this.queue.abort();
      this.teardown();
    }
    teardown() {
      if (this.closed && !this.handle) return;
      this.closed = true;
      this.streaming = false;
      this.resetWatchdog();
      if (this.ctx && this.stateListener && typeof this.ctx.removeEventListener === "function") {
        try {
          this.ctx.removeEventListener("statechange", this.stateListener);
        } catch {
        }
      }
      this.stateListener = null;
      this.queue.abort();
      this.call = null;
      this.pending = new Float32Array(0);
      if (this.detachEnded) {
        try {
          this.detachEnded();
        } catch {
        }
        this.detachEnded = null;
      }
      if (this.processor) {
        try {
          this.processor.onaudioprocess = null;
          this.processor.disconnect();
        } catch {
        }
        this.processor = null;
      }
      if (this.source) {
        try {
          this.source.disconnect();
        } catch {
        }
        this.source = null;
      }
      if (this.sink) {
        try {
          this.sink.disconnect();
        } catch {
        }
        this.sink = null;
      }
      if (this.ctx) {
        try {
          this.ctx.close?.();
        } catch {
        }
        this.ctx = null;
      }
      if (this.handle) {
        try {
          this.handle.close();
        } catch {
        }
        this.handle = null;
      }
    }
  };
  function toAudioInputRequest(chunk, call) {
    return {
      v: 2,
      callId: call.callId,
      seq: chunk.seq,
      sampleRate: call.sampleRate,
      samples: chunk.samples,
      pcmBase64: chunk.pcmBase64,
      final: chunk.final
    };
  }

  // panel/session.ts
  var STORAGE_KEYS = {
    config: "chambervoice.config",
    keyPrefix: "key:"
  };
  function keyStorageKey(provider) {
    return `${STORAGE_KEYS.keyPrefix}${provider}`;
  }
  var PANEL_APP_VERSION = "2.1.0";
  var POLL_TIMEOUT_MS = 1e3;
  var POLL_BACKOFF_MS = 250;
  var STATUS_INTERVAL_MS = 15e3;
  var INTERRUPT_RETRY_MS = 500;
  var panelSequence = 0;
  function defaultPanelId() {
    panelSequence += 1;
    const random = Math.random().toString(36).slice(2, 9);
    return `panel-${Date.now().toString(36)}-${panelSequence.toString(36)}-${random}`.slice(0, 64);
  }
  function phasePresentation(phase) {
    switch (phase) {
      case "idle":
        return { tone: "idle", text: "Disconnected" };
      case "connecting":
        return { tone: "connecting", text: "Connecting\u2026" };
      case "ready":
        return { tone: "live", text: "Connected" };
      case "degraded":
        return { tone: "error", text: "Connection degraded" };
      case "closed":
        return { tone: "error", text: "Connection lost" };
      default:
        return { tone: "idle", text: "Disconnected" };
    }
  }
  function apiErrorMessage(err) {
    return err.message && err.message.length > 0 ? err.message : "ChamberVoice could not read the call.";
  }
  function gateSentence(gate) {
    if (gate === "standby") return PANEL_COPY.standby;
    if (gate === "muted") return PANEL_COPY.muted;
    return PANEL_COPY.listening;
  }
  var CallSession = class {
    deps;
    api;
    view;
    now;
    sleep;
    player;
    cursor = 0;
    /**
     * Call ids this window has left behind, newest calls included. A
     * `/audio/events` answer that was already in flight when the user hung up or
     * a new call was adopted describes the call whose id it carries: its cursor
     * still belongs to the window, but its events (an old reply chunk included)
     * must never be dispatched into the successor. Cursors are shared across a
     * window's calls, so neither the cursor nor the generation can tell those
     * batches apart; the id in the batch's own snapshot can. Only the last few
     * matter — the poll loop is serial, so an answer older than that cannot still
     * be in flight — and the set is cleared before it can grow.
     */
    retiredCallIds = /* @__PURE__ */ new Set();
    limits = LIMITS;
    capabilities = null;
    /**
     * The service refused this window as out of date. Connect must not read the
     * unset capability matrix that follows as "no provider is configured": the
     * action is a reload, not opening the setup sheet.
     */
    updateRequired = false;
    /**
     * The service answered the read-only proof without the scope-enforcement
     * literal. Nothing in this frame may attach, connect, upload a key, open the
     * microphone or adopt its config; reloading this window cannot repair a
     * bundle the service is missing. Sticky for this page load.
     */
    serviceUnsupported = false;
    config = null;
    /** Presence only, from the last attach/status; a key's value never reaches here. */
    keys = null;
    call = null;
    panelId = "";
    directory = null;
    /**
     * The coding session this window has open, as the host last reported it.
     * `null` is "none is known", which the scope treats as no access — never as
     * "the most recent one somewhere else".
     */
    hostSessionId = null;
    hostSessionTitle = null;
    /**
     * This call's boundary. `scope` is what the service holds; `scopeMode` is the
     * person's choice, so a navigation can refresh the id without losing it. Both
     * are per call: a new call starts again at the session.
     */
    scope = defaultSessionScope();
    scopeMode = "session";
    /** The service's epoch for this call; a panel tool from an older one is void. */
    scopeEpoch = 0;
    /**
     * This window's position in the live call: incremented for every local
     * navigation and every boundary choice, and carried on the `scope` write.
     * The service stamps each panel decision with the value it has seen, and a
     * `show` runs only under the value the window holds now. That is a different
     * question from the scope epoch: the reach can be identical (project and
     * workspace scope) while the move the person asked for is no longer current.
     */
    navRevision = 0;
    /**
     * The newest position the service has proved it accepted. A write refused
     * before the service saw it leaves `navRevision` ahead of this; the panel
     * then re-sends the position at the boundary the service still enforces, so
     * later decisions are stamped with where the window is rather than being
     * refused forever. The refused *choice* is never re-sent.
     */
    confirmedNavRevision = 0;
    /** Non-zero while a scope write is in flight, so a status read cannot regress it. */
    scopePushInFlight = 0;
    /**
     * The newest scope intent the service has proved it processed for this call.
     * A pointer, event, or status reply carrying an intent at least this high
     * settles every write up to it: the service ignores an older arrival, so an
     * unacknowledged write below this line cannot still land.
     */
    scopeAckedIntent = 0;
    /**
     * A write whose fate is unknown: its intent number, or `null`. It stays until
     * evidence covers that intent. A later scope value or a fresh epoch is not
     * evidence: a status computed before the write reached the service can arrive
     * after it, and says nothing about whether the write can still land.
     */
    scopeDoubtIntent = null;
    /** Corrective writes spent on the current choice; one is enough, no loops. */
    scopeRetry = 0;
    /** Orders overlapping scope writes; only the newest reply is adopted. */
    scopeSeq = 0;
    /**
     * Panel tool records this window has already acted on. A replayed batch (a
     * reconnect whose cursor lags) must not open the same session twice.
     */
    handledToolCalls = /* @__PURE__ */ new Set();
    mic = null;
    micOpening = false;
    /** One notice per episode of accepted-but-unforwarded uplink audio. */
    uplinkUnforwarded = false;
    /** True while the activity line is this panel's own uplink-congestion text. */
    slowUplink = false;
    polling = false;
    pollGeneration = 0;
    stopped = false;
    connected = false;
    connecting = false;
    /** True between the player's start and end callbacks. */
    playing = false;
    /**
     * The call is ending and its audio must stay silent: set the instant Hang up
     * is pressed, a terminal close is proven, or the session stops, and cleared
     * only when a new call starts. It is not `!connected`: a call being opened
     * may legitimately emit its greeting before the connect reply lands, and a
     * reconnect keeps both the call and its queued audio.
     */
    closing = false;
    /**
     * §R2 M2: the microphone sentence is the explanation of the panel's state, and
     * a later `/status` or batch would repaint the badge from the call state
     * ("Disconnected") within milliseconds. Pinned until the next Connect.
     */
    micUnavailable = false;
    playbackGeneration = 0;
    openTurns = /* @__PURE__ */ new Map();
    /**
     * Reply ids a Stop or a provider interruption cut off. A generation bump only
     * says "after the Stop"; it cannot tell the stopped sentence's late tail from
     * the next reply, because the service stamps every record it emits with the
     * live generation. The reply id does. Which replies the Stop cut is read from
     * the player while the audio is still queued or sounding, because the
     * provider can finish a turn before playback does. A late chunk for a stopped
     * id never starts again, for the life of the call.
     */
    stoppedTurns = /* @__PURE__ */ new Set();
    /**
     * Every assistant reply this call has named, whether by transcript or by
     * audio. A repeat Stop needs it to tell "nothing new since the reply I already
     * stopped" from "a reply appeared after that Stop".
     */
    seenAssistantTurns = /* @__PURE__ */ new Set();
    /**
     * The replies the last Stop observed. A second Stop on the same set repeats
     * that Stop instead of naming whatever the panel knows now: a reply that was
     * already streaming when the user pressed Stop must not become the target of
     * a later press that saw nothing new.
     */
    lastStop = null;
    disposed = false;
    interruptTimer = null;
    interruptInFlight = false;
    interruptQueued = false;
    /** A Stop that arrived while `connect` was in flight; sent once the call is adopted. */
    pendingInterruptReason = null;
    /** The reply that held Stop named, kept across the held/queued re-send. */
    pendingInterruptTarget = null;
    usage = null;
    usageAt = 0;
    usageTimer = null;
    statusTimer = null;
    warnedSessionLimit = false;
    /** §R2 B3: the `at` of the last snapshot error rendered, so one is one line. */
    lastErrorAt = 0;
    /** §R5: the last notice sentence delivered, so one condition is one notice. */
    lastNotice = null;
    /**
     * One terminal check at a time. A `closed` band can produce several reads
     * (the event, the 15 s status, a reconnect's second close); they all ask the
     * same question, and the latest answer decides.
     */
    terminalCheckInFlight = false;
    /**
     * True between a socket loss/degradation and the next authoritative `ready`.
     * The batch's inline `call` is often applied before the authoritative
     * `call_state` that follows it, so `previous.phase` alone cannot tell the
     * recovery branch that the panel is still showing "Connection lost".
     */
    connectionTrouble = false;
    retryAttempt = 0;
    retryTimer = null;
    /**
     * Bumped whenever the panel writes setup (Save, or a restored stored key). A
     * `/status` read that started before the write describes the old setup;
     * applying it would repaint the provider the user already replaced.
     */
    setupEpoch = 0;
    /**
     * One exclusion boundary for setup writes and connect preparation. A restore
     * dispatched before a Save, or a Save dispatched before Connect, must commit
     * in that order: a control reply that lands later must not overwrite the
     * operator's newer choice.
     */
    setupQueue = Promise.resolve();
    /**
     * The last sentence handed to `setStatusLine`. The view exposes no read for
     * it, and one repair (a successful Save answering a failed restore) needs to
     * know which sentence is currently on the single announced line.
     */
    statusSentence = null;
    constructor(deps) {
      this.deps = deps;
      this.api = deps.api;
      this.view = deps.view;
      this.now = deps.now ?? (() => Date.now());
      this.sleep = deps.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
      this.player = deps.createPlayer?.() ?? new AudioPlayer({
        createContext: deps.createPlaybackContext,
        onVolumeChange: (volume) => this.view.setPlaybackLevel(volume),
        onPlaybackStateChange: (isPlaying) => {
          this.playing = isPlaying;
          this.view.setPlayback(isPlaying);
          if (this.stopped) return;
          if (isPlaying) {
            this.view.setPhase("speaking", "Speaking");
          } else if (this.connected && !this.connecting && !this.micUnavailable && this.call) {
            const presentation = phasePresentation(this.call.phase);
            this.view.setPhase(presentation.tone, presentation.text);
          }
          this.renderCallSentence();
        }
      });
    }
    // ---------- boot ----------
    /**
     * Serialises the operations that write setup or prepare a dial. The queue is
     * a promise chain, not a flag: an operation already dispatched cannot be
     * cancelled, so the next one waits for it instead of racing it. Every path
     * releases in `finally`, including a stop or a transport failure, so a dead
     * operation cannot hold the boundary forever.
     */
    async runSetupExclusive(run) {
      const previous = this.setupQueue;
      let release;
      this.setupQueue = previous.then(
        () => new Promise((resolve) => {
          release = resolve;
        })
      );
      await previous;
      try {
        return await run();
      } finally {
        release();
      }
    }
    /**
     * §11 C2 item 2, in order: attach, one `/status`, then the poll loop. Nothing
     * else happens on load: the microphone is opened only from a Connect click.
     *
     * `context` is the host's per-window truth: the directory this window shows
     * and the coding session that is open in it. The scope starts at that session
     * — not at a global "most recent", which is what a second window would then
     * silently inherit.
     */
    async start(input) {
      const legacy = input === null || typeof input === "string";
      const context = legacy ? { directory: input, sessionId: null, sessionTitle: null } : input;
      this.directory = context.directory;
      this.hostSessionId = context.sessionId;
      this.hostSessionTitle = context.sessionTitle ?? null;
      this.scopeMode = legacy && context.directory !== null ? "project" : "session";
      this.scope = this.scopeFor(this.scopeMode);
      this.panelId = this.deps.panelId ?? defaultPanelId();
      this.api.setPanelId(this.panelId);
      let proven;
      try {
        proven = await this.proveServiceSupport();
      } catch (err) {
        if (!this.stopped) this.handleApiError(err, "health");
        return;
      }
      if (this.stopped) return;
      if (!proven) {
        this.refuseUnsupportedService();
        return;
      }
      try {
        const attached = await this.api.control({
          v: 2,
          action: "attach-confirmed",
          payload: {
            panelId: this.panelId,
            appVersion: PANEL_APP_VERSION,
            directory: context.directory,
            scope: this.scope,
            scopeConfirmation: SCOPE_CONFIRMATION_CAPABILITY,
            toolSettlement: TOOL_SETTLEMENT_CAPABILITY,
            positionRepair: POSITION_REPAIR_CAPABILITY
          }
        });
        this.serviceAnswered();
        this.applyAttach(attached);
        await this.runSetupExclusive(async () => {
          await this.restoreStoredSetup(attached.keys);
          if (this.stopped) return;
          await this.refreshStatus();
        });
      } catch (err) {
        if (await this.confirmServiceMismatch()) return;
        if (this.stopped) return;
        this.handleApiError(err, "attach");
        return;
      }
      if (this.stopped) return;
      this.startPoll();
      this.startStatusTimer();
      this.startUsageTimer();
    }
    applyAttach(reply) {
      this.applyCall(reply.call, true);
      this.adoptScope(reply.scope, this.scopeEpoch);
      this.capabilities = reply.capabilities;
      this.config = reply.config;
      this.keys = reply.keys;
      this.cursor = reply.cursor;
      this.limits = reply.limits;
      this.view.setConfig(reply.config);
      this.view.setCapabilities(reply.capabilities);
    }
    // ---------- scope ----------
    /** The boundary this window's next call would use, from its own choice. */
    currentScope() {
      return this.scopeFor(this.scopeMode);
    }
    /** A mode resolved against the host's current context. */
    scopeFor(mode) {
      if (mode === "session") {
        return { mode, sessionId: this.hostSessionId, directory: this.directory };
      }
      return { mode, sessionId: null, directory: this.directory };
    }
    /** The visible target under a scope: a title, a folder, or "everything". */
    scopeTarget(scope) {
      if (scope.mode === "workspace") return PANEL_COPY.scopeEverything;
      if (scope.mode === "project") {
        return folderOf(scope.directory) ?? PANEL_COPY.scopeNoProject;
      }
      if (scope.sessionId === null) return PANEL_COPY.scopeNoSession;
      return this.hostSessionId === scope.sessionId && this.hostSessionTitle ? this.hostSessionTitle : scope.sessionId;
    }
    /**
     * Record the newest intent the service says it processed. This is the only
     * evidence that settles a write whose reply was lost: a scope value on its
     * own cannot distinguish "applied" from "the snapshot predates the write".
     * An older intent never lowers the mark.
     */
    acknowledgeScopeIntent(intent) {
      if (typeof intent !== "number" || !Number.isFinite(intent)) return;
      if (intent > this.scopeAckedIntent) this.scopeAckedIntent = intent;
      if (this.scopeDoubtIntent !== null && this.scopeAckedIntent >= this.scopeDoubtIntent) {
        this.scopeDoubtIntent = null;
      }
    }
    /** Paint the boundary the service confirmed, with its epoch and acknowledged intent. */
    adoptScope(scope, epoch, intent) {
      if (!scope) return;
      if (scope.mode !== "session" && scope.mode !== "project" && scope.mode !== "workspace") return;
      this.scope = scope;
      this.scopeMode = scope.mode;
      if (typeof epoch === "number") {
        this.scopeEpoch = epoch;
      }
      this.acknowledgeScopeIntent(intent);
      this.paintScope();
    }
    /**
     * Paint the scope bar from the two facts it must never merge: the boundary
     * last confirmed (`scope`) and whether a newer choice is still unanswered.
     *
     * While a write is on its way the control shows the request. Once its fate is
     * unknown — it may have applied, and no reply or read says which — the
     * control falls back to the confirmed mode and the target line is marked as
     * not guaranteed. The target always names the confirmed boundary, never the
     * request: a narrower request must not look like access already granted.
     */
    paintScope() {
      const target = this.scopeTarget(this.scope);
      const inFlight = this.scopePushInFlight > 0;
      const unsettled = this.scopeDoubtIntent !== null;
      if (!inFlight && !unsettled) {
        this.view.setScope(this.scope, target);
        return;
      }
      this.view.setScope(this.scope, target, inFlight ? this.scopeMode : void 0, !inFlight);
    }
    /**
     * The host's per-window context changed: a second `ready`, a `directory`
     * message, a `session` message, or a close.
     *
     * This is the only source of "which session is open here". The panel never
     * asks the service for "the latest session": that answer is global, and a
     * second window would adopt another window's work. While a call is live in
     * session mode the new id is pushed to the service, which bumps the epoch so
     * a `show` resolved against the old one cannot still move the screen. A null
     * session narrows to no access; it never widens to the project.
     */
    async applyHostContext(context) {
      const navigation = context.directory !== this.directory || context.sessionId !== this.hostSessionId;
      this.directory = context.directory;
      this.hostSessionId = context.sessionId;
      this.hostSessionTitle = context.sessionTitle ?? null;
      if (this.serviceUnsupported) return;
      const next = this.scopeFor(this.scopeMode);
      if (!this.connected) {
        this.scope = next;
        this.scopeDoubtIntent = null;
        this.view.setScope(this.scope, this.scopeTarget(this.scope));
        if (navigation) this.navRevision += 1;
        return;
      }
      if (!navigation) {
        this.paintScope();
        return;
      }
      this.navRevision += 1;
      await this.pushScope(next);
    }
    /**
     * The person's scope choice in this window. An explicit action, never
     * something the model can ask for: a tool cannot widen the call it runs in.
     */
    async setScopeMode(mode) {
      if (this.serviceUnsupported) return;
      if (mode === "project" && (this.directory === null || this.directory.trim() === "")) {
        this.notify(PANEL_COPY.scopeProjectUnavailable, "warn");
        return;
      }
      const next = this.scopeFor(mode);
      const changed = !sameScope(next, this.scope);
      this.scopeMode = mode;
      this.scopeRetry = 0;
      if (!this.connected) {
        this.scope = next;
        this.scopeDoubtIntent = null;
        this.view.setScope(this.scope, this.scopeTarget(this.scope));
        return;
      }
      const outstanding = this.scopePushInFlight > 0 || this.scopeDoubtIntent !== null;
      if (!changed && !outstanding) {
        this.paintScope();
        return;
      }
      this.navRevision += 1;
      await this.pushScope(next);
    }
    /**
     * Tell the service about a live boundary change.
     *
     * Each write carries this window's intent number. The service ignores an
     * intent older than the one it already applied, so two writes that arrive in
     * the opposite order from the one they were made in cannot leave access on
     * the choice the person replaced. Locally only the newest answer is adopted:
     * a navigation during an earlier push must not let the older one land last.
     *
     * A definite refusal repaints the confirmed boundary and re-reads `/status`.
     * A write that may have applied is reconciled against the service before the
     * screen claims anything: a reply lost on the way back is not a refusal.
     */
    /**
     * The service answered this write with a refusal that proves it was not
     * applied: a structured 4xx from the scope route. A 5xx, or a body that is
     * not the contract, may be a proxy or a service that failed *after* applying
     * the change; those leave the write's fate unknown, not refused.
     */
    isDefiniteScopeRefusal(err) {
      if (!(err instanceof ApiError)) return false;
      if (err.status >= 500) return false;
      return err.code === "BAD_REQUEST" || err.code === "NO_CALL" || err.code === "UNAUTHENTICATED" || err.code === "PANEL_UPDATE_REQUIRED";
    }
    async pushScope(scope) {
      const seq = ++this.scopeSeq;
      const sentRevision = this.navRevision;
      this.scopePushInFlight += 1;
      this.paintScope();
      let outcome = "unknown";
      let refusal = null;
      try {
        const reply = await this.api.control({
          v: 2,
          action: "scope",
          payload: { scope, intent: seq, navRevision: sentRevision, ...this.callBinding() }
        });
        this.serviceAnswered();
        if (this.stopped || seq !== this.scopeSeq) return;
        if (reply.callId !== null && reply.callId !== (this.call?.callId ?? null)) return;
        if (reply.scopeEpoch < this.scopeEpoch) return;
        this.adoptScope(reply.scope, reply.scopeEpoch, reply.scopeIntent);
        if (reply.scopeIntent >= seq) outcome = "confirmed";
      } catch (err) {
        if (this.stopped || seq !== this.scopeSeq) return;
        outcome = this.isDefiniteScopeRefusal(err) ? "refused" : "unknown";
        if (outcome === "refused" && err instanceof ApiError) refusal = err;
      } finally {
        this.scopePushInFlight -= 1;
        if (!this.stopped && this.scopePushInFlight === 0) this.paintScope();
      }
      if (this.stopped || seq !== this.scopeSeq) return;
      if (outcome === "confirmed") {
        this.confirmedNavRevision = Math.max(this.confirmedNavRevision, sentRevision);
        this.paintScope();
        return;
      }
      if (outcome === "refused") {
        if (refusal?.code === "PANEL_UPDATE_REQUIRED") {
          this.updateRequired = true;
          this.announceUpdateRequired();
        } else {
          this.notify(PANEL_COPY.scopeRefused, "warn");
        }
        this.scopeMode = this.scope.mode;
        this.paintScope();
        if (refusal?.code === "BAD_REQUEST") await this.repairPosition();
        await this.refreshStatus();
        return;
      }
      if (this.scopeAckedIntent >= seq) {
        this.paintScope();
        return;
      }
      this.scopeDoubtIntent = seq;
      this.paintScope();
      await this.reconcileScope(seq, scope);
    }
    /**
     * Repair this window's position, without touching the boundary.
     *
     * Used after a definite refusal: that write did not apply, but the person may
     * have moved, and every later decision is stamped with the newer position.
     * Without a repair, later legitimate moves are refused for the rest of the
     * call, and an earlier write whose repair read was lost stays in doubt.
     *
     * The request names no boundary. The service raises the revision it stamps on
     * this call's decisions (never lowering it) and answers with the boundary,
     * epoch and human intent it already enforces, which is painted here. So a
     * cached broader boundary is never replayed, an applied narrowing whose
     * acknowledgement was lost is never undone, and a newer human choice is never
     * replaced. The reply's intent, not its position, is the evidence that can
     * settle an earlier write whose fate was unknown; a position tells nothing
     * about a request that may still be on the wire. One request only; a newer
     * scope write already on its way is not superseded. If the answer is
     * unavailable or incompatible, the call stays unconfirmed: no scope write is
     * sent as a fallback.
     */
    async repairPosition() {
      if (!this.connected) return;
      if (this.scopePushInFlight > 0) return;
      if (this.navRevision <= this.confirmedNavRevision) return;
      const sentRevision = this.navRevision;
      const sentSeq = this.scopeSeq;
      try {
        const reply = await this.api.control({
          v: 2,
          action: "position",
          payload: { navRevision: sentRevision, ...this.callBinding() }
        });
        this.serviceAnswered();
        if (this.stopped || reply.action !== "position") return;
        if (sentSeq !== this.scopeSeq) return;
        if (this.scopePushInFlight > 0) return;
        if (reply.callId !== null && reply.callId !== (this.call?.callId ?? null)) return;
        if (typeof reply.scopeEpoch !== "number" || !Number.isInteger(reply.scopeEpoch)) return;
        if (reply.scopeEpoch < this.scopeEpoch) return;
        if (typeof reply.navRevision !== "number" || !Number.isInteger(reply.navRevision)) return;
        if (reply.navRevision < sentRevision) return;
        const scope = validateCallScope(reply.scope);
        if (!scope.ok) return;
        this.adoptScope(
          scope.scope,
          reply.scopeEpoch,
          typeof reply.scopeIntent === "number" && Number.isInteger(reply.scopeIntent) ? reply.scopeIntent : void 0
        );
        this.confirmedNavRevision = Math.max(this.confirmedNavRevision, reply.navRevision);
        this.paintScope();
      } catch {
        if (this.scopeDoubtIntent !== null) this.notify(PANEL_COPY.scopeUnconfirmed, "warn");
        this.paintScope();
      }
    }
    /**
     * After a write whose fate is unknown, ask the service what it enforces now.
     * The read is issued only after the push stops counting as in flight, so the
     * status gate can adopt it — the point of the read is to be believed.
     *
     * A snapshot only settles the write when its acknowledged intent covers that
     * write. A snapshot read later but computed before the write reached the
     * service carries a lower intent; it is not proof the write cannot still land.
     * In that case the newest choice is sent once more with a newer intent, which
     * is the only bounded way to settle it without guessing. When no answer
     * comes, the bar keeps saying the boundary is not guaranteed.
     */
    async reconcileScope(seq, scope) {
      const status = await this.readStatus();
      if (this.stopped || seq !== this.scopeSeq) return;
      const liveCallId = this.call?.callId ?? null;
      const authoritative = this.connected && status !== null && liveCallId !== null && status.call.callId === liveCallId;
      if (!authoritative) {
        this.paintScope();
        this.notify(PANEL_COPY.scopeUnconfirmed, "warn");
        return;
      }
      if (this.scopeAckedIntent >= seq) {
        this.paintScope();
        return;
      }
      if (this.scopeRetry < 1) {
        this.scopeRetry += 1;
        this.scopeMode = scope.mode;
        await this.pushScope(scope);
        return;
      }
      this.paintScope();
    }
    /** A call's widened boundary ends with the call: the next one starts at the session. */
    resetScopeForNextCall() {
      this.scopeSeq += 1;
      this.scopeMode = "session";
      this.scopeEpoch = 0;
      this.navRevision = 0;
      this.confirmedNavRevision = 0;
      this.scopeAckedIntent = 0;
      this.scopeDoubtIntent = null;
      this.scopeRetry = 0;
      this.scope = this.scopeFor("session");
      this.view.setScope(this.scope, this.scopeTarget(this.scope));
    }
    /**
     * Push what this window saved last time. The service keeps keys in memory
     * only, so a restarted service starts with none; the panel is the durable
     * copy. Only the active provider's key is sent, and only when the service
     * says it has none — the panel never re-sends a key over one it did not set.
     *
     * Returns `failed` only when something was attempted and did not land; an
     * absent or already-current stored setup is `ok` and says nothing.
     */
    async restoreStoredSetup(keys) {
      let stored;
      try {
        stored = await this.deps.storage.get(STORAGE_KEYS.config);
      } catch {
        return "failed";
      }
      if (!isStoredConfig(stored)) return "ok";
      const provider = stored.provider;
      if (!PROVIDER_IDS.includes(provider)) return "ok";
      const current = this.config;
      const differs = !current || current.provider !== provider || current.model !== stored.model || (current.voice ?? null) !== stored.voice;
      let apiKey;
      if (keys && keys[provider] === false) {
        try {
          const raw = await this.deps.storage.get(keyStorageKey(provider));
          if (typeof raw === "string" && raw.trim().length > 0) apiKey = raw.trim();
        } catch {
        }
      }
      if (!differs && apiKey === void 0) return "ok";
      try {
        const reply = await this.api.control({
          v: 2,
          action: "config",
          payload: { provider, model: stored.model, voice: stored.voice, ...apiKey ? { apiKey } : {} }
        });
        this.serviceAnswered();
        this.config = reply.config;
        this.view.setConfig(reply.config);
        this.setupEpoch += 1;
        if (!this.capabilities || reply.config.provider !== this.call?.provider) {
          await this.refreshStatus();
        }
        return "ok";
      } catch {
        return "failed";
      }
    }
    async refreshStatus() {
      await this.readStatus();
    }
    /** One `/status` read, applied under its own staleness gates, or `null`. */
    async readStatus() {
      const epoch = this.setupEpoch;
      const callIdAtRead = this.call?.callId ?? null;
      try {
        const status = await this.api.status();
        if (this.stopped || this.serviceUnsupported) return null;
        this.serviceAnswered();
        this.applyStatus(status, epoch !== this.setupEpoch, callIdAtRead);
        return status;
      } catch (err) {
        this.handleApiError(err, "status");
        return null;
      }
    }
    applyStatus(status, setupIsStale = false, callIdAtRead = this.call?.callId ?? null) {
      if (this.serviceUnsupported) return;
      const adoptedCallId = this.call?.callId ?? null;
      const adoptCall = adoptedCallId === null || adoptedCallId === callIdAtRead || status.call.callId === adoptedCallId;
      if (adoptCall) {
        this.applyCall(status.call, true);
        if (this.connected && status.call.phase === "closed") {
          void this.confirmTerminalClose(status.call.callId);
        }
      }
      if (!setupIsStale) {
        this.capabilities = status.capabilities;
        this.config = status.config;
        this.keys = status.keys;
        this.view.setConfig(status.config);
        this.view.setCapabilities(status.capabilities);
      }
      this.limits = status.limits;
      const liveCallId = this.call?.callId ?? null;
      const describesLiveCall = liveCallId !== null && status.call.callId === liveCallId;
      if (this.connected && describesLiveCall && this.scopePushInFlight === 0 && status.scopeEpoch >= this.scopeEpoch) {
        this.adoptScope(status.scope, status.scopeEpoch, status.scopeIntent);
      }
      if (status.usage) {
        this.usage = status.usage;
        this.usageAt = status.now;
        this.renderUsage();
      }
      if (status.lastError && status.lastError.at > this.lastErrorAt) {
        this.renderServiceError(status.lastError);
      }
    }
    // ---------- notices ----------
    /** Paint and remember the one announced line; nothing else writes it here. */
    setStatusLine(text) {
      this.statusSentence = text;
      this.view.setStatusLine(text);
    }
    /**
     * §R5: a notice is a condition, not an attempt. While the same sentence keeps
     * describing the same condition it is delivered once; a different sentence
     * replaces the guard, so distinct failures are never collapsed into one. The
     * first notice of a condition always shows — silence is not the fix.
     */
    notify(text, level) {
      if (this.lastNotice === text) return;
      this.lastNotice = text;
      this.view.notice(text, level);
    }
    /**
     * §R5: a request the service answered proves the condition behind an outage
     * notice has cleared, so a later, separate outage notifies again. This is the
     * clearing path; without it the guard would be a muffle.
     */
    serviceAnswered() {
      this.lastNotice = null;
    }
    // ---------- connect / disconnect ----------
    /**
     * A call can only start once the selected provider has a key. Presence is the
     * service's memory, never the panel's storage: a surviving panel after a
     * service restart may hold a stored key the service has never seen, and
     * reading storage alone would open the microphone for a call the service
     * refuses.
     */
    hasServiceKey() {
      const provider = this.config?.provider;
      if (!provider) return false;
      return this.keys?.[provider] === true;
    }
    /**
     * Push the durable setup to a service whose memory is empty, then read back
     * presence. `failed` means a write was attempted and did not land; `missing`
     * means nothing was stored or the service still has no key. Both keep the
     * device closed, but only one is an absent key.
     */
    async restoreServiceSetup() {
      const push = await this.restoreStoredSetup(this.keys ?? void 0);
      if (this.stopped) return "failed";
      await this.refreshStatus();
      if (this.stopped) return "failed";
      if (this.hasServiceKey()) return "restored";
      return push === "failed" ? "failed" : "missing";
    }
    /**
     * §13 R5, and the order is not negotiable: the microphone is opened at the
     * device rate first, so a rejection happens before `connect` is ever sent and
     * the service stays at `phase:'idle'`. Only after the service names the input
     * rate does the panel start posting.
     *
     * Setup preparation and the dial share the setup boundary, so a Save that is
     * already in flight lands before this dial and a Save that starts during it
     * waits for the call. Once the service has the call, `CONFIG_LOCKED` is the
     * service's own refusal, not a race here.
     */
    async connect() {
      if (this.stopped || this.connecting || this.connected) return;
      await this.runSetupExclusive(() => this.connectNow());
    }
    async connectNow() {
      if (this.stopped || this.connecting || this.connected) return;
      if (this.serviceUnsupported) {
        this.announceUnsupportedService();
        return;
      }
      if (this.updateRequired) {
        this.announceUpdateRequired();
        return;
      }
      try {
        if (!await this.proveServiceSupport()) {
          if (this.stopped) return;
          this.refuseUnsupportedService();
          return;
        }
      } catch (err) {
        if (!this.stopped) this.handleApiError(err, "health");
        return;
      }
      if (this.stopped) return;
      if (!this.capabilities) {
        this.view.showProviderPicker();
        this.notify(PANEL_COPY.chooseProvider, "warn");
        this.setStatusLine(PANEL_COPY.chooseProvider);
        return;
      }
      if (!this.hasServiceKey()) {
        const restored = await this.restoreServiceSetup();
        if (restored !== "restored") {
          if (this.stopped) return;
          const sentence = restored === "failed" ? PANEL_COPY.restoreFailed : providerErrorCopy("MISSING_KEY", this.config?.provider ?? null).headline;
          this.view.showProviderPicker();
          this.notify(sentence, "warn");
          this.setStatusLine(sentence);
          return;
        }
      }
      this.connecting = true;
      this.micUnavailable = false;
      this.closing = false;
      this.connectionTrouble = false;
      this.uplinkUnforwarded = false;
      this.slowUplink = false;
      this.playing = false;
      this.view.clearNotice();
      this.clearRetry();
      this.view.setConnect(PANEL_COPY.connecting, false, false, false);
      this.view.setPhase("connecting", "Connecting\u2026");
      this.setStatusLine(PANEL_COPY.connecting);
      try {
        await this.ensureMicrophone();
      } catch (err) {
        this.connecting = false;
        this.renderMicFailure(err);
        return;
      }
      if (this.stopped) return;
      try {
        const reply = await this.api.control({
          v: 2,
          action: "connect-confirmed",
          payload: {
            directory: this.directory,
            scope: this.currentScope(),
            scopeConfirmation: SCOPE_CONFIRMATION_CAPABILITY,
            toolSettlement: TOOL_SETTLEMENT_CAPABILITY,
            positionRepair: POSITION_REPAIR_CAPABILITY
          }
        });
        if (this.stopped) return;
        if (this.closing) {
          await this.releaseMicrophone(true);
          return;
        }
        this.serviceAnswered();
        this.connected = true;
        this.warnedSessionLimit = false;
        this.retryAttempt = 0;
        this.capabilities = reply.capabilities;
        this.view.setCapabilities(reply.capabilities);
        this.adoptScope(reply.scope, reply.scopeEpoch, 0);
        this.applyCall(reply.call, true);
        const callId = reply.call.callId;
        if (!callId) {
          throw new ApiError("INTERNAL", "The service did not mint a call id.", false, 500);
        }
        const latest = this.scopeFor(this.scopeMode);
        if (this.navRevision > 0 || !sameScope(latest, this.scope)) await this.pushScope(latest);
        if (!callId) {
          throw new ApiError("INTERNAL", "The service did not mint a call id.", false, 500);
        }
        this.mic?.start({ callId, sampleRate: reply.capabilities.inputAudio.sampleRate });
        this.view.setConnect(PANEL_COPY.hangUp, true, true, true);
        this.view.setSettingsLocked(true);
        this.connecting = false;
        this.view.setActivity(PANEL_COPY.listening);
        if (reply.captureInUse) this.notify(PANEL_COPY.microphoneShared, "warn");
        this.renderCallSentence();
        this.flushPendingInterrupt();
      } catch (err) {
        this.connecting = false;
        this.connected = false;
        this.pendingInterruptReason = null;
        this.pendingInterruptTarget = null;
        await this.releaseMicrophone(true);
        if (this.stopped || this.closing) return;
        if (await this.confirmServiceMismatch()) {
          this.view.setSettingsLocked(false);
          this.view.setConnect(PANEL_COPY.call, false, false, false);
          return;
        }
        this.handleApiError(err, "connect");
        this.view.setConnect(PANEL_COPY.call, true, false, false);
        this.view.setSettingsLocked(false);
      }
    }
    /**
     * §4.3: the service accepted the chunk, but `forwarded: false` means it never
     * reached the provider (a degraded reconnect). That is silent by contract, so
     * the panel says it once per episode and re-arms when audio flows again.
     */
    noteUplinkReply(reply) {
      if (!this.connected) return;
      if (!reply.accepted) return;
      if (reply.forwarded) {
        this.uplinkUnforwarded = false;
        return;
      }
      if (this.uplinkUnforwarded) return;
      this.uplinkUnforwarded = true;
      this.notify(PANEL_COPY.micNotForwarded, "warn");
    }
    /** Open the host microphone and build the capture graph. Posts nothing yet. */
    async ensureMicrophone() {
      if (this.mic || this.micOpening) return;
      this.micOpening = true;
      const session2 = new MicSession({
        open: this.deps.openMicrophone,
        createContext: this.deps.createCaptureContext ?? defaultCaptureContext,
        send: (chunk, call) => this.api.audioInput(toAudioInputRequest(chunk, call)).then((reply) => {
          this.serviceAnswered();
          if (chunk.samples > 0) this.noteUplinkReply(reply);
          return reply;
        }),
        onSpeechStart: () => this.onSpeechStart(),
        onLevel: (level) => this.view.setLevel(level),
        onEnded: (reason) => this.onMicrophoneEnded(reason),
        onOverflow: () => {
          this.slowUplink = true;
          this.view.setActivity(PANEL_COPY.networkSlow);
        },
        onRecovered: () => {
          if (!this.slowUplink) return;
          this.slowUplink = false;
          this.view.setActivity(gateSentence(this.call?.micGate ?? "open"));
        },
        onDropped: (count, ms) => this.notify(PANEL_COPY.uplinkDropped(count, ms), "warn"),
        onCaptureStalled: () => this.notify(PANEL_COPY.micStalled, "warn"),
        onSilentCapture: () => this.notify(PANEL_COPY.micSilent, "warn"),
        onLost: () => {
        },
        onBug: (chunk, err) => {
          console.error("[panel] uplink chunk refused:", chunk.samples, err?.message);
        },
        // `onGap` is deliberately not wired. The service turns the same missing
        // sequence numbers into one `notice` on the downlink (`Microphone audio
        // gap`), so notifying from this acknowledgement too would put two sentences
        // in front of the user for one lost chunk. The notice is also the reliable
        // half: a POST whose reply is lost is retried as `duplicate` and would
        // never report the gap here, while the notice is already in the ring.
        onFatal: (err) => this.onUplinkFatal(err),
        onSuperseded: () => this.handleSuperseded("audio/input")
      });
      this.mic = session2;
      try {
        await session2.open();
        if (this.stopped) {
          try {
            session2.abort();
          } catch {
          }
          if (this.mic === session2) this.mic = null;
          return;
        }
        this.view.setMicGate("open");
      } catch (err) {
        try {
          session2.abort();
        } catch {
        }
        this.mic = null;
        throw err;
      } finally {
        this.micOpening = false;
      }
    }
    /** §8.2: render the exact sentence. `connect` is never sent on this path. */
    renderMicFailure(err) {
      const code = typeof err?.code === "string" ? err.code : null;
      const copy = micErrorCopy(code);
      this.micUnavailable = true;
      this.view.setPhase("error", "Microphone unavailable");
      this.setStatusLine(copy.sentence);
      this.view.setActivity(copy.sentence);
      this.view.showMicError(copy.sentence, copy.retry, copy.retry ? () => void this.connect() : null);
      this.view.setConnect(PANEL_COPY.call, copy.retry, false, false);
      void this.releaseMicrophone(false);
    }
    /**
     * §13.2 G1: name the call this control is about.
     *
     * A request can outlive the call it was made for — a Stop still in flight
     * when the window reconnects — and the service answers `NO_CALL` for an id it
     * no longer holds instead of applying it to the call this window holds now.
     */
    callBinding() {
      const callId = this.call?.callId ?? null;
      return callId === null ? {} : { callId };
    }
    async disconnect() {
      if (!this.connected && !this.mic) return;
      this.closing = true;
      if (this.call?.callId) this.retiredCallIds.add(this.call.callId);
      this.playing = false;
      this.player.stopAndDiscard();
      this.setStatusLine(PANEL_COPY.disconnecting);
      this.view.clearNotice();
      this.view.setConnect(PANEL_COPY.disconnecting, false, true, false);
      await this.releaseMicrophone(true);
      let reply = null;
      try {
        reply = await this.api.control({ v: 2, action: "disconnect", payload: this.callBinding() });
      } catch (err) {
        if (!(err instanceof ApiError) || err.code !== "NO_CALL" && err.code !== "SUPERSEDED") {
          this.handleApiError(err, "disconnect");
        }
      }
      if (this.stopped) return;
      if (reply) {
        this.serviceAnswered();
        this.applyCall(reply.call, true);
      }
      this.connected = false;
      this.connecting = false;
      this.connectionTrouble = false;
      this.closeOpenTurns();
      this.view.setMicGate("muted");
      this.view.setConnect(PANEL_COPY.call, true, false, false);
      this.view.setSettingsLocked(false);
      this.view.clearNotice();
      this.view.setPhase("idle", "Disconnected");
      this.setStatusLine(PANEL_COPY.idle);
      this.view.setActivity(PANEL_COPY.idle);
      this.resetScopeForNextCall();
    }
    async releaseMicrophone(flush) {
      const mic = this.mic;
      this.mic = null;
      if (!mic) return;
      try {
        if (flush) await mic.stop();
        else mic.abort();
      } catch {
      }
    }
    // ---------- terminal close ----------
    /**
     * Decide whether a provider close ended the call.
     *
     * The wire record for a close is identical in both cases: `call_state` with
     * `phase:'closed'` and the call id still attached (the service nulls it only
     * after emitting). `willReconnect` is adapter-internal and never appears in a
     * panel event. The documented state after the service has really let go is
     * `callId: null` — `CallState.callId` is nullable for exactly that — while a
     * reconnect keeps the id because the service still owns the call.
     *
     * So: re-read `/status`, which has no side effect and does not renew the
     * lease, and tear down only when it reports no call id. A failed read decides
     * nothing: the panel stays live around a lost socket, which is true, and the
     * user can still hang up.
     */
    async confirmTerminalClose(closedCallId) {
      if (this.stopped || !this.connected || this.terminalCheckInFlight) return;
      this.terminalCheckInFlight = true;
      try {
        let status;
        try {
          status = await this.api.status();
        } catch {
          if (!this.stopped && this.connected && this.call?.phase === "closed") {
            this.notify(PANEL_COPY.connectionUnknown, "warn");
          }
          return;
        }
        this.serviceAnswered();
        if (this.stopped) return;
        if (!this.connected || this.call?.phase !== "closed") return;
        if ((this.call?.callId ?? null) !== closedCallId) return;
        if (status.call.callId !== null) {
          if (status.call.phase !== "closed") this.applyCall(status.call, true);
          return;
        }
        this.applyCall(status.call, true);
        this.finishTerminalClose();
      } finally {
        this.terminalCheckInFlight = false;
      }
    }
    /**
     * The service has no call left. Release everything locally; never send
     * `disconnect`, because there is nothing to disconnect and the terminal close
     * already ended the provider on the service side.
     */
    finishTerminalClose() {
      this.connected = false;
      this.connecting = false;
      this.closing = true;
      this.connectionTrouble = false;
      this.playing = false;
      this.clearRetry();
      this.clearInterruptRetry();
      void this.releaseMicrophone(false);
      this.player.stopAndDiscard();
      this.closeOpenTurns();
      this.stoppedTurns.clear();
      this.seenAssistantTurns.clear();
      this.lastStop = null;
      this.view.setMicGate("muted");
      this.view.setConnect(PANEL_COPY.call, true, false, false);
      this.view.setSettingsLocked(false);
      this.view.clearNotice();
      this.view.setPhase("idle", "Disconnected");
      this.setStatusLine(PANEL_COPY.idle);
      this.view.setActivity(PANEL_COPY.idle);
      this.resetScopeForNextCall();
      this.notify(PANEL_COPY.callEnded, "info");
    }
    // ---------- barge-in ----------
    /**
     * §6.1's four steps, in this order and no other, when the Stop cannot name
     * the reply it cuts:
     *   1. bump the panel's playback generation,
     *   2. read which replies the player still holds (queued or sounding),
     *   3. stop every scheduled source and drop the queued chunks from the older
     *      generation,
     *   4. tell the service, so the provider cancels too and the bump is echoed.
     *
     * Actual playback ownership decides who is cut, because it is the only
     * evidence of what the user is hearing. A reply whose transcript opened but
     * whose audio has not reached this panel is not audible and is not a target;
     * one audible reply with a newer open transcript is still an unambiguous
     * Stop, not a reason to fall back to a blind floor.
     *
     * When one audible reply can be named, its id is the fence and the blind
     * generation bump is skipped: the provider may already be generating a newer
     * reply this panel has not received, and the floor would hide it. The same
     * request still tells the service (step 4), naming that reply.
     *
     * Step 4 is not optional: a bump the service never echoes leaves the panel
     * ahead of the authority, and every later chunk is dropped — a call that
     * looks alive and sounds dead.
     */
    onSpeechStart() {
      if (!this.connected) return;
      this.bargeIn("user-speech");
    }
    /** Local barge-in, shared by the VAD and the Stop button (`reason:'operator'`). */
    bargeIn(reason) {
      if (!this.connected && !this.connecting) return;
      const held = /* @__PURE__ */ new Set();
      for (const turnId of this.player.heldTurns()) {
        if (turnId) held.add(turnId);
      }
      const openAssistant = /* @__PURE__ */ new Set();
      for (const [turnId, role] of this.openTurns) {
        if (role === "assistant" && turnId) openAssistant.add(turnId);
      }
      const known = new Set(this.seenAssistantTurns);
      for (const turnId of held) known.add(turnId);
      for (const turnId of openAssistant) known.add(turnId);
      const callId = this.call?.callId ?? null;
      const priorStop = this.lastStop;
      if (reason === "operator" && priorStop !== null && priorStop.callId === callId && held.size === 0 && [...known].every((turnId) => priorStop.seen.has(turnId))) {
        return;
      }
      this.lastStop = { callId, seen: known };
      if (held.size > 0) {
        for (const turnId of held) this.stoppedTurns.add(turnId);
        this.player.stopTurns(held);
        for (const turnId of held) this.closeTurn(turnId, "assistant");
        if (held.size === 1) {
          const [target] = held;
          void this.echoInterrupt(reason, target);
        }
        return;
      }
      if (openAssistant.size > 0) {
        for (const turnId of openAssistant) {
          this.stoppedTurns.add(turnId);
          this.closeTurn(turnId, "assistant");
        }
        if (openAssistant.size === 1) {
          const [target] = openAssistant;
          void this.echoInterrupt(reason, target);
        }
        return;
      }
      this.playbackGeneration = Math.max(this.playbackGeneration, this.call?.generation ?? 0) + 1;
      this.player.stopPlayback();
      this.player.dropBelow(this.playbackGeneration);
      this.closeAssistantTurns();
      void this.echoInterrupt(reason, null);
    }
    /**
     * §13.2 G3. The local bump is ahead of the service until the service echoes a
     * generation at least as high. One that comes back lower is not accepted and
     * not announced: the interrupt is re-sent until the echo catches up, because
     * a panel left ahead of the authority drops every later chunk and looks alive
     * while sounding dead.
     *
     * A failed echo is retried too, and for the same reason: G3 says a bump the
     * service never echoed is re-sent until an echo with `gen >= playbackGeneration`
     * arrives or the call id changes. The failures that stop the loop are the ones
     * that end the call under us: `SUPERSEDED` and `UNAUTHENTICATED` end the
     * session, and `NO_CALL` says the service has no call left to echo into. The
     * retry is one timer and one request in flight at a time, so it cannot storm;
     * it ends when the call ends. A retry re-sends the reply the Stop named: without
     * it the service would fall back to cancelling whatever it now has in flight.
     */
    async echoInterrupt(reason, target) {
      if (this.stopped) return;
      if (!this.connected) {
        if (this.connecting) {
          this.pendingInterruptReason = reason;
          this.pendingInterruptTarget = target;
        }
        return;
      }
      if (this.interruptInFlight) {
        this.interruptQueued = true;
        this.pendingInterruptReason = reason;
        this.pendingInterruptTarget = target;
        return;
      }
      this.interruptInFlight = true;
      try {
        const reply = await this.api.control({
          v: 2,
          action: "interrupt",
          payload: {
            reason,
            ...this.callBinding(),
            ...target === null ? {} : { turnId: target },
            // A named Stop does not raise the floor itself. Sending the current
            // one lets a service that lost an earlier echo catch up to the
            // panel instead of re-sending forever.
            generation: this.playbackGeneration
          }
        });
        this.serviceAnswered();
        const echoed = typeof reply.generation === "number" ? reply.generation : 0;
        if (echoed > this.playbackGeneration) {
          this.playbackGeneration = echoed;
          this.player.dropBelow(echoed);
        }
        if (echoed < this.playbackGeneration) this.scheduleInterruptRetry(reason, target);
      } catch (err) {
        if (err instanceof ApiError) {
          if (err.code === "SUPERSEDED") {
            this.stop("superseded");
            return;
          }
          if (err.code === "UNAUTHENTICATED") {
            this.onFatalAuth(err);
            return;
          }
          if (err.code === "NO_CALL") {
            this.clearInterruptRetry();
            return;
          }
        }
        this.scheduleInterruptRetry(reason, target);
      } finally {
        this.interruptInFlight = false;
        if (this.interruptQueued) {
          this.interruptQueued = false;
          const queuedReason = this.pendingInterruptReason;
          const queuedTarget = this.pendingInterruptTarget;
          this.pendingInterruptReason = null;
          this.pendingInterruptTarget = null;
          if (queuedReason !== null) void this.echoInterrupt(queuedReason, queuedTarget);
        }
      }
    }
    scheduleInterruptRetry(reason, target) {
      if (this.interruptTimer || !this.connected || this.stopped) return;
      const delay = this.deps.interruptRetryMs ?? INTERRUPT_RETRY_MS;
      this.interruptTimer = setTimeout(() => {
        this.interruptTimer = null;
        void this.echoInterrupt(reason, target);
      }, delay);
    }
    clearInterruptRetry() {
      if (this.interruptTimer) {
        clearTimeout(this.interruptTimer);
        this.interruptTimer = null;
      }
      this.interruptQueued = false;
      this.pendingInterruptReason = null;
      this.pendingInterruptTarget = null;
    }
    /** B4: send the Stop that was held while the connect reply was in flight. */
    flushPendingInterrupt() {
      const reason = this.pendingInterruptReason;
      if (reason === null) return;
      const target = this.pendingInterruptTarget;
      this.pendingInterruptReason = null;
      this.pendingInterruptTarget = null;
      void this.echoInterrupt(reason, target);
    }
    // ---------- poll loop ----------
    /**
     * §4.4. One request at a time, `cursor` advanced before dispatch, 250 ms
     * backoff on a transport error. `SUPERSEDED` and `UNAUTHENTICATED` end the
     * loop for good (§13 R9).
     */
    startPoll() {
      if (this.polling || this.stopped) return;
      this.polling = true;
      const generation = ++this.pollGeneration;
      void this.pollLoop(generation);
    }
    async pollLoop(generation) {
      while (this.polling && !this.stopped && generation === this.pollGeneration) {
        let batch;
        const previousCursor = this.cursor;
        try {
          batch = await this.api.events(this.cursor, this.deps.pollTimeoutMs ?? POLL_TIMEOUT_MS);
          this.serviceAnswered();
        } catch (err) {
          if (!this.handlePollFailure(err)) return;
          await this.sleep(this.deps.pollBackoffMs ?? POLL_BACKOFF_MS);
          continue;
        }
        if (this.stopped || generation !== this.pollGeneration) return;
        this.cursor = batch.cursor;
        const batchCallId = batch.call.callId;
        if (batchCallId !== null && this.retiredCallIds.has(batchCallId)) continue;
        this.applyCall(batch.call, false);
        if (batch.truncated || batch.cursor < previousCursor) {
          this.onTruncated(batch, previousCursor);
        }
        try {
          for (const event of batch.events) this.dispatch(event);
        } catch (err) {
          console.error("[panel] event dispatch failed:", err?.message ?? err);
          this.stop("dispose");
          return;
        }
      }
    }
    /** Returns false when the loop must end. */
    handlePollFailure(err) {
      if (err instanceof ApiError) {
        if (err.code === "SUPERSEDED") {
          this.handleSuperseded("poll");
          return !this.stopped;
        }
        if (err.code === "UNAUTHENTICATED") {
          this.onFatalAuth(err);
          return false;
        }
      }
      if (err instanceof TransportError) return true;
      if (err instanceof ApiError) {
        this.notify(apiErrorMessage(err), "warn");
        return true;
      }
      return true;
    }
    /**
     * §7.4 + §13.2 G3: the next record this panel expected is no longer
     * replayable — audio evicted under pressure, or every record (control ones
     * included) cleared by a disconnect or a replaced call — so it cannot know
     * what it missed.
     *
     * Two things happen here, and keeping them apart is the point:
     *
     *  - the generation floor rises to `max(panel, service)`, exactly as before.
     *    A truncated read never lowers it (G3); lowering would leave the panel
     *    deaf at the service's live generation while the screen still said
     *    Connected.
     *  - the audio already received and scheduled keeps playing. It belongs to
     *    this call and this generation; a hole in the records does not make it
     *    stale. Cutting it here is what turned one recoverable gap into a second,
     *    audible gap. Only a floor that actually rises (a barge-in, or a new call
     *    that now owns the generation) or a teardown may stop it; `closing`
     *    already discarded the queue.
     *
     * What gets said is decided here, once, from three distinct facts:
     *
     *  - `dropped > 0`: reply audio this window can never receive, counted by the
     *    service from the records it evicted above this window's own cursor.
     *  - `dropped === null`: speech was lost, but the count is not known (a
     *    deliberate teardown abandoned it, or the backlog outgrew the service's
     *    memory). "Some", never a fabricated number.
     *  - a batch whose cursor is below the one this window held: the service
     *    restarted or forgot this call. Nothing in the ring is replayable and
     *    nothing can be counted, so it is named as a discontinuity rather than as
     *    lost speech.
     *
     * A same-generation truncation that lost no audio record is silent: the reader
     * may have missed a `call_state` or a transcript, and saying "speech was lost"
     * for that is the false warning this repair removes.
     */
    onTruncated(batch, previousCursor) {
      const next = Math.max(this.playbackGeneration, batch.call.generation);
      const generationRose = next > this.playbackGeneration;
      this.playbackGeneration = next;
      if (generationRose) this.player.stopPlayback();
      this.player.resetGeneration(this.playbackGeneration);
      if (!this.audioWarningsApply()) return;
      if (typeof batch.dropped === "number" && batch.dropped > 0) {
        this.notify(PANEL_COPY.audioGap(batch.dropped), "warn");
        return;
      }
      if (generationRose) {
        this.notify("Audio restarted: this window moved to a newer generation and could not replay what it missed.", "warn");
        return;
      }
      if (batch.dropped === null || batch.cursor < previousCursor) {
        this.notify(PANEL_COPY.audioGapUnknown, "warn");
      }
    }
    /**
     * An audio-loss warning is about a call the user still holds or is opening.
     * On an idle panel, or behind a teardown that already discarded the queue, it
     * describes bytes nobody is going to hear; showing it after Hang up is a
     * stale alarm. The cursor and generation bookkeeping still runs either way.
     */
    audioWarningsApply() {
      return !this.closing && (this.connected || this.connecting);
    }
    dispatch(event) {
      switch (event.type) {
        case "audio": {
          if (this.closing) return;
          if (event.turnId && this.stoppedTurns.has(event.turnId)) return;
          if (event.gen < this.playbackGeneration) return;
          const accepted = this.player.play({
            gen: event.gen,
            pcmBase64: event.pcmBase64,
            sampleRate: event.sampleRate,
            ...event.turnId ? { turnId: event.turnId } : {}
          });
          if (accepted && event.turnId) this.seenAssistantTurns.add(event.turnId);
          return;
        }
        case "transcript": {
          this.renderTranscript(event);
          return;
        }
        case "tool_call": {
          if (event.executor !== "panel") return;
          const incarnation = this.call?.callId ?? null;
          if (event.callIncarnation !== incarnation) return;
          const handledKey = `${event.callIncarnation}:${event.callId}`;
          if (this.handledToolCalls.has(handledKey)) return;
          this.handledToolCalls.add(handledKey);
          if (this.handledToolCalls.size > 200) {
            const oldest = this.handledToolCalls.values().next().value;
            if (oldest !== void 0) this.handledToolCalls.delete(oldest);
          }
          const revisionKnown = typeof event.navRevision === "number" && Number.isInteger(event.navRevision) && event.navRevision >= 0;
          const positionCurrent = revisionKnown && event.navRevision === this.navRevision;
          const positionOlder = revisionKnown && event.navRevision < this.navRevision;
          const reachCurrent = typeof event.scopeEpoch === "number" && Number.isInteger(event.scopeEpoch) && event.scopeEpoch === this.scopeEpoch;
          const reachOlder = typeof event.scopeEpoch === "number" && event.scopeEpoch < this.scopeEpoch;
          if (event.name === "show" && (!positionCurrent || !reachCurrent)) {
            const say = reachOlder ? PANEL_COPY.scopeChanged : positionOlder ? PANEL_COPY.windowMoved : PANEL_COPY.toolUnconfirmed;
            void this.postToolResult(event.callId, { ok: false, say });
            return;
          }
          void this.runPanelTool(event);
          return;
        }
        case "scope": {
          const liveCallId = this.call?.callId ?? null;
          if (this.connected && liveCallId !== null && event.callId === liveCallId) {
            if (event.scopeEpoch >= this.scopeEpoch) {
              this.adoptScope(event.scope, event.scopeEpoch, event.scopeIntent);
            }
          }
          return;
        }
        case "tool_result": {
          console.debug("[panel] tool_result", event.name, event.ok ? "ok" : "failed");
          this.view.setActivity(event.ok ? "That action finished." : "That action failed.");
          return;
        }
        case "interrupted": {
          const floor = this.playbackGeneration;
          this.playbackGeneration = Math.max(floor, event.gen);
          const target = event.turnId ?? null;
          if (target !== null) {
            this.stoppedTurns.add(target);
            this.closeTurn(target, "assistant");
            if (this.player.heldTurns().has(target)) {
              this.player.stopTurns(/* @__PURE__ */ new Set([target]));
            }
            return;
          }
          if (event.gen <= floor) return;
          this.player.stopPlayback();
          this.player.dropBelow(this.playbackGeneration);
          this.closeAssistantTurns();
          return;
        }
        case "turn_complete": {
          this.closeTurn(event.turnId, event.role);
          return;
        }
        case "usage": {
          this.usage = event.usage;
          this.usageAt = this.now();
          this.renderUsage();
          return;
        }
        case "call_state": {
          const wasConnected = this.connected;
          this.applyCall(event.call, true);
          if (wasConnected && event.call.phase === "closed") {
            void this.confirmTerminalClose(event.call.callId);
          }
          return;
        }
        case "microphone": {
          this.view.setMicGate(event.gate);
          this.mic?.setGate(event.gate);
          if (this.connected && this.call !== null) this.call = { ...this.call, micGate: event.gate };
          this.renderCallSentence();
          return;
        }
        case "error": {
          this.renderServiceError({
            code: event.code,
            message: event.message,
            retryable: event.retryable,
            at: this.now()
          });
          return;
        }
        case "notice": {
          this.notify(event.text, event.level);
          return;
        }
        default:
          return;
      }
    }
    // ---------- transcript ----------
    renderTranscript(event) {
      const role = event.role;
      if (role === "assistant" && event.turnId && !this.stoppedTurns.has(event.turnId)) {
        this.seenAssistantTurns.add(event.turnId);
      }
      const dim = this.isBackchannel(role, event.text);
      this.view.transcript({
        role,
        text: event.text,
        turnId: event.turnId,
        final: event.final,
        dim
      });
      if (event.final) this.openTurns.delete(event.turnId);
      else this.openTurns.set(event.turnId, role);
    }
    /**
     * §3.1: with `backchannelDetection`, a one- or two-word user line inside the
     * model's turn is an acknowledgement, not a turn. It is rendered dimmed.
     */
    isBackchannel(role, text) {
      if (role !== "user" || !this.capabilities?.backchannelDetection) return false;
      const words = text.trim().split(/\s+/).filter(Boolean);
      if (words.length === 0 || words.length > 2) return false;
      for (const [turnId, openRole] of this.openTurns) {
        if (openRole === "assistant" && turnId) return true;
      }
      return false;
    }
    closeTurn(turnId, role) {
      this.openTurns.delete(turnId);
      this.view.closeTurn(turnId);
      if (role === "assistant" && !this.hasOpenAssistantTurn()) {
        this.view.setActivity(PANEL_COPY.listening);
      }
    }
    hasOpenAssistantTurn() {
      for (const [turnId, role] of this.openTurns) {
        if (role === "assistant" && turnId) return true;
      }
      return false;
    }
    closeAssistantTurns() {
      for (const [turnId, role] of Array.from(this.openTurns)) {
        if (role !== "assistant") continue;
        this.openTurns.delete(turnId);
        this.view.closeTurn(turnId);
      }
    }
    closeOpenTurns() {
      for (const turnId of Array.from(this.openTurns.keys())) this.view.closeTurn(turnId);
      this.openTurns.clear();
    }
    // ---------- panel tools ----------
    /**
     * §5.2/§5.4: `show` and `standby`, and nothing else. Both end with one
     * `tool_result`, including the failure case — a tool the model never hears
     * back from is a tool that hangs the conversation.
     */
    async runPanelTool(event) {
      let output;
      try {
        if (event.name === "show") {
          if (!event.resolved) {
            output = { ok: false, say: "I could not tell which session you meant." };
          } else {
            await this.deps.openSession(event.resolved.sessionId);
            const currentIncarnation = this.call?.callId ?? null;
            const sameCall = currentIncarnation === event.callIncarnation;
            const sameReach = event.scopeEpoch === this.scopeEpoch;
            const landed = this.hostSessionId === event.resolved.sessionId;
            const named = sameCall && sameReach && (event.navRevision === this.navRevision || landed);
            output = {
              ok: true,
              say: named ? truncateSay(PANEL_COPY.toolMoved(event.resolved.title)) : truncateSay(PANEL_COPY.toolOpened)
            };
          }
        } else if (event.name === "standby") {
          output = await this.runStandby(event);
        } else {
          output = { ok: false, say: PANEL_COPY.unsupportedTool };
        }
      } catch {
        output = { ok: false, say: event.name === "show" ? PANEL_COPY.toolMoveFailed : PANEL_COPY.standbyFailed };
      }
      await this.postToolResult(event.callId, output);
    }
    async runStandby(event) {
      const on = event.args["on"] === true;
      const minutes = readMinutes(event.args);
      const reply = await this.api.control({
        v: 2,
        action: "standby",
        payload: { ...on && minutes !== void 0 ? { on, minutes } : { on }, ...this.callBinding() }
      });
      this.serviceAnswered();
      this.view.setMicGate(reply.micGate);
      this.mic?.setGate(reply.micGate);
      this.renderCallSentence();
      const say = reply.micGate === "standby" ? minutes === void 0 ? PANEL_COPY.standby : PANEL_COPY.standbyOn(minutes) : PANEL_COPY.standbyOff;
      return { ok: true, say };
    }
    async postToolResult(callId, output) {
      try {
        await this.api.control({ v: 2, action: "tool_result", payload: { callId, output } });
        this.serviceAnswered();
      } catch (err) {
        this.handleApiError(err, "tool_result");
      }
    }
    // ---------- config ----------
    /**
     * §4.5 `config`: provider, model, voice. The panel stores its own copy and
     * pushes it; the service's reply is the truth shown afterwards. Nothing about
     * a key travels in either direction (§10 S4).
     */
    async saveConfig(next, apiKey) {
      if (this.serviceUnsupported) {
        this.announceUnsupportedService();
        return false;
      }
      return this.runSetupExclusive(async () => {
        if (this.stopped) return false;
        return this.saveConfigNow(next, apiKey);
      });
    }
    async saveConfigNow(next, apiKey) {
      if (this.serviceUnsupported) {
        this.announceUnsupportedService();
        return false;
      }
      try {
        const payload = apiKey && apiKey.length > 0 ? { ...next, apiKey } : next;
        const reply = await this.api.control({ v: 2, action: "config", payload });
        this.serviceAnswered();
        this.config = reply.config;
        this.view.setConfig(reply.config);
        this.setupEpoch += 1;
        try {
          await this.deps.storage.set(STORAGE_KEYS.config, reply.config);
          if (apiKey && apiKey.length > 0) {
            await this.deps.storage.set(keyStorageKey(reply.config.provider), apiKey);
          }
        } catch {
        }
        if (!this.capabilities || reply.config.provider !== this.call?.provider) {
          await this.refreshStatus();
        }
        if (!this.connected && this.statusSentence === PANEL_COPY.restoreFailed && this.hasServiceKey()) {
          this.setStatusLine(PANEL_COPY.idle);
        }
        this.notify(
          reply.appliedToLive ? "Applied to the live call." : "Settings saved.",
          "info"
        );
        return true;
      } catch (err) {
        if (err instanceof ApiError && (err.code === "CONFIG_FIELD_REFUSED" || err.code === "CONFIG_LOCKED")) {
          this.view.showError(
            {
              code: err.code,
              message: err.field ? `${err.code}: ${err.field}` : err.code,
              retryable: false,
              at: this.now()
            },
            providerErrorCopy(err.code, this.config?.provider ?? null).headline,
            null
          );
          return false;
        }
        this.handleApiError(err, "config");
        return false;
      }
    }
    // ---------- text ----------
    async sendText(text) {
      const trimmed = text.trim();
      if (!trimmed) return;
      if (!this.connected) {
        this.notify(PANEL_COPY.stopNoCall, "warn");
        return;
      }
      try {
        await this.api.control({ v: 2, action: "text", payload: { text: trimmed, ...this.callBinding() } });
        this.serviceAnswered();
      } catch (err) {
        this.handleApiError(err, "text");
      }
    }
    async setMuted(muted2) {
      try {
        const reply = await this.api.control({ v: 2, action: "mute", payload: { muted: muted2, ...this.callBinding() } });
        this.serviceAnswered();
        this.view.setMicGate(reply.micGate);
        this.mic?.setGate(reply.micGate);
        if (this.call !== null) this.call = { ...this.call, micGate: reply.micGate };
        this.renderCallSentence();
      } catch (err) {
        if (err instanceof ApiError && err.code === "NO_CALL" && this.connected && this.call?.phase === "closed") {
          return;
        }
        this.handleApiError(err, "mute");
      }
    }
    // ---------- failures ----------
    /** Re-state the only recovery a cached panel has; Connect must not mask it. */
    announceUpdateRequired() {
      const sentence = PANEL_UPDATE_REQUIRED_SENTENCE;
      this.notify(sentence, "warn");
      this.setStatusLine(sentence);
    }
    /**
     * The read-only proof, before any lease-changing request: does this service
     * enforce the boundary this window states, and settle a dispatched panel tool
     * truthfully? `/health` is free of side effects, and both literals are
     * protocol revisions, not a version.
     *
     * A malformed body is not proof. `ok`, `v`, `service` and both literals are
     * checked so a proxy's error page or a partial body cannot pass. A service
     * that advertises only the older literal can still move a screen and then
     * report that it did not, so it is refused before attach and before any key.
     */
    async proveServiceSupport() {
      const health = await this.api.health();
      this.serviceAnswered();
      if (health === null || typeof health !== "object") return false;
      return health.ok === true && health.v === 2 && health.service === "chambervoice" && health.scopeConfirmation === SCOPE_CONFIRMATION_CAPABILITY && health.toolSettlement === TOOL_SETTLEMENT_CAPABILITY && health.positionRepair === POSITION_REPAIR_CAPABILITY;
    }
    /**
     * After a gated handshake failed, read the proof again. `true` means the
     * service cannot enforce scope and the screen has been repainted; `false`
     * leaves the original failure to its normal handling.
     */
    async confirmServiceMismatch() {
      if (this.serviceUnsupported) {
        this.announceUnsupportedService();
        return true;
      }
      if (this.stopped) return false;
      let proven;
      try {
        proven = await this.proveServiceSupport();
      } catch {
        return false;
      }
      if (proven) return false;
      if (this.stopped) return true;
      this.refuseUnsupportedService();
      return true;
    }
    /**
     * A service too old to enforce the boundary. Nothing can be attached or
     * called, so no scope is painted as confirmed and no provider setup is
     * offered: the only fact on screen is which half must change.
     */
    refuseUnsupportedService() {
      this.serviceUnsupported = true;
      this.polling = false;
      this.pollGeneration += 1;
      if (this.statusTimer) clearInterval(this.statusTimer);
      this.statusTimer = null;
      if (this.usageTimer) clearInterval(this.usageTimer);
      this.usageTimer = null;
      const sentence = SERVICE_UPDATE_REQUIRED_SENTENCE;
      this.view.setScopeUnenforceable(sentence);
      this.announceUnsupportedService();
    }
    announceUnsupportedService() {
      const sentence = SERVICE_UPDATE_REQUIRED_SENTENCE;
      this.notify(sentence, "warn");
      this.setStatusLine(sentence);
    }
    renderServiceError(error) {
      this.lastErrorAt = Math.max(this.lastErrorAt, error.at);
      const copy = providerErrorCopy(error.code, this.config?.provider ?? null);
      if (error.code === "PANEL_UPDATE_REQUIRED") {
        this.updateRequired = true;
        this.notify(copy.headline, "warn");
      }
      if (copy.silent) {
        if (copy.headline) this.view.setActivity(copy.headline);
        return;
      }
      if (copy.logOnly) {
        this.notify(copy.headline, "warn");
        return;
      }
      this.view.showError(error, copy.headline, this.retryHandler(copy));
      this.view.setPhase("error", copy.headline);
      this.setStatusLine(copy.headline);
    }
    handleApiError(err, where) {
      if (err instanceof ApiError) {
        if (err.code === "SUPERSEDED") {
          this.handleSuperseded(where);
          return;
        }
        if (err.code === "UNAUTHENTICATED") {
          this.onFatalAuth(err);
          return;
        }
        this.renderServiceError({
          code: err.code,
          message: apiErrorMessage(err),
          retryable: err.retryable,
          at: this.now()
        });
        return;
      }
      console.warn(`[panel] ${where} failed:`, err?.message);
      this.notify("Could not reach ChamberVoice.", "warn");
      this.view.setPhase("error", "ChamberVoice unreachable");
      this.setStatusLine("Could not reach ChamberVoice.");
      const unavailable = providerErrorCopy("SERVICE_UNAVAILABLE", null);
      this.view.showError(
        {
          code: "SERVICE_UNAVAILABLE",
          message: err?.message || "The service did not answer.",
          retryable: true,
          at: this.now()
        },
        unavailable.headline,
        this.connectRetryHandler()
      );
    }
    /**
     * A `409 SUPERSEDED`.
     *
     * The current service never sends one: a call belongs to the window that
     * started it, so another window cannot take it over, and an ownership
     * mismatch is answered `NO_CALL` for the other caller. A panel bundled against
     * an older service can still see it, and the only safe reading of the old
     * service's verdict is that this window must stop: it would otherwise keep a
     * microphone open and post into a call that is no longer its own.
     *
     * This is deliberately a local stop. There is no lease to re-read and no
     * artifact 409 to re-issue: both belonged to the removed one-window model.
     */
    handleSuperseded(_where) {
      this.stop("superseded");
    }
    /**
     * §8.1: Retry is offered only where the table offers it, and `RATE_LIMITED`
     * names its own schedule (2 s / 4 s / 8 s). After the schedule is spent the
     * button stops being offered.
     */
    retryHandler(copy) {
      if (!copy.retry) return null;
      return this.connectRetryHandler();
    }
    /**
     * §R2: a live call has nothing for Retry to re-issue — an interrupt is not a
     * retry — so the button is absent while connected and during a connect that
     * is already under way.
     */
    connectRetryHandler() {
      if (this.connected || this.connecting || this.stopped) return null;
      return () => void this.retryLastAction();
    }
    async retryLastAction() {
      if (this.connected || this.connecting || this.stopped) return;
      const delays = this.deps.retryDelaysMs ?? [2e3, 4e3, 8e3];
      if (this.retryAttempt >= delays.length) {
        this.notify("Retry is not available for this failure.", "warn");
        return;
      }
      const delay = delays[Math.min(this.retryAttempt, delays.length - 1)];
      this.retryAttempt += 1;
      this.view.setConnect(`Retrying in ${Math.round(delay / 1e3)}s\u2026`, false, false, false);
      this.retryTimer = setTimeout(() => {
        this.retryTimer = null;
        void this.connect();
      }, delay);
    }
    clearRetry() {
      if (this.retryTimer) {
        clearTimeout(this.retryTimer);
        this.retryTimer = null;
      }
    }
    onFatalAuth(err) {
      this.stop("unauthenticated");
      this.view.setPhase("error", providerErrorCopy("UNAUTHENTICATED", null).headline);
      this.setStatusLine(providerErrorCopy("UNAUTHENTICATED", null).headline);
      this.view.showError(
        { code: "UNAUTHENTICATED", message: apiErrorMessage(err), retryable: false, at: this.now() },
        providerErrorCopy("UNAUTHENTICATED", null).headline,
        null
      );
      this.view.setConnect(PANEL_COPY.call, false, false, false);
    }
    onUplinkFatal(err) {
      if (err instanceof ApiError) {
        this.onFatalAuth(err);
        return;
      }
      this.handleApiError(err, "audio/input");
    }
    onMicrophoneEnded(reason) {
      const copy = micErrorCopy(reason === "revoked" ? "DENIED" : "NOT_FOUND");
      void this.disconnect().finally(() => {
        this.micUnavailable = true;
        this.view.showMicError(
          copy.sentence,
          copy.retry,
          copy.retry ? () => void this.connect() : null
        );
        this.view.setPhase("error", "Microphone unavailable");
        this.setStatusLine(copy.sentence);
      });
    }
    // ---------- call state ----------
    /**
     * `authoritative` is true only for a `call_state` record and a `/status`
     * reply. §13.2 G3: those two may *raise* the panel's generation but never
     * lower it — a stale snapshot arriving after a local barge-in would otherwise
     * leave the player deaf at the service's live number. The one case allowed to
     * lower the floor is a different `callId` (the old number describes a call
     * that no longer exists); truncation keeps `max(panel, service)` too.
     */
    applyCall(call, authoritative) {
      const previous = this.call;
      const previousCallId = previous?.callId ?? null;
      const state = !authoritative && previous !== null ? {
        ...call,
        callId: previous.callId,
        generation: previous.generation,
        startedAt: previous.startedAt
      } : call;
      const replaced = state.callId !== null && state.callId !== previousCallId;
      if (previousCallId !== null && state.callId !== previousCallId) {
        this.retiredCallIds.add(previousCallId);
        if (this.retiredCallIds.size > 64) this.retiredCallIds.clear();
      }
      this.call = state;
      if (replaced) {
        this.player.stopPlayback();
        this.playbackGeneration = state.generation;
        this.player.resetGeneration(this.playbackGeneration);
        this.stoppedTurns.clear();
        this.seenAssistantTurns.clear();
        this.lastStop = null;
      } else if (authoritative && state.generation > this.playbackGeneration) {
        this.playbackGeneration = state.generation;
        this.player.dropBelow(this.playbackGeneration);
      }
      if (state.callId !== null || this.connected || this.connecting) {
        this.view.setMicGate(call.micGate);
        this.mic?.setGate(call.micGate);
      }
      const hadConnectionTrouble = this.connectionTrouble;
      if (authoritative && (call.phase === "closed" || call.phase === "degraded")) {
        this.connectionTrouble = true;
      }
      if (authoritative && call.phase === "degraded" && !hadConnectionTrouble && this.connected) {
        this.notify(PANEL_COPY.degraded, "warn");
      }
      if (!this.connecting && this.connected && !this.micUnavailable) {
        const presentation = phasePresentation(call.phase);
        this.view.setPhase(presentation.tone, presentation.text);
      }
      const recovered = authoritative && call.phase === "ready" && this.connected && !this.micUnavailable && (this.connectionTrouble || previous?.phase === "closed" || previous?.phase === "degraded");
      if (recovered) {
        this.connectionTrouble = false;
        this.view.clearNotice();
        this.view.setActivity(PANEL_COPY.listening);
      }
      if (this.connected && !this.micUnavailable && (call.phase === "idle" || call.phase === "closed")) {
        this.view.setActivity(call.phase === "closed" ? PANEL_COPY.connectionLost : PANEL_COPY.idle);
      }
      this.renderCallSentence();
    }
    /**
     * The one source of the sentence under the orb. Every writer goes through
     * here (phase snapshots, playback start/end, mute and standby replies) so a
     * playback ending or a mute reply can never replace a connection sentence,
     * and so the visible line and the single live region always agree.
     *
     * Teardown, connect and the microphone failure own their own sentences; this
     * function stays silent while they do.
     */
    renderCallSentence() {
      if (this.stopped || this.closing || this.connecting || !this.connected || this.micUnavailable) return;
      const phase = this.call?.phase;
      let text;
      if (phase === "closed") text = PANEL_COPY.connectionLost;
      else if (phase === "degraded") text = PANEL_COPY.degradedStatus;
      else if (phase === "idle") text = PANEL_COPY.idle;
      else if (this.playing) text = PANEL_COPY.speaking;
      else text = gateSentence(this.call?.micGate ?? "open");
      this.setStatusLine(text);
    }
    // ---------- cost ----------
    startStatusTimer() {
      if (this.statusTimer || this.stopped) return;
      this.statusTimer = setInterval(() => {
        if (this.stopped) return;
        void this.refreshStatus();
      }, this.deps.statusIntervalMs ?? STATUS_INTERVAL_MS);
      this.statusTimer?.unref?.();
    }
    /**
     * §9 G5: `usage` has no fixed cadence, so the panel advances the clock itself
     * between events: `durationMs + (now - usageReceivedAt)`.
     */
    startUsageTimer() {
      if (this.usageTimer || this.stopped) return;
      this.usageTimer = setInterval(() => {
        if (this.stopped) return;
        this.renderUsage();
        this.checkSessionWarning();
      }, 1e3);
      this.usageTimer?.unref?.();
    }
    renderUsage() {
      if (!this.usage) {
        this.view.setUsage(null, 0);
        return;
      }
      const elapsed = Math.max(0, this.now() - this.usageAt);
      this.view.setUsage(this.usage, this.usage.durationMs + elapsed);
    }
    /** §3.1: warn at 80 % of the provider's ceiling; never refuse a call over it. */
    checkSessionWarning() {
      const max = this.capabilities?.maxSessionMs;
      if (!max || this.warnedSessionLimit || !this.usage) return;
      const elapsed = this.usage.durationMs + Math.max(0, this.now() - this.usageAt);
      if (elapsed >= max * 0.8) {
        this.warnedSessionLimit = true;
        this.notify("This call is close to the provider session limit.", "warn");
      }
    }
    // ---------- lifecycle ----------
    /** True while a call is open (microphone posting and the service connected). */
    get isConnected() {
      return this.connected;
    }
    /**
     * The service refused this window as out of date, so nothing in this frame
     * can start a call. The page uses it to keep Call's own explanation from
     * claiming the provider is unconfigured.
     */
    get needsReload() {
      return this.updateRequired;
    }
    /**
     * The opposite mismatch: this window is current and the service is too old
     * to enforce a scope. The page uses it to keep Call disabled with the
     * service sentence, rather than the reload or provider-setup explanation.
     */
    get needsServiceUpdate() {
      return this.serviceUnsupported;
    }
    get state() {
      return this.call;
    }
    get currentConfig() {
      return this.config;
    }
    get currentCapabilities() {
      return this.capabilities;
    }
    get currentLimits() {
      return this.limits;
    }
    get generation() {
      return this.playbackGeneration;
    }
    /** True while a host microphone is held, whether or not a call is live. */
    get microphoneOpen() {
      return this.mic !== null;
    }
    /**
     * §R2: the page is going away. Release the device, stop every loop, and let
     * the host close the microphone it opened for this frame. Idempotent: two
     * lifecycle events for one teardown are normal.
     */
    dispose() {
      if (this.disposed) return;
      this.disposed = true;
      this.hangUpOnUnload();
      this.stop("dispose");
      this.deps.onDispose?.();
    }
    /**
     * §R2: the frame is going away, so this window's call must not outlive it by
     * the orphan bound. Best effort and fire-and-forget: nothing can be awaited
     * during unload, and the host may drop the request. The call id is the point
     * — a late delivery can only ever end the call this window is ending, never
     * the one it starts next.
     */
    hangUpOnUnload() {
      const callId = this.call?.callId ?? null;
      if (callId === null || this.closing || this.stopped) return;
      void this.api.control({ v: 2, action: "disconnect", payload: { callId } }).catch(() => void 0);
    }
    /** Stop polling and everything else. `reason` only decides what is rendered. */
    stop(reason) {
      if (this.stopped) return;
      this.stopped = true;
      this.closing = true;
      this.polling = false;
      this.pollGeneration += 1;
      this.connected = false;
      this.connecting = false;
      this.clearRetry();
      this.clearInterruptRetry();
      if (this.statusTimer) clearInterval(this.statusTimer);
      if (this.usageTimer) clearInterval(this.usageTimer);
      this.statusTimer = null;
      this.usageTimer = null;
      void this.releaseMicrophone(false);
      this.player.stopAndDiscard();
      this.stoppedTurns.clear();
      this.seenAssistantTurns.clear();
      this.lastStop = null;
      this.view.clearNotice();
      if (reason === "superseded") {
        this.view.superseded();
        this.view.setPhase("error", "Another ChamberVoice window took over.");
        this.setStatusLine("Another ChamberVoice window took over.");
        this.view.setConnect(PANEL_COPY.call, false, false, false);
      }
    }
  };
  function truncateSay(say) {
    return say.length <= 400 ? say : `${say.slice(0, 397)}...`;
  }
  function folderOf(directory) {
    if (directory === null) return null;
    const parts = directory.split(/[\\/]/).filter((part) => part.length > 0);
    return parts.length > 0 ? parts[parts.length - 1] ?? directory : directory;
  }
  function isStoredConfig(value) {
    if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
    const record = value;
    return typeof record.provider === "string" && typeof record.model === "string" && (record.voice === null || typeof record.voice === "string");
  }
  function readMinutes(args) {
    const raw = args["minutes"];
    if (typeof raw !== "number" || !Number.isFinite(raw)) return void 0;
    const whole = Math.trunc(raw);
    if (whole < 1 || whole > 180) return void 0;
    return whole;
  }
  function defaultCaptureContext() {
    return new AudioContext();
  }

  // panel/main.ts
  var host = connectHost();
  function el2(id) {
    const found = document.getElementById(id);
    if (!found) throw new Error(`panel markup is missing #${id}`);
    return found;
  }
  var elStatusBadge = el2("statusBadge");
  var elStatusText = el2("statusText");
  var elCostBadge = el2("costBadge");
  var elCostBadgeValue = el2("costBadgeValue");
  var elHudCostTotal = el2("hudCostTotal");
  var elHudAudioTokens = el2("hudAudioTokens");
  var elHudTextTokens = el2("hudTextTokens");
  var elHudTotalTokens = el2("hudTotalTokens");
  var elHudDuration = el2("hudDuration");
  var elVoiceStatusText = el2("voiceStatusText");
  var elLiveStatus = el2("liveStatus");
  var elVoiceActivityLabel = el2("voiceActivityLabel");
  var elNoticeLine = el2("noticeLine");
  var elTopbar = el2("pageTopbar");
  var elStage = el2("pageStage");
  var elBtnStopAudio = el2("btnStopAudio");
  var elBtnMute = el2("btnMute");
  var elMuteLabel = el2("muteLabel");
  var elBtnConnect = el2("btnConnect");
  var elConnectLabel = el2("connectLabel");
  var elBtnRetry = el2("btnRetry");
  var elBtnSettings = el2("btnSettings");
  var elBtnTranscript = el2("btnTranscript");
  var elInputCommand = el2("inputCommand");
  var elBtnSendCommand = el2("btnSendCommand");
  var elTranscriptSheet = el2("transcriptSheet");
  var elBtnCloseTranscript = el2("btnCloseTranscript");
  var elSettingsDrawer = el2("settingsDrawer");
  var elBtnCloseSettings = el2("btnCloseSettings");
  var elSettingProvider = el2("settingProvider");
  var elSettingKey = el2("settingKey");
  var elSettingKeyLabel = el2("settingKeyLabel");
  var elSettingModel = el2("settingModel");
  var elSettingModelToggle = el2("settingModelToggle");
  var elSettingVoice = el2("settingVoice");
  var elSettingVoiceToggle = el2("settingVoiceToggle");
  var elSettingsHint = el2("settingsHint");
  var elBtnSaveSettings = el2("btnSaveSettings");
  var elScopeSelect = el2("scopeSelect");
  var elScopeTarget = el2("scopeTarget");
  var elScopeBar = el2("scopeBar");
  var elSessionList = el2("sessionList");
  var elSessionCountBadge = el2("sessionCountBadge");
  var elTranscriptBox = el2("transcriptBox");
  var elBtnCopyTranscript = el2("btnCopyTranscript");
  var elBtnClearTranscript = el2("btnClearTranscript");
  var elUsageStrip = el2("usageStrip");
  var elOrbCanvas = el2("orbCanvas");
  function suggestionOptions(ids, defaultId) {
    return [...ids].sort((a, b) => a === defaultId ? -1 : b === defaultId ? 1 : 0).map((id) => id === defaultId ? { id, label: id, hint: "default" } : { id, label: id });
  }
  var MODEL_OPTIONS = {
    "gemini-live": suggestionOptions(
      MODEL_SUGGESTIONS["gemini-live"],
      modelDisplayName(DEFAULT_GEMINI_MODEL)
    ),
    "openai-realtime": suggestionOptions(MODEL_SUGGESTIONS["openai-realtime"], "gpt-realtime")
  };
  var VOICE_OPTIONS = {
    "gemini-live": suggestionOptions(VOICE_SUGGESTIONS["gemini-live"], "Puck"),
    "openai-realtime": suggestionOptions(VOICE_SUGGESTIONS["openai-realtime"], "marin")
  };
  var SCOPE_LABELS = {
    session: "This session",
    project: "Project",
    workspace: "Workspace"
  };
  function commitScope(mode) {
    if (!SCOPE_MODES.includes(mode)) return;
    void session.setScopeMode(mode);
  }
  function commitProvider(provider) {
    setSettingsProvider(provider);
  }
  mountCombobox({
    control: elScopeSelect,
    kind: "choice",
    labelId: "scopeCaption",
    options: SCOPE_MODES.map((mode) => ({ id: mode, label: SCOPE_LABELS[mode] })),
    value: "session",
    placeholder: "Scope",
    onSelect: commitScope,
    // A letter is a step toward a wider boundary, not the boundary itself: the
    // call may only change on an explicit Enter or press. See `commitScope`.
    typeAhead: "highlight"
  });
  var providerControl = mountCombobox({
    control: elSettingProvider,
    kind: "choice",
    labelId: "settingProviderLabel",
    options: PROVIDER_IDS.map((id) => ({ id, label: `${PROVIDER_LABELS[id]} (${id})` })),
    value: PROVIDER_IDS[0],
    placeholder: "Provider",
    onSelect: commitProvider
  });
  var modelControl = mountCombobox({
    control: elSettingModel,
    kind: "editable",
    labelId: "settingModelLabel",
    options: MODEL_OPTIONS["gemini-live"],
    value: "",
    placeholder: "model id",
    toggle: elSettingModelToggle
  });
  var voiceControl = mountCombobox({
    control: elSettingVoice,
    kind: "editable",
    labelId: "settingVoiceLabel",
    options: VOICE_OPTIONS["gemini-live"],
    value: "",
    placeholder: "voice (optional)",
    toggle: elSettingVoiceToggle
  });
  var orb = null;
  var capabilities = null;
  var config = null;
  var micGate = "open";
  var connected = false;
  var playing = false;
  var currentTone = "idle";
  var inputLevel = 0;
  var playbackLevel = 0;
  var INPUT_ACTIVITY_LEVEL = 0.02;
  var settingsLocked = false;
  var connectEnabled = true;
  var openSheetName = null;
  var sheetReturnFocus = null;
  var openTurnBubbles = /* @__PURE__ */ new Map();
  function pad2(value) {
    return value.toString().padStart(2, "0");
  }
  function clockNow() {
    const now = /* @__PURE__ */ new Date();
    return `${pad2(now.getHours())}:${pad2(now.getMinutes())}`;
  }
  function isNearBottom() {
    return elTranscriptBox.scrollHeight - elTranscriptBox.scrollTop - elTranscriptBox.clientHeight < 100;
  }
  function scrollToBottom() {
    if (isNearBottom()) elTranscriptBox.scrollTop = elTranscriptBox.scrollHeight;
  }
  function formatCompactNumber(num) {
    if (!num || num <= 0 || !Number.isFinite(num)) return "0";
    if (num >= 1e6) return `${(num / 1e6).toFixed(1).replace(/\.0$/, "")}M`;
    if (num >= 1e3) return `${(num / 1e3).toFixed(1).replace(/\.0$/, "")}k`;
    return num.toLocaleString();
  }
  function appendTranscript(role, text, turnId, isFinal = true, dim = false) {
    if (!text && !turnId) return;
    if (turnId) {
      const existing = openTurnBubbles.get(turnId);
      if (existing) {
        if (text) existing.textContent = (existing.textContent || "") + text;
        if (isFinal) {
          existing.classList.remove("streaming");
          openTurnBubbles.delete(turnId);
        }
        scrollToBottom();
        return;
      }
      if (!text) return;
    }
    if (!text) return;
    const emptyState = elTranscriptBox.querySelector(".empty-state");
    if (emptyState) emptyState.remove();
    const row = document.createElement("div");
    row.className = `message-row ${role}`;
    const bubble = document.createElement("div");
    bubble.className = `message-bubble ${role === "tool" ? "log" : role}`;
    if (dim) bubble.classList.add("dim");
    let copyBtn = null;
    if (text.startsWith("[Error]")) {
      bubble.classList.add("error");
      bubble.classList.add("log");
      copyBtn = document.createElement("button");
      copyBtn.className = "error-copy-btn";
      copyBtn.type = "button";
      copyBtn.textContent = "Copy";
      copyBtn.title = "Copy error text to clipboard";
      copyBtn.addEventListener("click", (event) => {
        event.stopPropagation();
        const raw = text.replace(/^\[Error\]\s*/, "");
        const copied = () => {
          if (copyBtn) copyBtn.textContent = "Copied!";
          setTimeout(() => {
            if (copyBtn) copyBtn.textContent = "Copy";
          }, 2e3);
        };
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(raw).then(copied).catch(fallbackCopy);
        } else {
          fallbackCopy();
        }
        function fallbackCopy() {
          try {
            const ta = document.createElement("textarea");
            ta.value = raw;
            ta.setAttribute("readonly", "");
            ta.style.position = "absolute";
            ta.style.left = "-9999px";
            document.body.appendChild(ta);
            ta.select();
            document.execCommand("copy");
            document.body.removeChild(ta);
            copied();
          } catch (err) {
            console.warn("copy fallback failed:", err?.message);
          }
        }
      });
    } else if (text.startsWith("[Notice]") || text.startsWith("[Tool]")) {
      bubble.classList.add("notice");
    } else if (text.startsWith("[Success]")) {
      bubble.classList.add("success");
    }
    bubble.appendChild(document.createTextNode(text));
    if (copyBtn) bubble.appendChild(copyBtn);
    const time = document.createElement("span");
    time.className = "message-time";
    time.textContent = clockNow();
    row.appendChild(bubble);
    row.appendChild(time);
    elTranscriptBox.appendChild(row);
    if (turnId && !isFinal) {
      bubble.classList.add("streaming");
      openTurnBubbles.set(turnId, bubble);
    }
    scrollToBottom();
  }
  function focusableIn(sheet) {
    const selector = 'button:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';
    return Array.from(sheet.querySelectorAll(selector)).filter(
      (element) => !element.hidden
    );
  }
  function applyModalIsolation(open) {
    for (const element of [elTopbar, elStage]) {
      const inert = element;
      if (open) {
        element.setAttribute("inert", "");
        element.setAttribute("aria-hidden", "true");
        inert.inert = true;
      } else {
        element.removeAttribute("inert");
        element.removeAttribute("aria-hidden");
        inert.inert = false;
      }
    }
    for (const sheet of [elTranscriptSheet, elSettingsDrawer]) {
      if (open && sheet === activeSheet()) {
        sheet.removeAttribute("aria-hidden");
      } else if (!open) {
        sheet.removeAttribute("aria-hidden");
      } else {
        sheet.setAttribute("aria-hidden", "true");
      }
    }
  }
  function activeSheet() {
    if (openSheetName === "transcript") return elTranscriptSheet;
    if (openSheetName === "settings") return elSettingsDrawer;
    return null;
  }
  function firstFocusTarget(name) {
    if (name === "transcript") {
      return elInputCommand.disabled ? elBtnCloseTranscript : elInputCommand;
    }
    return settingsLocked ? elBtnCloseSettings : elSettingProvider;
  }
  function setSheet(name) {
    const previous = openSheetName;
    if (name !== null && previous === null) {
      const active2 = document.activeElement;
      sheetReturnFocus = active2 && active2 !== document.body ? active2 : null;
    }
    openSheetName = name;
    if (name !== "settings") {
      providerControl.close();
      modelControl.close();
      voiceControl.close();
    }
    elTranscriptSheet.hidden = name !== "transcript";
    elSettingsDrawer.hidden = name !== "settings";
    elBtnTranscript.setAttribute("aria-expanded", String(name === "transcript"));
    elBtnSettings.setAttribute("aria-expanded", String(name === "settings"));
    applyModalIsolation(name !== null);
    if (name === "settings" && previous !== "settings") syncSettingsForm(config);
    else if (previous === "settings" && name !== "settings") syncSettingsForm(config);
    if (name !== null) {
      const target = firstFocusTarget(name);
      if (typeof target.focus === "function") target.focus();
    } else if (previous !== null) {
      const target = sheetReturnFocus ?? (previous === "transcript" ? elBtnTranscript : elBtnSettings);
      sheetReturnFocus = null;
      if (typeof target.focus === "function") target.focus();
    }
  }
  function toggleSheet(name) {
    setSheet(openSheetName === name ? null : name);
  }
  function syncOrb() {
    if (!orb) return;
    const status = currentTone === "connecting" ? "connecting" : currentTone === "error" || connected && micGate !== "open" ? "paused" : "idle";
    orb.setStatus(status);
    const clientSpeaking = connected && !playing && micGate === "open" && inputLevel > INPUT_ACTIVITY_LEVEL;
    orb.setSpeaker(!connected ? "none" : playing ? "model" : clientSpeaking ? "client" : "none");
    orb.setVolume(playing ? playbackLevel : connected ? inputLevel : 0);
  }
  function hideNoticeLine() {
    elNoticeLine.hidden = true;
    elNoticeLine.textContent = "";
    elNoticeLine.classList.remove("warn");
  }
  var view = {
    setPhase(tone2, text) {
      currentTone = tone2;
      elStatusBadge.className = "status-badge";
      if (tone2 === "live") elStatusBadge.classList.add("live");
      else if (tone2 === "speaking") elStatusBadge.classList.add("speaking");
      else if (tone2 === "error") elStatusBadge.classList.add("error");
      elStatusText.textContent = text;
      syncOrb();
    },
    setActivity(text) {
      elVoiceActivityLabel.textContent = text;
    },
    setStatusLine(text) {
      elVoiceStatusText.textContent = text;
      if (elLiveStatus.textContent !== text) elLiveStatus.textContent = text;
    },
    transcript(entry) {
      appendTranscript(entry.role, entry.text, entry.turnId, entry.final, entry.dim === true);
    },
    closeTurn(turnId) {
      const bubble = openTurnBubbles.get(turnId);
      if (!bubble) return;
      bubble.classList.remove("streaming");
      openTurnBubbles.delete(turnId);
    },
    setMicGate(gate) {
      micGate = gate;
      const muted2 = gate !== "open";
      elMuteLabel.textContent = muted2 ? "Unmute" : "Mute";
      elBtnMute.setAttribute("aria-label", muted2 ? "Unmute microphone" : "Mute microphone");
      elBtnMute.title = muted2 ? "Unmute microphone" : "Mute microphone";
      elBtnMute.classList.toggle("is-muted", muted2);
      elBtnMute.disabled = !connected;
      syncOrb();
    },
    setUsage(usage, displayedDurationMs) {
      const cost = formatUsageCost(usage);
      elHudCostTotal.textContent = cost;
      elCostBadgeValue.textContent = cost.replace(/^\$/, "");
      elCostBadge.title = "";
      if (!usage) {
        elHudAudioTokens.textContent = "0 / 0";
        elHudTextTokens.textContent = "0";
        elHudTotalTokens.textContent = "0";
        elHudDuration.textContent = "0:00";
        elUsageStrip.hidden = true;
        elCostBadge.hidden = true;
        return;
      }
      elUsageStrip.hidden = !connected;
      elCostBadge.hidden = !connected;
      elHudAudioTokens.textContent = `${formatCompactNumber(usage.inputAudioTokens)} / ${formatCompactNumber(usage.outputAudioTokens)}`;
      elHudTextTokens.textContent = `${formatCompactNumber(usage.inputTextTokens + usage.outputTextTokens)}`;
      elHudTotalTokens.textContent = formatCompactNumber(usage.totalTokens);
      elHudDuration.textContent = formatDurationHuman(displayedDurationMs);
    },
    setConfig(next) {
      config = next;
      if (openSheetName !== "settings") syncSettingsForm(next);
      refreshConnectAvailability();
    },
    setCapabilities(next) {
      capabilities = next;
      const canType = next ? next.proactivePrompt : false;
      elInputCommand.disabled = !canType;
      elBtnSendCommand.disabled = !canType;
      elInputCommand.placeholder = canType ? "Type a line for the model\u2026" : "This provider takes no typed lines.";
      refreshConnectAvailability();
    },
    setConnect(label, enabled, danger, connectedNow) {
      elConnectLabel.textContent = label;
      elBtnConnect.className = danger ? "pill-btn danger" : "pill-btn primary";
      connectEnabled = enabled;
      elBtnConnect.disabled = !enabled;
      elBtnConnect.setAttribute(
        "aria-label",
        connectedNow ? "Hang up" : "Start a voice call"
      );
      elBtnConnect.title = connectedNow ? "End the call" : "Start a spoken conversation";
      connected = connectedNow;
      elBtnMute.hidden = !connectedNow;
      elBtnMute.disabled = !connectedNow;
      if (!connectedNow) {
        playing = false;
        elBtnStopAudio.hidden = true;
      }
      document.body.classList.toggle("in-call", connectedNow);
      syncOrb();
    },
    setSettingsLocked(locked) {
      settingsLocked = locked;
      elSettingProvider.disabled = locked;
      elSettingKey.disabled = locked;
      modelControl.setDisabled(locked);
      voiceControl.setDisabled(locked);
      elBtnSaveSettings.disabled = locked;
      elSettingsHint.textContent = locked ? "Provider, key, model and voice cannot change during a call." : "The key is stored for this OpenChamber instance and sent only to ChamberVoice's local service, which the host proxies.";
      if (locked && openSheetName === "settings" && !focusableIn(elSettingsDrawer).includes(document.activeElement)) {
        elBtnCloseSettings.focus();
      }
    },
    showError(error, headline, retry) {
      appendTranscript("tool", `[Error] ${headline}`);
      if (retry) {
        elBtnRetry.hidden = false;
        elBtnRetry.onclick = () => {
          elBtnRetry.hidden = true;
          elBtnRetry.onclick = null;
          retry();
        };
      } else {
        elBtnRetry.hidden = true;
        elBtnRetry.onclick = null;
      }
      elStatusBadge.classList.add("error");
      elStatusText.textContent = headline;
      if (error.message && error.message !== headline) {
        console.debug(`[panel] ${error.code}: ${error.message}`);
      }
    },
    showMicError(sentence, retry, onRetry) {
      appendTranscript("tool", `[Error] ${sentence}`);
      elBtnRetry.hidden = !retry;
      elBtnRetry.onclick = retry && onRetry ? () => onRetry() : null;
      elStatusBadge.className = "status-badge error";
      elStatusText.textContent = "Microphone unavailable";
    },
    notice(text, level) {
      appendTranscript("tool", `[Notice] ${text}`);
      elNoticeLine.textContent = text;
      elNoticeLine.classList.toggle("warn", level === "warn");
      elNoticeLine.hidden = false;
    },
    clearNotice() {
      hideNoticeLine();
    },
    superseded() {
      connectEnabled = false;
      elBtnConnect.disabled = true;
      elBtnMute.disabled = true;
      elInputCommand.disabled = true;
      elBtnSendCommand.disabled = true;
      elBtnConnect.title = "Another ChamberVoice window took over.";
      appendTranscript("tool", "[Notice] Another ChamberVoice window took over.");
    },
    showProviderPicker() {
      setSheet("settings");
    },
    setLevel(level) {
      inputLevel = level;
      syncOrb();
    },
    setPlaybackLevel(level) {
      playbackLevel = level;
      syncOrb();
    },
    setPlayback(playingNow) {
      playing = playingNow;
      elBtnStopAudio.hidden = !(connected && playingNow);
      syncOrb();
    },
    /**
     * The per-call boundary. The select is the person's control; the target is
     * the name under it, because "session" alone does not say which session.
     */
    setScope(scope, target, pendingMode, unconfirmed) {
      const unknown = unconfirmed === true;
      const shown = pendingMode !== void 0 && !unknown ? pendingMode : scope.mode;
      if (elScopeSelect.value !== shown) elScopeSelect.value = shown;
      if (!elScopeBar.classList.contains("wide") && scope.mode === "workspace") {
        elScopeBar.classList.add("wide");
      } else if (scope.mode !== "workspace") {
        elScopeBar.classList.remove("wide");
      }
      elScopeTarget.textContent = unknown ? `${target} \xB7 ${PANEL_COPY.scopeUnconfirmedTag}` : target;
      elScopeBar.classList.toggle("pending", pendingMode !== void 0 && !unknown);
      elScopeBar.classList.toggle("unconfirmed", unknown);
      elScopeBar.title = unknown ? PANEL_COPY.scopeUnconfirmedHint : pendingMode === void 0 ? PANEL_COPY.scopeHint : pendingMode === scope.mode ? PANEL_COPY.scopeHolding : PANEL_COPY.scopePending;
    },
    /**
     * No confirmed boundary exists: the service cannot enforce one. The target
     * says so instead of naming a scope, the select cannot offer one, and the
     * bar's own tooltip is the sentence Call carries.
     */
    setScopeUnenforceable(reason) {
      elScopeSelect.disabled = true;
      elScopeTarget.textContent = PANEL_COPY.scopeUnavailable;
      elScopeBar.classList.remove("pending");
      elScopeBar.classList.add("unconfirmed");
      elScopeBar.title = reason;
    }
  };
  var api = new PanelApi((call) => host.serviceRequest(call));
  var session = new CallSession({
    api,
    openMicrophone: () => host.openMicrophone(),
    storage: {
      get: (key) => host.storage.get(key, { scope: "instance" }),
      set: (key, value) => host.storage.set(key, value, { scope: "instance" })
    },
    openSession: (sessionId) => host.openSession(sessionId),
    view,
    // §R2: when the controller releases the frame, the host must stop capturing.
    onDispose: () => host.dispose()
  });
  function syncKeyFieldLabel(provider) {
    const label = `${PROVIDER_LABELS[provider]} API key`;
    elSettingKeyLabel.textContent = label;
    elSettingKey.placeholder = `Paste the ${PROVIDER_LABELS[provider]} key`;
  }
  function setSettingsProvider(provider) {
    const listed = PROVIDER_IDS.includes(provider) ? provider : PROVIDER_IDS[0];
    elSettingProvider.value = listed;
    modelControl.setOptions(MODEL_OPTIONS[listed]);
    voiceControl.setOptions(VOICE_OPTIONS[listed]);
    elSettingKey.value = "";
    syncKeyFieldLabel(listed);
  }
  function syncSettingsForm(next) {
    const provider = next && PROVIDER_IDS.includes(next.provider) ? next.provider : PROVIDER_IDS[0];
    setSettingsProvider(provider);
    modelControl.setValue(next?.model ?? "");
    voiceControl.setValue(next?.voice ?? "");
  }
  function refreshConnectAvailability() {
    if (settingsLocked) return;
    if (session.needsServiceUpdate) {
      elBtnConnect.disabled = true;
      elConnectLabel.textContent = PANEL_COPY.call;
      elBtnConnect.setAttribute(
        "aria-label",
        `${PANEL_COPY.call}. ${SERVICE_UPDATE_REQUIRED_SENTENCE}`
      );
      elBtnConnect.title = SERVICE_UPDATE_REQUIRED_SENTENCE;
      return;
    }
    if (session.needsReload) {
      elBtnConnect.disabled = true;
      elConnectLabel.textContent = PANEL_COPY.call;
      elBtnConnect.setAttribute(
        "aria-label",
        `${PANEL_COPY.call}. ${PANEL_UPDATE_REQUIRED_SENTENCE}`
      );
      elBtnConnect.title = PANEL_UPDATE_REQUIRED_SENTENCE;
      return;
    }
    if (!capabilities) {
      elBtnConnect.disabled = true;
      elConnectLabel.textContent = PANEL_COPY.call;
      elBtnConnect.title = PANEL_COPY.chooseProvider;
      return;
    }
    if (!config || config.model.trim() === "") {
      elBtnConnect.disabled = true;
      elConnectLabel.textContent = PANEL_COPY.call;
      elBtnConnect.title = PANEL_COPY.chooseModel;
      return;
    }
    elBtnConnect.title = "Start a spoken conversation";
    if (connectEnabled) elBtnConnect.disabled = false;
  }
  elBtnConnect.onclick = () => {
    if (connected) {
      connected = false;
      void session.disconnect();
      return;
    }
    elBtnConnect.disabled = true;
    void session.connect().then(() => {
      connected = session.isConnected;
      refreshConnectAvailability();
    });
  };
  elBtnMute.onclick = () => {
    if (!connected) return;
    const next = micGate === "open";
    void session.setMuted(next);
  };
  elBtnStopAudio.onclick = () => {
    session.bargeIn("operator");
  };
  elSettingProvider.addEventListener("change", () => {
    commitProvider(elSettingProvider.value);
  });
  elBtnSettings.onclick = () => {
    toggleSheet("settings");
  };
  elBtnCloseSettings.onclick = () => {
    setSheet(null);
  };
  elBtnTranscript.onclick = () => {
    toggleSheet("transcript");
  };
  elBtnCloseTranscript.onclick = () => {
    setSheet(null);
  };
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && openSheetName) {
      event.preventDefault();
      setSheet(null);
      return;
    }
    if (event.key !== "Tab" || !openSheetName) return;
    const sheet = activeSheet();
    if (!sheet) return;
    const focusable = focusableIn(sheet);
    if (focusable.length === 0) return;
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    const active2 = document.activeElement;
    if (!active2 || typeof sheet.contains !== "function" || !sheet.contains(active2)) {
      event.preventDefault();
      first.focus();
      return;
    }
    if (event.shiftKey && active2 === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && active2 === last) {
      event.preventDefault();
      first.focus();
    }
  });
  elBtnSaveSettings.onclick = () => {
    const provider = elSettingProvider.value;
    if (!PROVIDER_IDS.includes(provider)) {
      view.notice("Choose one of the listed providers.", "warn");
      return;
    }
    const model = elSettingModel.value.trim();
    const voice = elSettingVoice.value.trim();
    const apiKey = elSettingKey.value.trim();
    const next = { provider, model, voice: voice === "" ? null : voice };
    void session.saveConfig(next, apiKey === "" ? void 0 : apiKey).then((saved) => {
      if (saved) elSettingKey.value = "";
    });
  };
  elBtnClearTranscript.onclick = () => {
    openTurnBubbles.clear();
    elTranscriptBox.innerHTML = '<div class="empty-state">Transcript cleared. Voice and tool lines will appear here\u2026</div>';
  };
  elBtnCopyTranscript.onclick = async () => {
    const rows = elTranscriptBox.querySelectorAll(".message-row");
    const messages = [];
    rows.forEach((row) => {
      const bubble = row.querySelector(".message-bubble");
      if (!bubble) return;
      const text = bubble.textContent?.trim() || "";
      if (!text) return;
      const time = row.querySelector(".message-time")?.textContent?.trim();
      const role = row.classList.contains("user") ? "user" : row.classList.contains("assistant") ? "model" : "tool";
      messages.push({ time, role, text });
    });
    const fullText = formatTranscriptForClipboard(messages);
    if (!fullText) return;
    let copied = false;
    try {
      await host.writeClipboard(fullText);
      copied = true;
    } catch {
      try {
        if (navigator.clipboard && navigator.clipboard.writeText) {
          await navigator.clipboard.writeText(fullText);
          copied = true;
        }
      } catch (err) {
        console.debug("clipboard write failed:", err?.message);
      }
    }
    if (copied) {
      elBtnCopyTranscript.textContent = "Copied!";
      setTimeout(() => {
        elBtnCopyTranscript.textContent = "Copy";
      }, 2e3);
      void host.toast({ kind: "success", message: "Transcript copied to clipboard." });
    }
  };
  async function sendTyped(text) {
    const line = text.trim();
    if (!line) return;
    appendTranscript("user", line);
    await session.sendText(line);
  }
  elBtnSendCommand.onclick = () => {
    const value = elInputCommand.value;
    elInputCommand.value = "";
    void sendTyped(value);
  };
  elInputCommand.onkeydown = (event) => {
    if (event.key !== "Enter") return;
    const value = elInputCommand.value;
    elInputCommand.value = "";
    void sendTyped(value);
  };
  elBtnRetry.hidden = true;
  elBtnRetry.onclick = null;
  document.querySelectorAll(".quick-btn").forEach((button2) => {
    const el3 = button2;
    el3.onclick = () => {
      const prompt = el3.getAttribute("data-prompt");
      if (prompt) void sendTyped(prompt);
    };
  });
  try {
    host.onResolve?.(({ command, args }) => {
      if (command === "voice" && args) void sendTyped(args);
      return Promise.resolve(null);
    });
  } catch (err) {
    console.error("resolve hook failed:", err?.message);
  }
  function renderSessions(sessions) {
    elSessionCountBadge.textContent = `${sessions.length} active`;
    if (sessions.length === 0) {
      elSessionList.innerHTML = '<div class="empty-state">No active sessions running</div>';
      return;
    }
    elSessionList.innerHTML = "";
    for (const item of sessions) {
      const row = document.createElement("div");
      row.className = "session-item";
      if (item.activity === "waiting-permission") row.classList.add("alert-permission");
      else if (item.activity === "waiting-question") row.classList.add("alert-question");
      const meta = document.createElement("div");
      meta.className = "session-meta";
      const title = document.createElement("span");
      title.className = "session-title-text";
      title.textContent = item.title || item.id;
      const worktree = document.createElement("span");
      worktree.className = "session-worktree-text";
      worktree.textContent = item.worktree ? `worktree: ${item.worktree}` : item.directory || "root";
      meta.appendChild(title);
      meta.appendChild(worktree);
      const actions = document.createElement("div");
      actions.className = "session-actions";
      const pill = document.createElement("span");
      pill.className = `activity-pill ${item.activity || "idle"}`;
      pill.textContent = item.activity || "idle";
      actions.appendChild(pill);
      const jump = document.createElement("button");
      jump.className = "jump-btn";
      jump.type = "button";
      jump.textContent = "Jump";
      jump.onclick = () => {
        void host.openSession(item.id);
      };
      actions.appendChild(jump);
      row.appendChild(meta);
      row.appendChild(actions);
      elSessionList.appendChild(row);
    }
  }
  var stopSessionRoster = null;
  var rosterDirectory;
  function renderNoSessions() {
    elSessionCountBadge.textContent = "0 active";
    elSessionList.innerHTML = '<div class="empty-state">No active sessions running</div>';
  }
  async function trackSessions(directory) {
    if (rosterDirectory === directory) return;
    rosterDirectory = directory;
    stopSessionRoster?.();
    stopSessionRoster = null;
    if (directory === null) {
      renderNoSessions();
      return;
    }
    try {
      const projects = await host.listProjects();
      const project = projects.projects.find((candidate) => candidate.directory === directory);
      if (!project) {
        renderNoSessions();
        return;
      }
      const stop = await host.onSessions(project.id, (snapshot) => {
        const sessions = (snapshot.sessions ?? []).map((entry) => ({
          id: entry.id,
          title: entry.title || entry.id,
          activity: entry.activity || "unknown",
          worktree: entry.worktree?.name ?? null,
          directory: entry.directory ?? null
        }));
        renderSessions(sessions);
      });
      if (rosterDirectory !== directory) {
        stop();
        return;
      }
      stopSessionRoster = stop;
    } catch (err) {
      console.warn("[ChamberVoice] session roster unavailable:", err);
    }
  }
  setSheet(null);
  elUsageStrip.hidden = true;
  elCostBadge.hidden = true;
  elBtnMute.hidden = true;
  elBtnStopAudio.hidden = true;
  elBtnRetry.hidden = true;
  setSettingsProvider(PROVIDER_IDS[0]);
  elSettingModel.placeholder = "model id";
  elSettingVoice.placeholder = "voice (optional)";
  view.setPhase("idle", "Disconnected");
  view.setStatusLine(PANEL_COPY.idle);
  view.setActivity(PANEL_COPY.idle);
  view.setSettingsLocked(false);
  view.setMicGate("open");
  refreshConnectAvailability();
  var bootstrapped = false;
  var hostContext = { directory: null, sessionId: null, sessionTitle: null };
  function readHostContext(ctx) {
    const id = ctx.session?.id;
    return {
      directory: typeof ctx.directory === "string" ? ctx.directory : null,
      sessionId: typeof id === "string" && id.length > 0 ? id : null,
      sessionTitle: typeof ctx.session?.title === "string" ? ctx.session.title : null
    };
  }
  function followHostContext(next) {
    hostContext = next;
    if (!bootstrapped) return;
    void session.applyHostContext(next);
  }
  elScopeSelect.onchange = () => {
    commitScope(elScopeSelect.value);
  };
  host.onReady((ctx) => {
    applyHostReady(ctx, document.documentElement);
    if (!orb) {
      orb = createOrb(elOrbCanvas);
      syncOrb();
    }
    orb.setAccent(hostAccent());
    hostContext = readHostContext(ctx);
    if (bootstrapped) {
      void session.applyHostContext(hostContext);
      void trackSessions(hostContext.directory);
      return;
    }
    bootstrapped = true;
    void session.start(hostContext).then(() => {
      connected = session.isConnected;
      refreshConnectAvailability();
    });
    void trackSessions(hostContext.directory);
  });
  try {
    host.onSession((snapshot) => {
      const id = snapshot?.id;
      followHostContext({
        ...hostContext,
        sessionId: typeof id === "string" && id.length > 0 ? id : null,
        sessionTitle: typeof snapshot?.title === "string" ? snapshot.title : null
      });
    });
    host.onDirectory((directory) => {
      const next = typeof directory === "string" ? directory : null;
      followHostContext({ ...hostContext, directory: next });
      if (bootstrapped) void trackSessions(next);
    });
  } catch (err) {
    console.warn("[ChamberVoice] session navigation unavailable:", err);
  }
  var disposed = false;
  function disposePanel() {
    if (disposed) return;
    disposed = true;
    stopSessionRoster?.();
    stopSessionRoster = null;
    session.dispose();
    host.dispose();
    elBtnConnect.disabled = true;
    elBtnMute.disabled = true;
    elInputCommand.disabled = true;
    elBtnSendCommand.disabled = true;
    elBtnRetry.hidden = true;
    elBtnRetry.onclick = null;
    orb?.stop();
  }
  window.addEventListener("pagehide", () => {
    disposePanel();
  });
  setInterval(() => {
    if (disposed) return;
    const current = session.state;
    if (current?.model && current.phase === "ready") {
      elVoiceActivityLabel.textContent = `${modelDisplayName(current.model)} | ${micGate === "open" ? "listening" : micGate}`;
    }
  }, 5e3);
})();
