"use strict";
(() => {
  // node_modules/@openchamber/sdk/dist/api-version.js
  var OPENCHAMBER_SDK_CHANNEL = "openchamber.sdk";
  var OPENCHAMBER_SDK_API_VERSION = 1;

  // node_modules/@openchamber/sdk/dist/scrollbar-style.js
  var GUEST_SCROLLBAR_CSS = `
:root {
  --oc-scrollbar-thumb: color-mix(in srgb, var(--oc-muted, currentColor) 40%, transparent);
  --oc-scrollbar-thumb-hover: color-mix(in srgb, var(--oc-muted, currentColor) 65%, transparent);
  scrollbar-gutter: stable;
}
* {
  scrollbar-width: thin;
  scrollbar-color: var(--oc-scrollbar-thumb) transparent;
}
/* Chromium's standard scrollbar properties otherwise override its pseudo-elements. */
@supports selector(::-webkit-scrollbar) {
  * { scrollbar-width: auto; scrollbar-color: auto; }
  ::-webkit-scrollbar { width: 6px; height: 6px; background: transparent; }
  :root::-webkit-scrollbar, body::-webkit-scrollbar { background: var(--oc-bg, inherit); }
  ::-webkit-scrollbar-track { background: transparent; }
  ::-webkit-scrollbar-thumb {
    background: var(--oc-scrollbar-thumb);
    border-radius: 999px;
    min-width: 24px;
    min-height: 24px;
  }
  ::-webkit-scrollbar-thumb:hover { background: var(--oc-scrollbar-thumb-hover); }
  ::-webkit-scrollbar-corner { background: transparent; }
  ::-webkit-scrollbar-button { display: none; width: 0; height: 0; }
}
@media (forced-colors: active) {
  * { scrollbar-color: auto; }
  ::-webkit-scrollbar-thumb, ::-webkit-scrollbar-thumb:hover { background: CanvasText; }
}
`;

  // node_modules/@openchamber/sdk/dist/workspace.js
  var GUEST_STORAGE_KEY_MAX = 128;
  var GUEST_STORAGE_VALUE_BYTES = 65536;

  // node_modules/@openchamber/sdk/dist/contract.js
  var GUEST_FILE_STAT_KINDS = ["file", "directory", "other", "missing"];
  var isStartSessionResult = (value) => Boolean(value && "sessionId" in value);
  var isPromptResult = (value) => Boolean(value && "sent" in value && !("sessionId" in value));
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
  var GUEST_GENERATE_TIMEOUT_MS = 9e4;
  var GUEST_BADGE_MAX = 999;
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
    "NO_SESSION",
    "SESSION_BUSY",
    "NOT_GRANTED",
    "NO_DIRECTORY",
    "NOT_FOUND",
    "FILE_TOO_LARGE",
    "DENIED",
    "NO_MODEL",
    "MODEL_FAILED"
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
    "ready",
    "directory",
    "session",
    "connection",
    "settings",
    "session-lifecycle",
    "item",
    "resolve",
    "action"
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
    let resolveHandler = null;
    let actionHandler = null;
    const pending = /* @__PURE__ */ new Map();
    const workspaceListeners = /* @__PURE__ */ new Map();
    let disposed = false;
    const ids = { value: 0 };
    let lastReady = null;
    let lastLifecycle = null;
    const lifecycleFromSession = (session) => {
      if (!session)
        return null;
      return {
        sessionId: session.id,
        phase: session.busy ? "started" : "completed"
      };
    };
    const post = (message) => {
      target.parent.postMessage(message, "*");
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
      if (message.type === "action") {
        const answer = (payload) => {
          if (!disposed)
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
      if (disposed || target.parent === target) {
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
        if (!disposed)
          post({ ...envelope, type: "workspace-unsubscribe", id: nextId(ids), payload: { subscriptionId } });
        throw error;
      }
      return () => {
        if (!workspaceListeners.delete(subscriptionId) || disposed)
          return;
        post({ ...envelope, type: "workspace-unsubscribe", id: nextId(ids), payload: { subscriptionId } });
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
      const result = await send({ ...envelope, type: "storage", id: nextId(ids), payload });
      if (!result || !("storage" in result) || result.op !== payload.op)
        throw new HostRequestError("HOST_REJECTED", "Host did not return storage data.");
      return result;
    };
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
      openSession: async (sessionId) => {
        requireIdentity(sessionId);
        await request({ ...envelope, type: "open-session", id: nextId(ids), payload: { sessionId } });
      },
      storage: {
        get: async (key) => {
          const result = await storage({ op: "get", key });
          return result.op === "get" && result.found ? result.value : void 0;
        },
        set: async (key, value) => {
          await storage({ op: "set", key, value });
        },
        delete: async (key) => {
          await storage({ op: "delete", key });
        },
        keys: async () => {
          const result = await storage({ op: "keys" });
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
      setBadge: (count) => request({
        channel: OPENCHAMBER_SDK_CHANNEL,
        v: OPENCHAMBER_SDK_API_VERSION,
        type: "badge",
        id: nextId(ids),
        payload: { count: clampBadgeCount(count) }
      }),
      dispose: () => {
        for (const subscriptionId of workspaceListeners.keys()) {
          post({ ...envelope, type: "workspace-unsubscribe", id: nextId(ids), payload: { subscriptionId } });
        }
        workspaceListeners.clear();
        disposed = true;
        resolveHandler = null;
        actionHandler = null;
        target.removeEventListener("message", onMessage);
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
      }
    };
  };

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
  var applyHostTheme = (theme, root) => {
    root.style.colorScheme = theme.mode;
    for (const [name, key] of TOKEN_VARS) {
      root.style.setProperty(name, theme.tokens[key]);
    }
    root.style.setProperty("font-family", theme.tokens.font);
    root.style.setProperty("font-size", "0.875rem");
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
  var focus = v("interactive-focus-ring", "currentColor");
  var primary = v("primary", "currentColor");
  var primaryText = v("primary-text", "inherit");
  var errorText = v("error-text", "inherit");
  var font = v("font-sans", "inherit");
  var mono = v("font-mono", "monospace");
  var radius = v("radius", "9px");
  var mix = (color, pct, base = "transparent") => `color-mix(in srgb, ${color} ${pct}%, ${base})`;
  var focusRing = `box-shadow: 0 0 0 2px ${focus};`;
  var tone = (name) => {
    const color = v(`status-${name}`, "currentColor");
    return `
.oc-sdk[data-tone="${name}"], .oc-sdk [data-tone="${name}"] { --oc-sdk-tone: ${color}; --oc-sdk-tone-text: ${v(`${name}-text`, "inherit")}; }`;
  };
  var UI_CSS = `
${GUEST_SCROLLBAR_CSS}
.oc-sdk { box-sizing: border-box; color: ${fg}; font-family: ${font}; font-size: 0.875rem; line-height: 1.45; }
.oc-sdk *, .oc-sdk *::before, .oc-sdk *::after { box-sizing: border-box; }
/* :where() keeps the reset at zero specificity so every primitive class below overrides it. */
:where(.oc-sdk) :where(button, input, textarea), :where(button.oc-sdk, input.oc-sdk, textarea.oc-sdk) { font: inherit; color: inherit; margin: 0; }
:where(.oc-sdk) :where(button), :where(button.oc-sdk) { cursor: pointer; background: none; border: 0; padding: 0; }
.oc-sdk button:disabled, button.oc-sdk:disabled, .oc-sdk[aria-disabled="true"], .oc-sdk [aria-disabled="true"] { opacity: .5; pointer-events: none; }
.oc-sdk :focus-visible { outline: none; ${focusRing} }
.oc-sdk-mono { font-family: ${mono}; }
.oc-sdk-muted { color: ${muted}; }
${tone("success")}${tone("warning")}${tone("error")}${tone("info")}
.oc-sdk[data-tone="primary"], .oc-sdk [data-tone="primary"] { --oc-sdk-tone: ${primary}; --oc-sdk-tone-text: ${primaryText}; }

.oc-sdk-btn { display: inline-flex; align-items: center; justify-content: center; gap: 6px; height: 36px; padding: 0 14px; border: 1px solid transparent; border-radius: ${radius}; font-size: 0.875rem; font-weight: 500; line-height: 1; white-space: nowrap; transition: background 150ms ease-out, color 150ms ease-out; }
.oc-sdk-btn[data-size="sm"] { height: 32px; padding: 0 10px; font-size: 0.8125rem; }
.oc-sdk-btn[data-size="xs"] { height: 24px; padding: 0 8px; font-size: 0.75rem; border-radius: 6px; }
.oc-sdk-btn[data-variant="default"] { color: ${primaryText}; background: ${mix(primary, 10, bg)}; border-color: ${mix(primary, 12)}; }
.oc-sdk-btn[data-variant="default"]:hover { background: ${mix(primary, 16, bg)}; }
.oc-sdk-btn[data-variant="default"]:active { background: ${mix(primary, 22, bg)}; }
.oc-sdk-btn[data-variant="secondary"] { background: ${secondary}; color: var(--oc-fg); }
.oc-sdk-btn[data-variant="secondary"]:hover { background-image: linear-gradient(${hover}, ${hover}); }
.oc-sdk-btn[data-variant="secondary"]:active { background-image: linear-gradient(${active}, ${active}); }
.oc-sdk-btn[data-variant="outline"] { background: ${elevated}; color: ${elevatedFg}; border-color: ${border}; }
.oc-sdk-btn[data-variant="outline"]:hover { background-image: linear-gradient(${hover}, ${hover}); }
.oc-sdk-btn[data-variant="outline"]:active { background-image: linear-gradient(${active}, ${active}); }
.oc-sdk-btn[data-variant="ghost"] { background: transparent; }
.oc-sdk-btn[data-variant="ghost"]:hover { background: ${hover}; }
.oc-sdk-btn[data-variant="ghost"]:active { background: ${active}; }
.oc-sdk-btn[data-variant="destructive"] { --oc-sdk-tone: ${v("status-error", "red")}; color: ${errorText}; background: ${mix("var(--oc-sdk-tone)", 7, bg)}; border-color: ${mix("var(--oc-sdk-tone)", 12)}; }
.oc-sdk-btn[data-variant="destructive"]:hover { background: ${mix("var(--oc-sdk-tone)", 9, bg)}; }
.oc-sdk-btn[data-variant="destructive"]:active { background: ${mix("var(--oc-sdk-tone)", 11, bg)}; }
.oc-sdk-btn[data-loading="true"] { opacity: .5; pointer-events: none; }
.oc-sdk-btn > .oc-sdk-spinner-ring { width: 14px; height: 14px; }

.oc-sdk-field { display: flex; flex-direction: column; gap: 4px; min-width: 0; }
.oc-sdk-field-label { font-size: 0.8125rem; font-weight: 500; }
.oc-sdk-field-note { font-size: 0.75rem; color: ${muted}; }
.oc-sdk-field[data-invalid="true"] .oc-sdk-field-note { color: ${errorText}; }
.oc-sdk-input { display: block; width: 100%; min-width: 0; height: 36px; padding: 0 12px; border: 0; border-radius: ${radius}; background: ${elevated}; color: ${elevatedFg}; font-size: 0.875rem; line-height: 1.45; appearance: none; box-shadow: inset 0 0 0 1px ${mix(border, 60)}; transition: background 150ms ease-out, box-shadow 150ms ease-out; }
textarea.oc-sdk-input { height: auto; padding: 8px 12px; resize: vertical; }
.oc-sdk-input::placeholder { color: ${muted}; }
.oc-sdk-input:hover:not(:focus) { background-image: linear-gradient(${hover}, ${hover}); }
.oc-sdk-input:focus, .oc-sdk-input:focus-visible { box-shadow: inset 0 0 0 2px ${focus}; }
.oc-sdk-field[data-invalid="true"] .oc-sdk-input { box-shadow: inset 0 0 0 1px ${v("status-error", "red")}; }
.oc-sdk-field[data-invalid="true"] .oc-sdk-input:focus { box-shadow: inset 0 0 0 2px ${v("status-error", "red")}; }
.oc-sdk-input[data-mono="true"] { font-family: ${mono}; }

.oc-sdk-search { position: relative; min-width: 0; }
.oc-sdk-search .oc-sdk-input { padding-left: 34px; padding-right: 34px; }
.oc-sdk-search-icon { position: absolute; left: 11px; top: 50%; transform: translateY(-50%); color: ${muted}; pointer-events: none; }
.oc-sdk-search[data-active="true"] .oc-sdk-search-icon { color: ${primary}; }
.oc-sdk-search-clear { position: absolute; right: 6px; top: 50%; transform: translateY(-50%); display: none; align-items: center; justify-content: center; width: 24px; height: 24px; border-radius: 6px; color: ${muted}; }
.oc-sdk-search[data-active="true"] .oc-sdk-search-clear { display: inline-flex; }
.oc-sdk-search-clear:hover { background: ${hover}; color: ${fg}; }

.oc-sdk-select { position: relative; display: flex; flex-direction: column; gap: 4px; min-width: 0; }
.oc-sdk-trigger { display: inline-flex; align-items: center; gap: 6px; width: 100%; min-width: 0; height: 32px; padding: 0 8px 0 10px; border: 1px solid ${border}; border-radius: 6px; background: ${elevated}; color: ${elevatedFg}; font-size: 0.8125rem; text-align: left; transition: background 150ms ease-out; }
.oc-sdk-trigger:hover { background-image: linear-gradient(${hover}, ${hover}); }
.oc-sdk-trigger[aria-expanded="true"] { background-image: linear-gradient(${active}, ${active}); }
.oc-sdk-trigger-value { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.oc-sdk-trigger-value[data-empty="true"] { color: ${muted}; }
.oc-sdk-trigger-chevron { flex: 0 0 auto; color: ${muted}; }
.oc-sdk-popup { --surface-foreground: ${elevatedFg}; position: fixed; z-index: 50; display: flex; flex-direction: column; gap: 2px; min-width: 160px; max-width: calc(100vw - 16px); max-height: min(320px, calc(100vh - 16px)); overflow: auto; padding: 4px; border: 1px solid ${mix(border, 60)}; border-radius: 12px; background: ${elevated}; color: ${elevatedFg}; box-shadow: 0 8px 24px ${mix(fg, 12)}; }
.oc-sdk-popup-search { flex: 0 0 auto; padding: 2px 2px 4px; }
.oc-sdk-popup-search .oc-sdk-input { height: 32px; font-size: 0.8125rem; }
.oc-sdk-option { display: flex; align-items: center; gap: 8px; width: 100%; padding: 6px 8px; border-radius: 8px; font-size: 0.8125rem; text-align: left; }
.oc-sdk-option[data-active="true"] { background: ${hover}; }
.oc-sdk-option[aria-selected="true"] { background: ${selection}; color: ${selectionFg}; }
.oc-sdk-option[data-destructive="true"] { color: ${errorText}; }
.oc-sdk-option[data-destructive="true"][data-active="true"] { background: ${mix(v("status-error", "red"), 10)}; }
.oc-sdk-option-label { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.oc-sdk-option-hint { flex: 0 0 auto; font-size: 0.75rem; color: ${muted}; }
.oc-sdk-option-check { flex: 0 0 auto; width: 12px; }
.oc-sdk-popup-empty { padding: 8px; font-size: 0.8125rem; color: ${muted}; }

.oc-sdk-check { display: inline-flex; align-items: flex-start; gap: 8px; width: 100%; text-align: left; }
.oc-sdk-check-box { flex: 0 0 auto; display: inline-flex; align-items: center; justify-content: center; width: 14px; height: 14px; margin-top: 3px; border: 1px solid ${border}; border-radius: 4px; color: ${primary}; transition: border-color 150ms ease-out; }
.oc-sdk-check[aria-checked="true"] .oc-sdk-check-box { border-color: ${mix(primary, 65, border)}; }
.oc-sdk-check-box > svg { display: none; }
.oc-sdk-check[aria-checked="true"] .oc-sdk-check-box > svg { display: block; }
.oc-sdk-check-thumb { flex: 0 0 auto; position: relative; width: 36px; height: 20px; border-radius: 9999px; background: ${border}; transition: background 150ms ease-out; }
.oc-sdk-check-thumb::after { content: ""; position: absolute; top: 2px; left: 2px; width: 16px; height: 16px; border-radius: 9999px; background: ${bg}; transition: transform 150ms ease-out; }
.oc-sdk-check[aria-checked="true"] .oc-sdk-check-thumb { background: ${primary}; }
.oc-sdk-check[aria-checked="true"] .oc-sdk-check-thumb::after { transform: translateX(16px); }
.oc-sdk-check:focus-visible { box-shadow: none; }
.oc-sdk-check:focus-visible .oc-sdk-check-box, .oc-sdk-check:focus-visible .oc-sdk-check-thumb { ${focusRing} }
.oc-sdk-check-text { display: flex; flex-direction: column; min-width: 0; }
.oc-sdk-check-label { font-size: 0.875rem; }
.oc-sdk-check-desc { font-size: 0.75rem; color: ${muted}; }

.oc-sdk-tabs { display: inline-flex; gap: 2px; padding: 2px; border-radius: 10px; max-width: 100%; overflow: auto; }
.oc-sdk-tabs[data-track="true"] { background: ${mix(fg, 4)}; }
.oc-sdk-tab { display: inline-flex; align-items: center; gap: 6px; height: 28px; padding: 0 10px; border: 1px solid transparent; border-radius: 8px; font-size: 0.8125rem; font-weight: 500; color: ${muted}; white-space: nowrap; transition: color 150ms ease-out, background 150ms ease-out; }
.oc-sdk-tab:hover { color: ${fg}; }
.oc-sdk-tab[aria-selected="true"] { color: ${selectionFg}; background: ${selection}; border-color: ${border}; }
.oc-sdk-tab-count { font-size: 0.75rem; font-variant-numeric: tabular-nums; color: ${muted}; }

.oc-sdk-badge { display: inline-flex; align-items: center; padding: 1px 6px; border-radius: 9999px; font-size: 11px; font-weight: 500; line-height: 16px; white-space: nowrap; background: ${hover}; color: ${muted}; }
.oc-sdk-badge[data-tone] { color: var(--oc-sdk-tone-text, var(--oc-sdk-tone)); background: ${mix("var(--oc-sdk-tone)", 15)}; }

.oc-sdk-list { display: flex; flex-direction: column; gap: 1px; min-width: 0; }
.oc-sdk-row { display: flex; align-items: center; gap: 8px; width: 100%; padding: 6px 8px; border-radius: 6px; text-align: left; transition: background 120ms ease-out; }
.oc-sdk-row:hover, .oc-sdk-row[data-active="true"] { background: ${hover}; }
.oc-sdk-row[aria-selected="true"] { background: ${selection}; color: ${selectionFg}; }
.oc-sdk-row-lead { flex: 0 0 auto; width: 64px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-family: ${mono}; font-size: 0.75rem; color: ${muted}; }
.oc-sdk-row-main { flex: 1 1 auto; min-width: 0; display: flex; flex-direction: column; }
.oc-sdk-row-title { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.oc-sdk-row-sub { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 0.75rem; color: ${muted}; }
.oc-sdk-row-meta { flex: 0 0 auto; font-size: 0.75rem; font-variant-numeric: tabular-nums; color: ${muted}; }
.oc-sdk-row[aria-selected="true"] .oc-sdk-row-lead, .oc-sdk-row[aria-selected="true"] .oc-sdk-row-sub, .oc-sdk-row[aria-selected="true"] .oc-sdk-row-meta { color: inherit; opacity: .75; }
.oc-sdk-list-empty { padding: 16px 8px; text-align: center; font-size: 0.8125rem; color: ${muted}; }

.oc-sdk-empty { display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 4px; padding: 40px 16px; text-align: center; }
.oc-sdk-empty-title { margin: 0; font-size: 0.8125rem; font-weight: 600; }
.oc-sdk-empty-body { margin: 0; max-width: 32rem; font-size: 0.8125rem; color: ${muted}; }
.oc-sdk-empty-action { margin-top: 12px; }

@keyframes oc-sdk-spin { to { transform: rotate(360deg); } }
.oc-sdk-spinner { display: inline-flex; align-items: center; gap: 8px; font-size: 0.8125rem; color: ${muted}; }
.oc-sdk-spinner-ring { width: 16px; height: 16px; border: 2px solid ${border}; border-top-color: ${primary}; border-radius: 9999px; animation: oc-sdk-spin .8s linear infinite; }
.oc-sdk-spinner[data-size="sm"] .oc-sdk-spinner-ring { width: 12px; height: 12px; }

.oc-sdk-banner { display: flex; align-items: flex-start; gap: 12px; padding: 8px 12px; border: 1px solid ${mix("var(--oc-sdk-tone)", 40)}; border-radius: 8px; background: ${mix("var(--oc-sdk-tone)", 10)}; }
.oc-sdk-banner-text { flex: 1 1 auto; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
.oc-sdk-banner-title { font-size: 0.8125rem; font-weight: 500; color: var(--oc-sdk-tone-text, var(--oc-sdk-tone)); }
.oc-sdk-banner-body { font-size: 0.8125rem; color: ${muted}; }
.oc-sdk-banner-action { flex: 0 0 auto; }

.oc-sdk-separator { display: flex; align-items: center; gap: 8px; width: 100%; margin: 8px 0; font-size: 0.75rem; color: ${muted}; }
.oc-sdk-separator::before, .oc-sdk-separator::after { content: ""; flex: 1 1 auto; height: 1px; background: ${mix(border, 40)}; }
.oc-sdk-separator[data-labeled="false"]::after { display: none; }
.oc-sdk-popup > .oc-sdk-separator { margin: 4px 0; }

.oc-sdk-progress { display: flex; flex-direction: column; gap: 4px; min-width: 0; }
.oc-sdk-progress-label { display: flex; justify-content: space-between; font-size: 0.75rem; color: ${muted}; font-variant-numeric: tabular-nums; }
.oc-sdk-progress-track { height: 6px; border-radius: 9999px; background: ${border}; overflow: hidden; }
.oc-sdk-progress-fill { height: 100%; border-radius: 9999px; background: var(--oc-sdk-tone, ${primary}); transform-origin: left; transition: transform 200ms ease-out; }

.oc-sdk-menu { position: relative; display: inline-flex; }

.oc-sdk-text { white-space: pre-wrap; overflow-wrap: anywhere; }
.oc-sdk-text a { color: ${primaryText}; text-decoration: underline; text-underline-offset: 2px; }
.oc-sdk-text img { display: block; max-width: 100%; margin: 8px 0; border-radius: 8px; border: 1px solid ${mix(border, 60)}; }
`;

  // panel/audio-recorder.ts
  var AudioRecorder = class _AudioRecorder {
    audioCtx = null;
    mediaStream = null;
    processor = null;
    sourceNode = null;
    isRecording = false;
    isMuted = false;
    options;
    constructor(options) {
      this.options = options;
    }
    /** True when this document can legally hold a microphone permission. */
    static canCaptureHere() {
      return typeof window !== "undefined" && window.isSecureContext === true && window.location.origin !== "null" && Boolean(navigator.mediaDevices?.getUserMedia);
    }
    async start() {
      if (this.isRecording) return;
      if (!_AudioRecorder.canCaptureHere()) {
        throw new Error(
          "This document has no secure origin, so the browser will not grant microphone access. Use the voice window."
        );
      }
      const constraints = {
        audio: {
          channelCount: 1,
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true
        }
      };
      const stream = await navigator.mediaDevices.getUserMedia(constraints);
      this.mediaStream = stream;
      const AudioContextClass = window.AudioContext || window.webkitAudioContext;
      this.audioCtx = new AudioContextClass();
      if (this.audioCtx.state === "suspended") {
        await this.audioCtx.resume();
      }
      this.sourceNode = this.audioCtx.createMediaStreamSource(this.mediaStream);
      this.processor = this.audioCtx.createScriptProcessor(4096, 1, 1);
      const muteGain = this.audioCtx.createGain();
      muteGain.gain.value = 0;
      this.sourceNode.connect(this.processor);
      this.processor.connect(muteGain);
      muteGain.connect(this.audioCtx.destination);
      const inputSampleRate = this.audioCtx.sampleRate;
      const outputSampleRate = 16e3;
      this.processor.onaudioprocess = (e) => {
        const out = e.outputBuffer.getChannelData(0);
        out.fill(0);
        if (this.isMuted) {
          this.options.onVolumeChange?.(0);
          return;
        }
        const input = e.inputBuffer.getChannelData(0);
        let sum = 0;
        for (let i = 0; i < input.length; i++) {
          sum += input[i] * input[i];
        }
        const rms = Math.sqrt(sum / input.length);
        this.options.onVolumeChange?.(Math.min(1, rms * 5));
        const downsampled = this.downsampleBuffer(input, inputSampleRate, outputSampleRate);
        const int16Buffer = new Int16Array(downsampled.length);
        for (let i = 0; i < downsampled.length; i++) {
          const s = Math.max(-1, Math.min(1, downsampled[i]));
          int16Buffer[i] = s < 0 ? s * 32768 : s * 32767;
        }
        const base64 = this.arrayBufferToBase64(int16Buffer.buffer);
        this.options.onPcmChunk(base64);
      };
      this.isRecording = true;
    }
    stop() {
      if (!this.isRecording) return;
      this.isRecording = false;
      if (this.processor) {
        this.processor.disconnect();
        this.processor = null;
      }
      if (this.sourceNode) {
        this.sourceNode.disconnect();
        this.sourceNode = null;
      }
      if (this.mediaStream) {
        this.mediaStream.getTracks().forEach((track) => track.stop());
        this.mediaStream = null;
      }
      if (this.audioCtx) {
        this.audioCtx.close().catch(() => {
        });
        this.audioCtx = null;
      }
      this.options.onVolumeChange?.(0);
    }
    setMuted(muted2) {
      this.isMuted = muted2;
      if (muted2) {
        this.options.onVolumeChange?.(0);
      }
    }
    getIsMuted() {
      return this.isMuted;
    }
    getIsRecording() {
      return this.isRecording;
    }
    downsampleBuffer(buffer, inputRate, outputRate) {
      if (outputRate === inputRate) {
        return buffer;
      }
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
    arrayBufferToBase64(buffer) {
      let binary = "";
      const bytes = new Uint8Array(buffer);
      const len = bytes.byteLength;
      for (let i = 0; i < len; i++) {
        binary += String.fromCharCode(bytes[i]);
      }
      return window.btoa(binary);
    }
  };

  // panel/audio-player.ts
  var AudioPlayer = class {
    audioCtx = null;
    nextPlayTime = 0;
    activeSources = [];
    options;
    outputGain = null;
    constructor(options) {
      this.options = options;
    }
    ensureAudioContext() {
      if (!this.audioCtx || this.audioCtx.state === "closed") {
        const AudioContextClass = window.AudioContext || window.webkitAudioContext;
        this.audioCtx = new AudioContextClass();
        this.outputGain = this.audioCtx.createGain();
        this.outputGain.connect(this.audioCtx.destination);
      }
      if (this.audioCtx.state === "suspended") {
        this.audioCtx.resume().catch(() => {
        });
      }
      return this.audioCtx;
    }
    playPcmChunk(base64Pcm) {
      try {
        const ctx = this.ensureAudioContext();
        const arrayBuffer = this.base64ToArrayBuffer(base64Pcm);
        const int16Array = new Int16Array(arrayBuffer);
        if (int16Array.length < 48) {
          return;
        }
        const float32Array = new Float32Array(int16Array.length);
        let sum = 0;
        for (let i = 0; i < int16Array.length; i++) {
          const val = int16Array[i] / 32768;
          float32Array[i] = val;
          sum += val * val;
        }
        const rms = Math.sqrt(sum / int16Array.length);
        this.options.onVolumeChange?.(Math.min(1, rms * 4));
        const sampleRate = 24e3;
        const audioBuffer = ctx.createBuffer(1, float32Array.length, sampleRate);
        audioBuffer.copyToChannel(float32Array, 0);
        const source = ctx.createBufferSource();
        source.buffer = audioBuffer;
        if (this.outputGain) {
          source.connect(this.outputGain);
        } else {
          source.connect(ctx.destination);
        }
        const now = ctx.currentTime;
        if (this.nextPlayTime < now) {
          this.nextPlayTime = now + 0.08;
        }
        source.start(this.nextPlayTime);
        this.activeSources.push(source);
        this.options.onPlaybackStateChange?.(true);
        const duration = float32Array.length / sampleRate;
        this.nextPlayTime += duration;
        source.onended = () => {
          const idx = this.activeSources.indexOf(source);
          if (idx !== -1) {
            this.activeSources.splice(idx, 1);
          }
          if (this.activeSources.length === 0) {
            this.options.onPlaybackStateChange?.(false);
            this.options.onVolumeChange?.(0);
          }
        };
      } catch (err) {
        console.error("[AudioPlayer] Error playing PCM chunk:", err);
      }
    }
    stopPlayback() {
      for (const source of this.activeSources) {
        try {
          source.stop();
          source.disconnect();
        } catch {
        }
      }
      this.activeSources = [];
      if (this.audioCtx) {
        this.nextPlayTime = this.audioCtx.currentTime;
      }
      this.options.onPlaybackStateChange?.(false);
      this.options.onVolumeChange?.(0);
    }
    getIsPlaying() {
      return this.activeSources.length > 0;
    }
    base64ToArrayBuffer(base64) {
      const binary = window.atob(base64);
      const len = binary.length;
      const bytes = new Uint8Array(len);
      for (let i = 0; i < len; i++) {
        bytes[i] = binary.charCodeAt(i);
      }
      return bytes.buffer;
    }
  };

  // panel/visualizer.ts
  var AudioVisualizer = class {
    canvas;
    ctx;
    animationFrameId = null;
    volume = 0;
    targetVolume = 0;
    mode = "idle";
    phase = 0;
    barHeights = new Array(32).fill(6);
    constructor(canvas) {
      this.canvas = canvas;
      const context = canvas.getContext("2d");
      if (!context) {
        throw new Error("Canvas 2D context not available");
      }
      this.ctx = context;
      this.resizeCanvas();
      window.addEventListener("resize", () => this.resizeCanvas());
      this.startAnimation();
    }
    resizeCanvas() {
      const dpr = window.devicePixelRatio || 1;
      const rect = this.canvas.getBoundingClientRect();
      const displayWidth = rect.width > 0 ? rect.width : 500;
      const displayHeight = rect.height > 0 ? rect.height : 48;
      this.canvas.width = Math.round(displayWidth * dpr);
      this.canvas.height = Math.round(displayHeight * dpr);
      this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }
    setVolume(vol) {
      this.targetVolume = Math.max(0, Math.min(1, vol));
    }
    setMode(mode) {
      this.mode = mode;
    }
    startAnimation() {
      const render = () => {
        this.draw();
        this.animationFrameId = requestAnimationFrame(render);
      };
      this.animationFrameId = requestAnimationFrame(render);
    }
    stop() {
      if (this.animationFrameId !== null) {
        cancelAnimationFrame(this.animationFrameId);
        this.animationFrameId = null;
      }
    }
    draw() {
      const rect = this.canvas.getBoundingClientRect();
      const width = rect.width || 500;
      const height = rect.height || 48;
      const ctx = this.ctx;
      this.volume += (this.targetVolume - this.volume) * 0.35;
      this.phase += 0.07;
      ctx.clearRect(0, 0, width, height);
      const barCount = 32;
      const gap = 3.5;
      const totalBarWidth = width - (barCount - 1) * gap;
      const barWidth = Math.max(2, totalBarWidth / barCount);
      const centerY = height / 2;
      let barColor = "rgba(59, 130, 246, 0.7)";
      let glowColor = "rgba(59, 130, 246, 0.3)";
      if (this.mode === "listening") {
        barColor = this.volume > 0.05 ? "#10b981" : "rgba(16, 185, 129, 0.6)";
        glowColor = "rgba(16, 185, 129, 0.4)";
      } else if (this.mode === "speaking") {
        barColor = "#8b5cf6";
        glowColor = "rgba(139, 92, 246, 0.5)";
      } else if (this.mode === "muted") {
        barColor = "rgba(239, 68, 68, 0.6)";
        glowColor = "rgba(239, 68, 68, 0.2)";
      } else if (this.mode === "disconnected") {
        barColor = "rgba(100, 116, 139, 0.4)";
        glowColor = "rgba(100, 116, 139, 0.1)";
      }
      ctx.save();
      ctx.shadowBlur = 4;
      ctx.shadowColor = glowColor;
      for (let i = 0; i < barCount; i++) {
        const normalizedIndex = (i - barCount / 2) / (barCount / 2);
        const envelope = Math.max(0.2, 1 - Math.pow(normalizedIndex, 2));
        let targetH = 6;
        if (this.mode === "listening" || this.mode === "speaking") {
          const freq = 1.4;
          const wave1 = Math.sin(this.phase + i * 0.35 * freq);
          const wave2 = Math.cos(this.phase * 0.8 + i * 0.25);
          const activity = Math.abs(wave1) * 0.5 + Math.abs(wave2) * 0.5;
          const dynamicVol = this.volume * 3.5;
          targetH = 6 + (height - 10) * envelope * (0.15 + dynamicVol * 0.85) * activity;
        } else if (this.mode === "idle") {
          const ambientWave = Math.sin(this.phase * 0.6 + i * 0.25) * 0.5 + 0.5;
          targetH = 6 + 10 * envelope * ambientWave;
        } else if (this.mode === "muted") {
          targetH = 4;
        } else {
          targetH = 4;
        }
        this.barHeights[i] = (this.barHeights[i] || 6) * 0.65 + targetH * 0.35;
        const barHeight = Math.max(4, Math.min(height - 4, this.barHeights[i]));
        const x = i * (barWidth + gap);
        const y = centerY - barHeight / 2;
        ctx.fillStyle = barColor;
        ctx.beginPath();
        if (typeof ctx.roundRect === "function") {
          ctx.roundRect(x, y, barWidth, barHeight, Math.min(barWidth / 2, 3));
        } else {
          ctx.rect(x, y, barWidth, barHeight);
        }
        ctx.fill();
      }
      ctx.restore();
    }
  };

  // shared/session-request.js
  function sanitizeBranchName(name) {
    if (!name || typeof name !== "string") return "task";
    const clean = name.trim().replace(/[^a-zA-Z0-9._-]/g, "-").replace(/-+/g, "-").replace(/^-|-$/g, "");
    return (clean || "task").slice(0, 80);
  }
  function buildStartSessionRequest(args, options) {
    const branch = sanitizeBranchName(args?.branch_name);
    const prompt = typeof args?.prompt === "string" ? args.prompt.trim() : "";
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
        baseBranch: args?.base_branch || void 0
      }
    };
    if (options?.projectId) {
      request.projectId = options.projectId;
    }
    return request;
  }

  // shared/duration.js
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

  // shared/transcript-export.js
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

  // panel/main.ts
  function normalizeModel(m) {
    if (!m || typeof m !== "string") return "models/gemini-3.8-live";
    const trimmed = m.trim();
    if (trimmed.includes("3.8")) return "models/gemini-3.8-live";
    if (!trimmed.startsWith("models/")) return `models/${trimmed}`;
    return trimmed;
  }
  var host = connectHost();
  var audioRecorder = null;
  var audioPlayer = null;
  var visualizer = null;
  var isConnected = false;
  var isPolling = false;
  var voiceLinked = false;
  var directWs = null;
  var previousSessionsState = /* @__PURE__ */ new Map();
  var activeSessions = [];
  var activeProjectId = null;
  var activeProjectDirectory = null;
  var elStatusBadge = document.getElementById("statusBadge");
  var elStatusText = document.getElementById("statusText");
  var elCostBadge = document.getElementById("costBadge");
  var elCostBadgeValue = document.getElementById("costBadgeValue");
  var elHudCostTotal = document.getElementById("hudCostTotal");
  var elHudAudioTokens = document.getElementById("hudAudioTokens");
  var elHudTextTokens = document.getElementById("hudTextTokens");
  var elHudTotalTokens = document.getElementById("hudTotalTokens");
  var elVoiceStatusText = document.getElementById("voiceStatusText");
  var elVoiceActivityLabel = document.getElementById("voiceActivityLabel");
  var elBtnStopAudio = document.getElementById("btnStopAudio");
  var elBtnMute = document.getElementById("btnMute");
  var elMuteLabel = document.getElementById("muteLabel");
  var elBtnConnect = document.getElementById("btnConnect");
  var elConnectLabel = document.getElementById("connectLabel");
  var elBtnSettings = document.getElementById("btnSettings");
  var elInputCommand = document.getElementById("inputCommand");
  var elBtnSendCommand = document.getElementById("btnSendCommand");
  var elSettingsDrawer = document.getElementById("settingsDrawer");
  var elSettingApiKey = document.getElementById("settingApiKey");
  var elSettingModel = document.getElementById("settingModel");
  var elSettingVoice = document.getElementById("settingVoice");
  var elSettingTaskboard = document.getElementById("settingTaskboard");
  var elTaskboardHint = document.getElementById("taskboardHint");
  var elSettingThinking = document.getElementById("settingThinking");
  var elSettingThinkingBudget = document.getElementById("settingThinkingBudget");
  var elGroupThinkingBudget = document.getElementById("groupThinkingBudget");
  var elBtnSaveSettings = document.getElementById("btnSaveSettings");
  var elSessionList = document.getElementById("sessionList");
  var elSessionCountBadge = document.getElementById("sessionCountBadge");
  var elTranscriptBox = document.getElementById("transcriptBox");
  var elBtnCopyTranscript = document.getElementById("btnCopyTranscript");
  var elBtnClearTranscript = document.getElementById("btnClearTranscript");
  var elWaveCanvas = document.getElementById("waveCanvas");
  function updateStatus(status, text) {
    elStatusBadge.className = "status-badge";
    if (status === "live") {
      elStatusBadge.classList.add("live");
      visualizer?.setMode(audioRecorder?.getIsMuted() ? "muted" : "listening");
    } else if (status === "speaking") {
      elStatusBadge.classList.add("speaking");
      visualizer?.setMode("speaking");
    } else if (status === "error") {
      elStatusBadge.classList.add("error");
      visualizer?.setMode("disconnected");
    } else {
      visualizer?.setMode("disconnected");
    }
    elStatusText.textContent = text;
  }
  function updateActivity(text) {
    if (elVoiceActivityLabel) {
      elVoiceActivityLabel.textContent = text;
    }
  }
  function formatCompactNumber(num) {
    if (!num || num <= 0 || !Number.isFinite(num)) return "0";
    if (num >= 1e6) {
      return (num / 1e6).toFixed(1).replace(/\.0$/, "") + "M";
    }
    if (num >= 1e3) {
      return (num / 1e3).toFixed(1).replace(/\.0$/, "") + "k";
    }
    return num.toLocaleString();
  }
  function updateCostUI(costData, usageData) {
    if (costData) {
      const totalFormatted = costData.formatted?.total || (typeof costData.totalCost === "number" ? `$${costData.totalCost.toFixed(4)}` : "$0.0000");
      if (elCostBadgeValue) {
        elCostBadgeValue.textContent = totalFormatted.replace(/^\$/, "");
      }
      if (elCostBadge) {
        elCostBadge.style.display = isConnected ? "inline-flex" : "none";
      }
      if (elHudCostTotal) {
        elHudCostTotal.textContent = totalFormatted;
      }
    }
    if (usageData) {
      const audioIn = usageData.inputAudioTokens ?? 0;
      const audioOut = usageData.outputAudioTokens ?? 0;
      const textTokens = (usageData.inputTextTokens ?? 0) + (usageData.outputTextTokens ?? 0);
      const thinkTokens = usageData.thoughtsTokens ?? 0;
      const totalTokens = usageData.totalTokens ?? (usageData.promptTokens ?? 0) + (usageData.candidatesTokens ?? 0);
      if (elHudAudioTokens) {
        elHudAudioTokens.textContent = `${formatCompactNumber(audioIn)} / ${formatCompactNumber(audioOut)}`;
      }
      if (elHudTextTokens) {
        elHudTextTokens.textContent = `${formatCompactNumber(textTokens)} / ${formatCompactNumber(thinkTokens)}`;
      }
      if (elHudTotalTokens) {
        elHudTotalTokens.textContent = formatCompactNumber(totalTokens);
      }
    }
  }
  var openTurnBubbles = /* @__PURE__ */ new Map();
  function appendTranscript(role, text, turnId, isFinal) {
    if (turnId) {
      const existing = openTurnBubbles.get(turnId);
      if (existing) {
        if (text) existing.textContent = (existing.textContent || "") + text;
        if (isFinal) {
          existing.classList.remove("streaming");
          openTurnBubbles.delete(turnId);
        }
        elTranscriptBox.scrollTop = elTranscriptBox.scrollHeight;
        return;
      }
      if (!text) return;
    }
    if (!text) return;
    const emptyState = elTranscriptBox.querySelector(".empty-state");
    if (emptyState) {
      emptyState.remove();
    }
    const row = document.createElement("div");
    row.className = `message-row ${role}`;
    const bubble = document.createElement("div");
    bubble.className = `message-bubble ${role === "tool" ? "log" : role}`;
    if (text.startsWith("[Error]")) {
      bubble.classList.add("error");
      const copyBtn = document.createElement("button");
      copyBtn.className = "error-copy-btn";
      copyBtn.type = "button";
      copyBtn.textContent = "Copy";
      copyBtn.title = "Copy error text to clipboard";
      copyBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        const rawText = text.replace(/^\[Error\]\s*/, "");
        const onCopied = () => {
          copyBtn.textContent = "Copied!";
          setTimeout(() => {
            copyBtn.textContent = "Copy";
          }, 2e3);
        };
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(rawText).then(onCopied).catch(fallbackCopy);
        } else {
          fallbackCopy();
        }
        function fallbackCopy() {
          try {
            const ta = document.createElement("textarea");
            ta.value = rawText;
            ta.setAttribute("readonly", "");
            ta.style.position = "absolute";
            ta.style.left = "-9999px";
            document.body.appendChild(ta);
            ta.select();
            document.execCommand("copy");
            document.body.removeChild(ta);
            onCopied();
          } catch {
          }
        }
      });
      bubble.appendChild(copyBtn);
    } else if (text.startsWith("[Notice]") || text.startsWith("[Supervisor]")) {
      bubble.classList.add("notice");
    } else if (text.startsWith("[Success]") || text.startsWith("[Connected]")) {
      bubble.classList.add("success");
    }
    bubble.textContent = text;
    const time = document.createElement("span");
    time.className = "message-time";
    const now = /* @__PURE__ */ new Date();
    time.textContent = `${now.getHours().toString().padStart(2, "0")}:${now.getMinutes().toString().padStart(2, "0")}`;
    row.appendChild(bubble);
    row.appendChild(time);
    elTranscriptBox.appendChild(row);
    if (turnId && !isFinal) {
      bubble.classList.add("streaming");
      openTurnBubbles.set(turnId, bubble);
    }
    elTranscriptBox.scrollTop = elTranscriptBox.scrollHeight;
  }
  function setupAudioPipeline() {
    visualizer = new AudioVisualizer(elWaveCanvas);
    audioPlayer = new AudioPlayer({
      onVolumeChange: (vol) => {
        if (audioPlayer?.getIsPlaying()) {
          visualizer?.setVolume(vol);
          visualizer?.setMode("speaking");
        }
      },
      onPlaybackStateChange: (isPlaying) => {
        if (isPlaying) {
          if (elBtnStopAudio) elBtnStopAudio.style.display = "inline-flex";
          updateActivity("Assistant speaking (click Stop to interrupt)");
          updateStatus("speaking", "Speaking");
          elVoiceStatusText.textContent = "Gemini 3.8 speaking...";
        } else {
          if (elBtnStopAudio) elBtnStopAudio.style.display = "none";
          updateActivity("Model: gemini-3.8-live | Standby");
          visualizer?.setMode(audioRecorder?.getIsMuted() ? "muted" : "listening");
          elVoiceStatusText.textContent = audioRecorder?.getIsMuted() ? "Microphone muted" : "Listening for speech...";
          if (isConnected) updateStatus("live", "Connected");
        }
      }
    });
    audioRecorder = new AudioRecorder({
      onPcmChunk: (base64Pcm) => {
        sendAudioChunk(base64Pcm);
      },
      onVolumeChange: (vol) => {
        if (!audioPlayer?.getIsPlaying() && !audioRecorder?.getIsMuted()) {
          visualizer?.setVolume(vol);
          if (vol > 0.05) {
            visualizer?.setMode("listening");
            elVoiceStatusText.textContent = "Hearing your voice...";
            updateActivity("Listening: Voice detected");
          } else {
            visualizer?.setMode("listening");
            elVoiceStatusText.textContent = "Listening for speech...";
            updateActivity("Model: gemini-3.8-live | Standby");
          }
        }
      }
    });
  }
  function setVoiceLinkState(linked) {
    if (voiceLinked === linked) return;
    voiceLinked = linked;
    if (linked) {
      audioPlayer?.stopPlayback();
    }
    if (!isConnected) return;
    if (linked) {
      visualizer?.setMode("listening");
      elVoiceStatusText.textContent = "Listening in the voice window";
      updateActivity("Microphone and audio live in the voice window");
    } else {
      visualizer?.setMode("idle");
      elVoiceStatusText.textContent = "Voice window closed";
      updateActivity("Microphone offline");
    }
  }
  async function openVoiceWindow() {
    try {
      const res = await host.serviceRequest({
        method: "POST",
        path: "/control",
        body: JSON.stringify({ action: "live_session" })
      });
      if (res.status === 200 && res.body) {
        const data = JSON.parse(res.body);
        if (data.url) {
          await host.openUrl(data.url);
          appendTranscript("tool", "[Notice] Voice window opened. Allow microphone access there, then speak.");
          updateActivity("Waiting for voice window to connect");
          return true;
        }
      }
      let reason = `HTTP ${res.status}`;
      try {
        if (res.body) {
          const parsed = JSON.parse(res.body);
          if (parsed.reason === "no-origin") {
            appendTranscript(
              "tool",
              "[Notice] No public voice origin is configured, so the microphone window cannot open. Set live_origin in the extension storage file. Supervisor is active in audio-output mode."
            );
            return false;
          }
          if (parsed.reason === "listener-down") {
            appendTranscript(
              "tool",
              `[Notice] The voice listener is not holding port ${parsed.livePort}, so the window would not load. It retries every few seconds; try Connect again shortly. Supervisor is active in audio-output mode.`
            );
            return false;
          }
          if (parsed.error) reason = parsed.error;
        }
      } catch {
      }
      appendTranscript("tool", `[Notice] Voice window unavailable: ${reason}. Supervisor is active in audio-output mode.`);
      return false;
    } catch (err) {
      const detail = err?.message || "Service unreachable";
      appendTranscript("tool", `[Notice] Voice window unavailable: ${detail}. Supervisor is active in audio-output mode.`);
      return false;
    }
  }
  async function sendAudioChunk(base64Pcm) {
    if (directWs && directWs.readyState === WebSocket.OPEN) {
      directWs.send(JSON.stringify({ type: "audioInput", pcmBase64: base64Pcm }));
      return;
    }
    try {
      const res = await host.serviceRequest({
        method: "POST",
        path: "/audio/input",
        body: JSON.stringify({ pcmBase64: base64Pcm })
      });
      if (res.status === 200 && res.body) {
        const data = JSON.parse(res.body);
        handleServicePayload(data);
      }
    } catch {
    }
  }
  async function startEventPolling() {
    if (isPolling) return;
    isPolling = true;
    while (isPolling) {
      try {
        const res = await host.serviceRequest({
          method: "GET",
          path: "/audio/events",
          query: { wait: "true", timeout: "1000" }
        });
        if (res.status === 200 && res.body) {
          const data = JSON.parse(res.body);
          handleServicePayload(data);
        }
      } catch {
        await new Promise((r) => setTimeout(r, 500));
      }
    }
  }
  function handleServicePayload(data) {
    if (!data) return;
    if (Array.isArray(data.audioChunks) && !voiceLinked) {
      for (const chunk of data.audioChunks) {
        audioPlayer?.playPcmChunk(chunk);
      }
    }
    if (Array.isArray(data.transcripts)) {
      for (const t of data.transcripts) {
        appendTranscript(t.role === "user" ? "user" : "model", t.text, t.turnId, t.final === true);
      }
    }
    if (Array.isArray(data.toolCalls)) {
      for (const call of data.toolCalls) {
        executeToolCall(call);
      }
    }
    if (typeof data.liveLinked === "boolean") {
      setVoiceLinkState(data.liveLinked);
    }
    if (data.cost || data.usage) {
      updateCostUI(data.cost, data.usage);
    }
    if (typeof data.connected === "boolean") {
      if (data.connected && !isConnected) {
        isConnected = true;
        updateStatus("live", "Connected");
        elConnectLabel.textContent = "Disconnect";
        elBtnConnect.className = "btn btn-danger";
        updateActivity("Model: gemini-3.8-live | Connected");
      } else if (!data.connected && isConnected) {
        isConnected = false;
        updateStatus("disconnected", "Disconnected");
        elConnectLabel.textContent = "Connect";
        elBtnConnect.className = "btn btn-primary";
        updateActivity("Model: gemini-3.8-live | Disconnected");
      }
    }
  }
  async function executeToolCall(call) {
    const { callId, name, args } = call;
    appendTranscript("tool", `[Tool] Executing: ${name}(${JSON.stringify(args)})`);
    updateActivity(`Tool in progress: ${name}`);
    let output = {};
    try {
      if (name === "start_task_worktree") {
        const startReq = buildStartSessionRequest(args, { projectId: activeProjectId });
        const result = await host.startSession(startReq);
        const branchName = startReq.worktree?.name || args.branch_name;
        output = {
          status: "success",
          sessionId: result.sessionId,
          branch: branchName,
          message: `Created worktree '${branchName}' and started agent session.`
        };
        appendTranscript("tool", `[Success] Started worktree '${branchName}' (session: ${result.sessionId})`);
      } else if (name === "list_active_sessions") {
        const now = Date.now();
        output = {
          sessions: activeSessions.map((s) => {
            const runningMs = s.createdAt ? Math.max(0, now - s.createdAt) : null;
            const idleMs = s.updatedAt ? Math.max(0, now - s.updatedAt) : null;
            return {
              id: s.id,
              title: s.title,
              activity: s.activity,
              worktree: s.worktree,
              runningSince: formatRunningSince(runningMs),
              lastActive: formatLastActive(idleMs),
              runningDuration: formatRunningSince(runningMs),
              idleDuration: formatLastActive(idleMs),
              outcome: s.outcome || null
            };
          })
        };
      } else if (name === "get_session_details") {
        const { session_id } = args;
        const res = await host.serviceRequest({
          method: "POST",
          path: "/control",
          body: JSON.stringify({
            action: "get_session_details",
            payload: { sessionId: session_id }
          })
        });
        const parsed = typeof res.body === "string" ? JSON.parse(res.body) : res.body;
        if (parsed?.details) {
          output = parsed.details;
          const lastMsg = output.lastMessage;
          const lastSnippet = lastMsg ? ` (Last msg [${lastMsg.role}, ${lastMsg.relativeTime}]: ${lastMsg.text.slice(0, 80)}...)` : "";
          appendTranscript("tool", `[Session Details] ${output.title} | ${output.runningSince} | ${output.lastActive} | Messages: ${output.messageCount}${lastSnippet}`);
        } else {
          output = { error: parsed?.error || `Failed to fetch details for session ${session_id}` };
        }
      } else if (name === "teleport_to_session") {
        const { session_id } = args;
        await host.openSession(session_id);
        output = {
          status: "success",
          switchedTo: session_id,
          message: `Switched user interface to session '${session_id}'.`
        };
        appendTranscript("tool", `[Notice] Teleported view to session '${session_id}'`);
      } else if (name === "send_session_message") {
        const { session_id, text } = args;
        await host.openSession(session_id);
        await host.prompt({ text, send: true });
        output = {
          status: "success",
          sessionId: session_id,
          message: `Sent message to session '${session_id}'.`
        };
        appendTranscript("tool", `[Notice] Sent follow-up to agent in session '${session_id}'`);
      } else if (name === "list_task_board_tasks") {
        const { status } = args;
        const res = await host.serviceRequest({
          method: "POST",
          path: "/control",
          body: JSON.stringify({
            action: "get_taskboard_tasks",
            payload: { status }
          })
        });
        const parsed = typeof res.body === "string" ? JSON.parse(res.body) : res.body;
        if (parsed && Array.isArray(parsed.tasks)) {
          output = {
            repo: parsed.repo,
            tasksCount: parsed.tasks.length,
            tasks: parsed.tasks.map((t) => ({
              number: t.number,
              title: t.title,
              state: t.state,
              labels: t.labels
            }))
          };
          appendTranscript("tool", `[Task Board] Retrieved ${parsed.tasks.length} tasks from ${parsed.repo || "board"}`);
        } else {
          output = {
            status: "unavailable",
            message: parsed?.message || "Task board is currently disabled or unreachable",
            tasks: []
          };
          appendTranscript("tool", `[Task Board] Notice: ${output.message}`);
        }
      } else if (name === "approve_permission") {
        const { session_id } = args;
        await host.openSession(session_id);
        output = {
          status: "success",
          sessionId: session_id,
          message: `Switched user directly to session '${session_id}' to approve permission.`
        };
        appendTranscript("tool", `[Notice] Switched to session '${session_id}' for permission confirmation`);
      } else {
        output = { error: `Unknown tool name: ${name}` };
      }
    } catch (err) {
      output = { error: err.message || "Tool execution failed" };
      appendTranscript("tool", `[Error] Tool failure: ${output.error}`);
    }
    updateActivity("Model: gemini-3.8-live | Standby");
    try {
      await host.serviceRequest({
        method: "POST",
        path: "/control",
        body: JSON.stringify({
          action: "tool_result",
          payload: { callId, output }
        })
      });
    } catch {
    }
  }
  function updateSessionsUI(sessions) {
    activeSessions = sessions;
    elSessionCountBadge.textContent = `${sessions.length} active`;
    if (sessions.length === 0) {
      elSessionList.innerHTML = '<div class="empty-state">No active sessions running</div>';
      return;
    }
    elSessionList.innerHTML = "";
    for (const s of sessions) {
      const item = document.createElement("div");
      item.className = "session-item";
      if (s.activity === "waiting-permission") {
        item.classList.add("alert-permission");
      } else if (s.activity === "waiting-question") {
        item.classList.add("alert-question");
      }
      const meta = document.createElement("div");
      meta.className = "session-meta";
      const title = document.createElement("span");
      title.className = "session-title-text";
      title.textContent = s.title || s.id;
      const worktree = document.createElement("span");
      worktree.className = "session-worktree-text";
      worktree.textContent = s.worktree ? `worktree: ${s.worktree}` : s.directory || "root";
      const timeTag = document.createElement("span");
      timeTag.className = "session-time-text";
      timeTag.style.fontSize = "10.5px";
      timeTag.style.color = "var(--txt-muted)";
      timeTag.style.marginTop = "2px";
      const now = Date.now();
      const runningMs = s.createdAt ? Math.max(0, now - s.createdAt) : null;
      const idleMs = s.updatedAt ? Math.max(0, now - s.updatedAt) : null;
      timeTag.textContent = s.activity === "running" || s.activity === "busy" ? formatRunningSince(runningMs) : formatLastActive(idleMs);
      meta.appendChild(title);
      meta.appendChild(worktree);
      meta.appendChild(timeTag);
      const actions = document.createElement("div");
      actions.className = "session-actions";
      const pill = document.createElement("span");
      pill.className = `activity-pill ${s.activity || "idle"}`;
      pill.textContent = s.activity || "idle";
      actions.appendChild(pill);
      const btnTeleport = document.createElement("button");
      btnTeleport.className = "btn";
      btnTeleport.style.height = "22px";
      btnTeleport.style.padding = "1px 7px";
      btnTeleport.style.fontSize = "11px";
      btnTeleport.textContent = "Jump";
      btnTeleport.onclick = () => {
        void host.openSession(s.id);
      };
      actions.appendChild(btnTeleport);
      item.appendChild(meta);
      item.appendChild(actions);
      elSessionList.appendChild(item);
    }
  }
  function handleSessionsUpdate(snapshot) {
    if (!snapshot || !Array.isArray(snapshot.sessions)) return;
    const sessions = snapshot.sessions.map((s) => ({
      id: s.id,
      title: s.title || s.id,
      activity: s.activity || "unknown",
      worktree: s.worktree || null,
      directory: s.directory || null,
      createdAt: typeof s.createdAt === "number" ? s.createdAt : null,
      updatedAt: typeof s.updatedAt === "number" ? s.updatedAt : null,
      outcome: typeof s.outcome === "string" ? s.outcome : null
    }));
    updateSessionsUI(sessions);
    void host.serviceRequest({
      method: "POST",
      path: "/control",
      body: JSON.stringify({
        action: "session_snapshot",
        // The directory rides along because the panel is the only surface that
        // knows which project the user actually has open. The service falls back
        // to a configured default when no panel is attached, as on a phone.
        payload: { sessions, directory: activeProjectDirectory }
      })
    }).catch(() => {
    });
    for (const s of sessions) {
      const prevActivity = previousSessionsState.get(s.id);
      const currActivity = s.activity;
      if (currActivity !== prevActivity && prevActivity !== void 0) {
        let promptAlert = null;
        if ((prevActivity === "busy" || prevActivity === "running" || prevActivity === "retrying") && currActivity === "idle") {
          promptAlert = `[SYSTEM NOTIFICATION: The OpenChamber coding agent in session "${s.title}" (worktree "${s.worktree || "default"}") has finished working and is now idle. Summarize that the agent has completed its task, and ask the developer if they'd like to review the work, check git status, or inspect the test results.]`;
        } else if (currActivity === "waiting-question") {
          promptAlert = `[SYSTEM NOTIFICATION: The OpenChamber coding agent in session "${s.title}" (worktree "${s.worktree || "default"}") is blocked in 'waiting-question' state. Immediately call get_pending_question("${s.id}") (or get_session_details("${s.id}")), explain the question and candidate options concisely over voice, and ask the developer how to proceed before submitting their answer using answer_session_question("${s.id}", answer). Do NOT tell the developer to open OpenChamber on a desktop.]`;
        } else if (currActivity === "waiting-permission") {
          promptAlert = `[SYSTEM NOTIFICATION: The OpenChamber coding agent in session "${s.title}" (worktree "${s.worktree || "default"}") is in 'waiting-permission' state and requires permission approval. Notify the user over voice.]`;
        } else if (currActivity === "retrying") {
          promptAlert = `[SYSTEM NOTIFICATION: The OpenChamber coding agent in session "${s.title}" (worktree "${s.worktree || "default"}") encountered an error and is retrying. Notify the developer.]`;
        }
        if (promptAlert) {
          appendTranscript("tool", `[Supervisor] Alert: Agent in '${s.title}' is ${currActivity}`);
          void host.serviceRequest({
            method: "POST",
            path: "/control",
            body: JSON.stringify({
              action: "proactive_alert",
              payload: { text: promptAlert }
            })
          }).catch(() => {
          });
        }
      }
      previousSessionsState.set(s.id, currActivity);
    }
  }
  async function loadSavedSettings() {
    try {
      const savedKey = await host.storage.get("gemini_api_key");
      const savedModel = await host.storage.get("gemini_model");
      const savedVoice = await host.storage.get("gemini_voice");
      if (typeof savedKey === "string") elSettingApiKey.value = savedKey;
      elSettingModel.value = typeof savedModel === "string" ? normalizeModel(savedModel) : "models/gemini-3.8-live";
      if (typeof savedVoice === "string") elSettingVoice.value = savedVoice;
      const savedThinking = await host.storage.get("gemini_thinking_enabled");
      const savedBudget = await host.storage.get("gemini_thinking_budget");
      if (elSettingThinking) {
        elSettingThinking.checked = savedThinking === true || savedThinking === "true";
        if (elGroupThinkingBudget) {
          elGroupThinkingBudget.style.display = elSettingThinking.checked ? "block" : "none";
        }
      }
      if (elSettingThinkingBudget && savedBudget) {
        elSettingThinkingBudget.value = String(savedBudget);
      }
      try {
        const statusRes = await host.serviceRequest({ method: "GET", path: "/status" });
        const statusData = typeof statusRes.body === "string" ? JSON.parse(statusRes.body) : statusRes.body;
        const isInstalled = statusData?.taskboard?.installed !== false;
        const savedTb = await host.storage.get("taskboard_enabled");
        if (!isInstalled) {
          if (elSettingTaskboard) {
            elSettingTaskboard.checked = false;
            elSettingTaskboard.disabled = true;
          }
          if (elTaskboardHint) {
            elTaskboardHint.textContent = "GitHub Task Board extension not detected";
          }
        } else {
          if (elSettingTaskboard) {
            elSettingTaskboard.disabled = false;
            elSettingTaskboard.checked = savedTb !== void 0 ? savedTb === true || savedTb === "true" : statusData?.taskboard?.enabled !== false;
          }
          if (elTaskboardHint) {
            elTaskboardHint.textContent = "Enable voice queries for GitHub Task Board issues and to-dos";
          }
        }
      } catch {
      }
    } catch {
    }
  }
  elSettingThinking?.addEventListener("change", () => {
    if (elGroupThinkingBudget) {
      elGroupThinkingBudget.style.display = elSettingThinking.checked ? "block" : "none";
    }
  });
  async function saveSettings() {
    const apiKey = elSettingApiKey.value.trim();
    const rawModel = elSettingModel.value.trim() || "models/gemini-3.8-live";
    const model = normalizeModel(rawModel);
    elSettingModel.value = model;
    const voice = elSettingVoice.value;
    const taskboardEnabled = elSettingTaskboard ? elSettingTaskboard.checked : false;
    const thinkingEnabled = elSettingThinking ? elSettingThinking.checked : false;
    const thinkingBudget = elSettingThinkingBudget ? parseInt(elSettingThinkingBudget.value, 10) || 1024 : 1024;
    try {
      if (apiKey) await host.storage.set("gemini_api_key", apiKey);
      await host.storage.set("gemini_model", model);
      await host.storage.set("gemini_voice", voice);
      await host.storage.set("taskboard_enabled", taskboardEnabled);
      await host.storage.set("gemini_thinking_enabled", thinkingEnabled);
      await host.storage.set("gemini_thinking_budget", thinkingBudget);
      await host.serviceRequest({
        method: "POST",
        path: "/control",
        body: JSON.stringify({
          action: "config",
          payload: {
            apiKey: apiKey || void 0,
            model,
            voice,
            taskboardEnabled,
            thinkingEnabled,
            thinkingBudget
          }
        })
      });
      appendTranscript(
        "tool",
        `[Settings] Saved configuration: ${model} (${voice}, TaskBoard: ${taskboardEnabled ? "on" : "off"}, Thinking: ${thinkingEnabled ? "on" : "off"})`
      );
      updateActivity(`Model: ${model}`);
      elSettingsDrawer.classList.remove("open");
    } catch (err) {
      appendTranscript("tool", `[Error] Failed to save settings: ${err.message}`);
    }
  }
  async function toggleConnection() {
    if (isConnected) {
      isConnected = false;
      isPolling = false;
      audioRecorder?.stop();
      audioPlayer?.stopPlayback();
      voiceLinked = false;
      for (const bubble of openTurnBubbles.values()) bubble.classList.remove("streaming");
      openTurnBubbles.clear();
      if (elBtnStopAudio) elBtnStopAudio.style.display = "none";
      if (elCostBadge) elCostBadge.style.display = "none";
      updateStatus("disconnected", "Disconnected");
      elConnectLabel.textContent = "Connect";
      elBtnConnect.className = "btn btn-primary";
      elVoiceStatusText.textContent = "Disconnected";
      updateActivity("Disconnected");
      host.serviceRequest({
        method: "POST",
        path: "/control",
        body: JSON.stringify({ action: "disconnect" })
      }).catch(() => {
      });
      return;
    }
    updateStatus("connecting", "Connecting...");
    elConnectLabel.textContent = "Connecting...";
    appendTranscript("tool", "[Notice] Connecting to Gemini 3.8 Live...");
    updateActivity("Connecting to Gemini 3.8 Live...");
    const micReady = await openVoiceWindow();
    try {
      const apiKey = elSettingApiKey.value.trim() || void 0;
      const model = normalizeModel(elSettingModel.value.trim() || "models/gemini-3.8-live");
      const voice = elSettingVoice.value || void 0;
      const thinkingEnabled = elSettingThinking ? elSettingThinking.checked : false;
      const thinkingBudget = elSettingThinkingBudget ? parseInt(elSettingThinkingBudget.value, 10) || 1024 : 1024;
      const res = await host.serviceRequest({
        method: "POST",
        path: "/control",
        body: JSON.stringify({
          action: "connect",
          payload: { apiKey, model, voice, thinkingEnabled, thinkingBudget }
        })
      });
      if (res.status !== 200) {
        let errDetail = `HTTP ${res.status}`;
        try {
          if (res.body) {
            const bodyParsed = JSON.parse(res.body);
            if (bodyParsed.error) errDetail = bodyParsed.error;
          }
        } catch {
        }
        throw new Error(errDetail);
      }
      isConnected = true;
      updateStatus("live", "Connected");
      if (elCostBadge) elCostBadge.style.display = "inline-flex";
      updateCostUI(
        { totalCost: 0, formatted: { total: "$0.0000" } },
        {
          totalTokens: 0,
          inputAudioTokens: 0,
          outputAudioTokens: 0,
          inputTextTokens: 0,
          outputTextTokens: 0,
          thoughtsTokens: 0
        }
      );
      elConnectLabel.textContent = "Disconnect";
      elBtnConnect.className = "btn btn-danger";
      void startEventPolling();
      elVoiceStatusText.textContent = micReady ? "Waiting for voice window to connect..." : "Connected (output active)";
      updateActivity(`Model: ${model} | Standby`);
    } catch (err) {
      audioRecorder?.stop();
      updateStatus("error", "Connection failed");
      elConnectLabel.textContent = "Connect";
      elBtnConnect.className = "btn btn-primary";
      const errMsg = err.message || "Check API key and service status.";
      elVoiceStatusText.textContent = `Connection failed: ${errMsg}`;
      appendTranscript("tool", `[Error] Connection failed: ${errMsg}`);
      updateActivity("Connection failed");
    }
  }
  if (elBtnStopAudio) {
    elBtnStopAudio.onclick = () => {
      audioPlayer?.stopPlayback();
      elBtnStopAudio.style.display = "none";
      updateActivity("Model: gemini-3.8-live | Interrupted");
      elVoiceStatusText.textContent = "Playback stopped";
      if (isConnected) updateStatus("live", "Connected");
      appendTranscript("tool", "[Notice] Assistant audio playback stopped by user");
      void host.serviceRequest({
        method: "POST",
        path: "/control",
        body: JSON.stringify({ action: "interrupt" })
      }).catch(() => {
      });
    };
  }
  async function sendUserPrompt(text) {
    if (!text || !text.trim()) return;
    const prompt = text.trim();
    appendTranscript("user", prompt);
    updateActivity("Gemini 3.8 Live thinking...");
    visualizer?.setMode("speaking");
    try {
      const res = await host.serviceRequest({
        method: "POST",
        path: "/control",
        body: JSON.stringify({
          action: "prompt",
          payload: { text: prompt }
        })
      });
      if (res.status !== 200) {
        throw new Error(`Server returned HTTP ${res.status}`);
      }
    } catch (err) {
      appendTranscript("tool", `[Error] Failed to send prompt: ${err.message}`);
      updateActivity("Model: gemini-3.8-live | Standby");
      visualizer?.setMode("idle");
    }
  }
  if (elBtnSendCommand && elInputCommand) {
    elBtnSendCommand.onclick = () => {
      const val = elInputCommand.value;
      elInputCommand.value = "";
      void sendUserPrompt(val);
    };
    elInputCommand.onkeydown = (e) => {
      if (e.key === "Enter") {
        const val = elInputCommand.value;
        elInputCommand.value = "";
        void sendUserPrompt(val);
      }
    };
  }
  document.querySelectorAll(".quick-btn").forEach((btn) => {
    const el2 = btn;
    el2.onclick = () => {
      const prompt = el2.getAttribute("data-prompt");
      if (prompt) void sendUserPrompt(prompt);
    };
  });
  try {
    host.onResolve?.(async ({ command, args }) => {
      if (command === "voice" && args) {
        void sendUserPrompt(args);
      }
      return null;
    });
  } catch {
  }
  elBtnMute.onclick = () => {
    if (!audioRecorder) return;
    const newMuted = !audioRecorder.getIsMuted();
    audioRecorder.setMuted(newMuted);
    if (newMuted) {
      elMuteLabel.textContent = "Unmute";
      elBtnMute.classList.add("btn-danger");
      elVoiceStatusText.textContent = "Microphone muted";
      visualizer?.setMode("muted");
      updateActivity("Microphone muted");
    } else {
      elMuteLabel.textContent = "Mute";
      elBtnMute.classList.remove("btn-danger");
      elVoiceStatusText.textContent = "Listening for speech...";
      visualizer?.setMode("listening");
      updateActivity("Model: gemini-3.8-live | Standby");
    }
  };
  elBtnConnect.onclick = () => {
    void toggleConnection();
  };
  elBtnSettings.onclick = () => {
    elSettingsDrawer.classList.toggle("open");
  };
  elBtnSaveSettings.onclick = () => {
    void saveSettings();
  };
  elBtnClearTranscript.onclick = () => {
    elTranscriptBox.innerHTML = '<div class="empty-state">Transcript cleared. Voice and agent logs will appear here...</div>';
  };
  if (elBtnCopyTranscript) {
    elBtnCopyTranscript.onclick = async () => {
      const rows = elTranscriptBox.querySelectorAll(".message-row");
      const messages = [];
      for (let i = 0; i < rows.length; i++) {
        const row = rows[i];
        const bubble = row.querySelector(".message-bubble");
        const time = row.querySelector(".message-time");
        if (!bubble) continue;
        const text = bubble.textContent?.trim() || "";
        if (!text) continue;
        const timeText = time ? time.textContent?.trim() : void 0;
        const role = row.classList.contains("user") ? "user" : row.classList.contains("model") ? "model" : "tool";
        messages.push({ time: timeText, role, text });
      }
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
        } catch {
        }
      }
      if (copied) {
        elBtnCopyTranscript.textContent = "Copied!";
        setTimeout(() => {
          if (elBtnCopyTranscript) elBtnCopyTranscript.textContent = "Copy";
        }, 2e3);
        void host.toast({ kind: "success", message: "Transcript copied to clipboard!" });
      }
    };
  }
  setupAudioPipeline();
  async function initSessionTracking(targetDirectory) {
    try {
      const projectsSnapshot = await host.listProjects();
      if (projectsSnapshot.projects && projectsSnapshot.projects.length > 0) {
        const activeProject = projectsSnapshot.projects.find((p) => p.directory === targetDirectory) || projectsSnapshot.projects[0];
        if (activeProject) {
          activeProjectId = activeProject.id;
          activeProjectDirectory = activeProject.directory ?? targetDirectory ?? null;
          await host.onSessions(activeProject.id, (sessSnap) => {
            handleSessionsUpdate(sessSnap);
          });
        }
      }
    } catch (err) {
      console.warn("[ChamberVoice] Failed to subscribe to sessions:", err);
    }
  }
  host.onReady((ctx) => {
    applyHostReady(ctx, document.documentElement);
    void loadSavedSettings();
    void startEventPolling();
    void initSessionTracking(ctx.directory);
  });
  host.onSettings((settings) => {
    if (settings) {
      if (settings["model"]) elSettingModel.value = normalizeModel(settings["model"]);
      if (settings["voice"]) elSettingVoice.value = settings["voice"];
      if (settings["api-key"]) elSettingApiKey.value = settings["api-key"];
    }
  });
  updateStatus("disconnected", "Disconnected");
  updateActivity("Model: gemini-3.8-live");
})();
