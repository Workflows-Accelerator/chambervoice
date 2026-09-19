"use strict";
(() => {
  // node_modules/@openchamber/sdk/dist/api-version.js
  var OPENCHAMBER_SDK_CHANNEL = "openchamber.sdk";
  var OPENCHAMBER_SDK_API_VERSION = 1;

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

  // panel/audio-recorder.ts
  var AudioRecorder = class {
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
    async start() {
      if (this.isRecording) return;
      this.mediaStream = await navigator.mediaDevices.getUserMedia({
        audio: {
          channelCount: 1,
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true
        }
      });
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
    setMuted(muted) {
      this.isMuted = muted;
      if (muted) {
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
    constructor(canvas) {
      this.canvas = canvas;
      const context = canvas.getContext("2d");
      if (!context) {
        throw new Error("Canvas 2D context not available");
      }
      this.ctx = context;
      this.startAnimation();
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
      const width = this.canvas.width;
      const height = this.canvas.height;
      const ctx = this.ctx;
      this.volume += (this.targetVolume - this.volume) * 0.25;
      this.phase += 0.08;
      ctx.clearRect(0, 0, width, height);
      const barCount = 28;
      const gap = 4;
      const totalBarWidth = width - (barCount - 1) * gap;
      const barWidth = Math.max(2, totalBarWidth / barCount);
      const centerY = height / 2;
      let barColor = "#3b82f6";
      let glowColor = "rgba(59, 130, 246, 0.4)";
      if (this.mode === "listening") {
        barColor = "#10b981";
        glowColor = "rgba(16, 185, 129, 0.5)";
      } else if (this.mode === "speaking") {
        barColor = "#8b5cf6";
        glowColor = "rgba(139, 92, 246, 0.6)";
      } else if (this.mode === "muted") {
        barColor = "#ef4444";
        glowColor = "rgba(239, 68, 68, 0.3)";
      } else if (this.mode === "disconnected") {
        barColor = "#6b7280";
        glowColor = "rgba(107, 114, 128, 0.2)";
      }
      ctx.save();
      ctx.shadowBlur = 8;
      ctx.shadowColor = glowColor;
      for (let i = 0; i < barCount; i++) {
        const normalizedIndex = (i - barCount / 2) / (barCount / 2);
        const envelope = 1 - Math.pow(normalizedIndex, 2);
        let wave = 0.15;
        if (this.mode === "listening" || this.mode === "speaking") {
          const freq = 1.8;
          const wave1 = Math.sin(this.phase + i * 0.4 * freq);
          const wave2 = Math.cos(this.phase * 0.7 + i * 0.2);
          wave = (Math.abs(wave1) * 0.6 + Math.abs(wave2) * 0.4) * (0.2 + this.volume * 0.8);
        } else if (this.mode === "idle") {
          wave = 0.08 + Math.sin(this.phase * 0.5 + i * 0.3) * 0.04;
        } else if (this.mode === "muted") {
          wave = 0.05;
        }
        const barHeight = Math.max(4, height * envelope * wave * 0.85);
        const x = i * (barWidth + gap);
        const y = centerY - barHeight / 2;
        ctx.fillStyle = barColor;
        ctx.beginPath();
        if (typeof ctx.roundRect === "function") {
          ctx.roundRect(x, y, barWidth, barHeight, barWidth / 2);
        } else {
          ctx.rect(x, y, barWidth, barHeight);
        }
        ctx.fill();
      }
      ctx.restore();
    }
  };

  // panel/main.ts
  var host = connectHost();
  var audioRecorder = null;
  var audioPlayer = null;
  var visualizer = null;
  var isConnected = false;
  var isPolling = false;
  var directWs = null;
  var previousSessionsState = /* @__PURE__ */ new Map();
  var activeSessions = [];
  var elStatusBadge = document.getElementById("statusBadge");
  var elStatusText = document.getElementById("statusText");
  var elVoiceStatusText = document.getElementById("voiceStatusText");
  var elBtnMute = document.getElementById("btnMute");
  var elMuteIcon = document.getElementById("muteIcon");
  var elMuteLabel = document.getElementById("muteLabel");
  var elBtnConnect = document.getElementById("btnConnect");
  var elConnectLabel = document.getElementById("connectLabel");
  var elBtnSettings = document.getElementById("btnSettings");
  var elSettingsDrawer = document.getElementById("settingsDrawer");
  var elSettingApiKey = document.getElementById("settingApiKey");
  var elSettingModel = document.getElementById("settingModel");
  var elSettingVoice = document.getElementById("settingVoice");
  var elBtnSaveSettings = document.getElementById("btnSaveSettings");
  var elSessionList = document.getElementById("sessionList");
  var elSessionCountBadge = document.getElementById("sessionCountBadge");
  var elTranscriptBox = document.getElementById("transcriptBox");
  var elBtnClearTranscript = document.getElementById("btnClearTranscript");
  var elWaveCanvas = document.getElementById("waveCanvas");
  function updateStatus(status, text) {
    elStatusBadge.className = "status-badge";
    if (status === "live") {
      elStatusBadge.classList.add("live");
      visualizer?.setMode(audioRecorder?.getIsMuted() ? "muted" : "listening");
    } else if (status === "error") {
      elStatusBadge.classList.add("error");
      visualizer?.setMode("disconnected");
    } else {
      visualizer?.setMode("disconnected");
    }
    elStatusText.textContent = text;
  }
  function appendTranscript(role, text) {
    const emptyState = elTranscriptBox.querySelector(".empty-state");
    if (emptyState) {
      emptyState.remove();
    }
    const row = document.createElement("div");
    row.className = `message-row ${role}`;
    const bubble = document.createElement("div");
    bubble.className = `message-bubble ${role}`;
    bubble.textContent = text;
    const time = document.createElement("span");
    time.className = "message-time";
    const now = /* @__PURE__ */ new Date();
    time.textContent = `${now.getHours().toString().padStart(2, "0")}:${now.getMinutes().toString().padStart(2, "0")}`;
    row.appendChild(bubble);
    row.appendChild(time);
    elTranscriptBox.appendChild(row);
    elTranscriptBox.scrollTop = elTranscriptBox.scrollHeight;
  }
  function setupAudioPipeline() {
    visualizer = new AudioVisualizer(elWaveCanvas);
    audioPlayer = new AudioPlayer({
      onVolumeChange: (vol) => {
        if (audioPlayer?.getIsPlaying()) {
          visualizer?.setVolume(vol);
          visualizer?.setMode("speaking");
          elVoiceStatusText.textContent = "Gemini speaking...";
        }
      },
      onPlaybackStateChange: (isPlaying) => {
        if (!isPlaying) {
          visualizer?.setMode(audioRecorder?.getIsMuted() ? "muted" : "listening");
          elVoiceStatusText.textContent = audioRecorder?.getIsMuted() ? "Microphone muted" : "Listening to you...";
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
            elVoiceStatusText.textContent = "Hearing you...";
          } else {
            visualizer?.setMode("listening");
            elVoiceStatusText.textContent = "Listening to you...";
          }
        }
      }
    });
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
    } catch (err) {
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
      } catch (err) {
        await new Promise((r) => setTimeout(r, 500));
      }
    }
  }
  function handleServicePayload(data) {
    if (!data) return;
    if (Array.isArray(data.audioChunks)) {
      for (const chunk of data.audioChunks) {
        audioPlayer?.playPcmChunk(chunk);
      }
    }
    if (Array.isArray(data.transcripts)) {
      for (const t of data.transcripts) {
        appendTranscript(t.role, t.text);
      }
    }
    if (Array.isArray(data.toolCalls)) {
      for (const call of data.toolCalls) {
        executeToolCall(call);
      }
    }
    if (typeof data.connected === "boolean") {
      if (data.connected && !isConnected) {
        isConnected = true;
        updateStatus("live", "Live Voice");
        elConnectLabel.textContent = "Disconnect";
        elBtnConnect.className = "btn-icon btn-danger";
      } else if (!data.connected && isConnected) {
        isConnected = false;
        updateStatus("disconnected", "Disconnected");
        elConnectLabel.textContent = "Connect";
        elBtnConnect.className = "btn-icon btn-primary";
      }
    }
  }
  async function executeToolCall(call) {
    const { callId, name, args } = call;
    appendTranscript("tool", `\u2699\uFE0F Tool Call: ${name}(${JSON.stringify(args)})`);
    let output = {};
    try {
      if (name === "start_task_worktree") {
        const { branch_name, prompt, base_branch } = args;
        const startReq = {
          text: prompt,
          worktree: {
            kind: "new",
            name: branch_name,
            baseBranch: base_branch || void 0
          }
        };
        const result = await host.startSession(startReq);
        output = {
          status: "success",
          sessionId: result.sessionId,
          branch: branch_name,
          message: `Successfully created worktree '${branch_name}' and started agent session.`
        };
        appendTranscript("tool", `\u2705 Started worktree '${branch_name}' (session: ${result.sessionId})`);
      } else if (name === "list_active_sessions") {
        output = {
          sessions: activeSessions.map((s) => ({
            id: s.id,
            title: s.title,
            activity: s.activity,
            worktree: s.worktree
          }))
        };
      } else if (name === "teleport_to_session") {
        const { session_id } = args;
        await host.openSession(session_id);
        output = {
          status: "success",
          switchedTo: session_id,
          message: `Teleported user interface to session '${session_id}'.`
        };
        appendTranscript("tool", `\u{1F680} Teleported to session '${session_id}'`);
      } else if (name === "send_session_message") {
        const { session_id, text } = args;
        await host.openSession(session_id);
        await host.prompt({ text, send: true });
        output = {
          status: "success",
          sessionId: session_id,
          message: `Sent message to session '${session_id}'.`
        };
        appendTranscript("tool", `\u{1F4AC} Sent message to agent in session '${session_id}'`);
      } else if (name === "approve_permission") {
        const { session_id } = args;
        await host.openSession(session_id);
        output = {
          status: "success",
          sessionId: session_id,
          message: `Switched user directly to session '${session_id}' to confirm and approve permission.`
        };
        appendTranscript("tool", `\u2705 Teleported to session '${session_id}' for permission approval`);
      } else {
        output = { error: `Unknown tool name: ${name}` };
      }
    } catch (err) {
      output = { error: err.message || "Tool execution failed" };
      appendTranscript("tool", `\u274C Tool error: ${output.error}`);
    }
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
      worktree.textContent = s.worktree ? `\u{1F33F} ${s.worktree}` : s.directory || "root";
      meta.appendChild(title);
      meta.appendChild(worktree);
      const actions = document.createElement("div");
      actions.className = "session-actions";
      const pill = document.createElement("span");
      pill.className = `activity-pill ${s.activity || "idle"}`;
      pill.textContent = s.activity || "idle";
      actions.appendChild(pill);
      const btnTeleport = document.createElement("button");
      btnTeleport.className = "btn-icon";
      btnTeleport.style.padding = "2px 8px";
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
      directory: s.directory || null
    }));
    updateSessionsUI(sessions);
    void host.serviceRequest({
      method: "POST",
      path: "/control",
      body: JSON.stringify({
        action: "session_snapshot",
        payload: { sessions }
      })
    }).catch(() => {
    });
    for (const s of sessions) {
      const prevActivity = previousSessionsState.get(s.id);
      const currActivity = s.activity;
      if (currActivity !== prevActivity && (currActivity === "waiting-permission" || currActivity === "waiting-question")) {
        const alertType = currActivity === "waiting-permission" ? "permission approval" : "answer to a question";
        const promptAlert = `[SYSTEM NOTIFICATION: The OpenChamber coding agent in session "${s.title}" (worktree "${s.worktree || "default"}") is now in '${currActivity}' state and requires your ${alertType}. Immediately interrupt and speak out loud conversationally over audio to notify the user and ask if they want to approve or jump to the session.]`;
        appendTranscript("tool", `\u{1F6A8} Attention Alert: Agent in '${s.title}' is ${currActivity}!`);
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
      previousSessionsState.set(s.id, currActivity);
    }
  }
  async function loadSavedSettings() {
    try {
      const savedKey = await host.storage.get("gemini_api_key");
      const savedModel = await host.storage.get("gemini_model");
      const savedVoice = await host.storage.get("gemini_voice");
      if (typeof savedKey === "string") elSettingApiKey.value = savedKey;
      if (typeof savedModel === "string") elSettingModel.value = savedModel;
      if (typeof savedVoice === "string") elSettingVoice.value = savedVoice;
    } catch {
    }
  }
  async function saveSettings() {
    const apiKey = elSettingApiKey.value.trim();
    const model = elSettingModel.value.trim() || "models/gemini-3.8-flash-live";
    const voice = elSettingVoice.value;
    try {
      if (apiKey) await host.storage.set("gemini_api_key", apiKey);
      await host.storage.set("gemini_model", model);
      await host.storage.set("gemini_voice", voice);
      await host.serviceRequest({
        method: "POST",
        path: "/control",
        body: JSON.stringify({
          action: "config",
          payload: { apiKey: apiKey || void 0, model, voice }
        })
      });
      appendTranscript("tool", `\u2699\uFE0F Settings updated: ${model} (${voice})`);
      elSettingsDrawer.classList.remove("open");
    } catch (err) {
      console.error("[Settings] Error saving:", err);
    }
  }
  async function toggleConnection() {
    if (isConnected) {
      audioRecorder?.stop();
      audioPlayer?.stopPlayback();
      try {
        await host.serviceRequest({
          method: "POST",
          path: "/control",
          body: JSON.stringify({ action: "disconnect" })
        });
      } catch {
      }
      isConnected = false;
      updateStatus("disconnected", "Disconnected");
      elConnectLabel.textContent = "Connect";
      elBtnConnect.className = "btn-icon btn-primary";
      elVoiceStatusText.textContent = "Disconnected";
    } else {
      updateStatus("connecting", "Connecting...");
      elConnectLabel.textContent = "Connecting...";
      try {
        const apiKey = elSettingApiKey.value.trim() || void 0;
        const model = elSettingModel.value.trim() || void 0;
        const voice = elSettingVoice.value || void 0;
        await host.serviceRequest({
          method: "POST",
          path: "/control",
          body: JSON.stringify({
            action: "connect",
            payload: { apiKey, model, voice }
          })
        });
        await audioRecorder?.start();
        isConnected = true;
        updateStatus("live", "Live Voice");
        elConnectLabel.textContent = "Disconnect";
        elBtnConnect.className = "btn-icon btn-danger";
        elVoiceStatusText.textContent = "Listening to you...";
      } catch (err) {
        console.error("[Connect] Failed:", err);
        updateStatus("error", "Connection failed");
        elConnectLabel.textContent = "Connect";
        elBtnConnect.className = "btn-icon btn-primary";
        elVoiceStatusText.textContent = "Failed to connect. Check API key in settings.";
      }
    }
  }
  elBtnMute.onclick = () => {
    if (!audioRecorder) return;
    const newMuted = !audioRecorder.getIsMuted();
    audioRecorder.setMuted(newMuted);
    if (newMuted) {
      elMuteIcon.textContent = "\u{1F507}";
      elMuteLabel.textContent = "Unmute";
      elBtnMute.classList.add("btn-danger");
      elVoiceStatusText.textContent = "Microphone muted";
      visualizer?.setMode("muted");
    } else {
      elMuteIcon.textContent = "\u{1F3A4}";
      elMuteLabel.textContent = "Mute";
      elBtnMute.classList.remove("btn-danger");
      elVoiceStatusText.textContent = "Listening to you...";
      visualizer?.setMode("listening");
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
    elTranscriptBox.innerHTML = '<div class="empty-state">Transcript cleared. Say something to start again...</div>';
  };
  setupAudioPipeline();
  async function initSessionTracking(targetDirectory) {
    try {
      const projectsSnapshot = await host.listProjects();
      if (projectsSnapshot.projects && projectsSnapshot.projects.length > 0) {
        const activeProject = projectsSnapshot.projects.find((p) => p.directory === targetDirectory) || projectsSnapshot.projects[0];
        if (activeProject) {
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
    console.log("[ChamberVoice] Host ready context received:", ctx.surface);
    void loadSavedSettings();
    void startEventPolling();
    void initSessionTracking(ctx.directory);
  });
  host.onSettings((settings) => {
    if (settings) {
      if (settings["model"]) elSettingModel.value = settings["model"];
      if (settings["voice"]) elSettingVoice.value = settings["voice"];
      if (settings["api-key"]) elSettingApiKey.value = settings["api-key"];
    }
  });
  updateStatus("disconnected", "Disconnected");
})();
