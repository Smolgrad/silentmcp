// SilentMCP — AI Browser Bridge (MV3 Service Worker)
// 100% Chrome Web Store compliant: zero eval/new Function, zero remote code, 100% localhost Native Messaging.

const DEFAULT_HOST = "dev.silentmcp.bridge";
const ALARM_NAME = "silentmcp-keepalive";
const UPDATE_ALARM_NAME = "silentmcp-autoupdate";
const VERSION = "1.3.0";

let port = null;
let reconnectTimer = null;
let reconnectDelayMs = 1500;

async function getConfig() {
  const { enabled = true, hostName = DEFAULT_HOST, blockedDomains = [], licenseTier = "free" } =
    await chrome.storage.local.get(["enabled", "hostName", "blockedDomains", "licenseTier"]);
  return { enabled, hostName, blockedDomains, licenseTier };
}

async function setStatus(patch) {
  const cur = await chrome.storage.session.get(["connected", "lastError", "lastConnectAt", "requestCount", "recentActions"]);
  const next = {
    connected: false,
    lastError: "",
    lastConnectAt: 0,
    requestCount: 0,
    recentActions: [],
    ...cur,
    ...patch,
  };
  await chrome.storage.session.set(next);
  try {
    chrome.action.setBadgeText({ text: next.connected ? "ON" : "OFF" });
    chrome.action.setBadgeBackgroundColor({ color: next.connected ? "#10b981" : "#64748b" });
  } catch {}
  return next;
}

async function logAction(action, detail = "") {
  const { requestCount = 0, recentActions = [] } = await chrome.storage.session.get(["requestCount", "recentActions"]);
  const entry = { ts: Date.now(), action, detail: String(detail).slice(0, 80) };
  const updated = [entry, ...recentActions].slice(0, 12);
  await chrome.storage.session.set({ requestCount: requestCount + 1, recentActions: updated });
}

function sendToHost(payload) {
  if (!port) return false;
  try {
    port.postMessage(payload);
    return true;
  } catch {
    return false;
  }
}

async function connectNative() {
  const cfg = await getConfig();
  if (!cfg.enabled) {
    disconnectNative("Paused by user");
    return;
  }
  if (port) return;
  try {
    port = chrome.runtime.connectNative(cfg.hostName || DEFAULT_HOST);
    reconnectDelayMs = 1500;
    await setStatus({ connected: true, lastError: "", lastConnectAt: Date.now() });

    port.onMessage.addListener((msg) => {
      handleHostMessage(msg).catch((err) => {
        if (msg && msg.id) {
          sendToHost({ id: msg.id, ok: false, error: String(err && err.message ? err.message : err) });
        }
      });
    });

    port.onDisconnect.addListener(() => {
      const errMsg = chrome.runtime.lastError ? chrome.runtime.lastError.message : "Host disconnected";
      port = null;
      setStatus({ connected: false, lastError: errMsg });
      scheduleReconnect();
    });

    sendToHost({
      type: "hello",
      version: VERSION,
      extensionId: chrome.runtime.id,
      ts: Date.now(),
    });
  } catch (e) {
    port = null;
    await setStatus({ connected: false, lastError: String(e && e.message ? e.message : e) });
    scheduleReconnect();
  }
}

function disconnectNative(reason = "Disconnected") {
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  if (port) {
    try { port.disconnect(); } catch {}
    port = null;
  }
  setStatus({ connected: false, lastError: reason });
}

function scheduleReconnect() {
  if (reconnectTimer) return;
  const delay = reconnectDelayMs;
  reconnectDelayMs = Math.min(reconnectDelayMs * 1.5, 15000);
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    connectNative();
  }, delay);
}

function ensureKeepalive() {
  chrome.alarms.create(ALARM_NAME, { periodInMinutes: 0.4 });
  chrome.alarms.create(UPDATE_ALARM_NAME, { periodInMinutes: 60 });
}

function triggerUpdateCheck(autoReload = true) {
  return new Promise((resolve) => {
    try {
      chrome.runtime.requestUpdateCheck((status, details) => {
        const err = chrome.runtime.lastError?.message || null;
        if (status === "update_available" && autoReload) {
          setTimeout(() => chrome.runtime.reload(), 300);
        }
        resolve({ status: status || "unknown", version: details?.version || null, error: err });
      });
    } catch (e) {
      resolve({ status: "error", version: null, error: String(e?.message || e) });
    }
  });
}

chrome.runtime.onStartup.addListener(() => { ensureKeepalive(); connectNative(); });
chrome.runtime.onInstalled.addListener(() => { ensureKeepalive(); connectNative(); });
chrome.runtime.onUpdateAvailable.addListener((details) => {
  try {
    sendToHost({ type: "update_available", currentVersion: VERSION, nextVersion: details?.version || null, ts: Date.now() });
  } catch {}
  setTimeout(() => chrome.runtime.reload(), 150);
});

chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name === UPDATE_ALARM_NAME) {
    await triggerUpdateCheck(true);
    return;
  }
  if (alarm.name !== ALARM_NAME) return;
  const cfg = await getConfig();
  if (!cfg.enabled) return;
  if (!port) connectNative();
  else sendToHost({ type: "heartbeat", ts: Date.now() });
});

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  (async () => {
    if (msg?.type === "get_state") {
      const cfg = await getConfig();
      const st = await chrome.storage.session.get(["connected", "lastError", "lastConnectAt", "requestCount", "recentActions"]);
      sendResponse({ ok: true, version: VERSION, extensionId: chrome.runtime.id, config: cfg, status: st });
      return;
    }
    if (msg?.type === "set_enabled") {
      await chrome.storage.local.set({ enabled: !!msg.enabled });
      if (msg.enabled) await connectNative();
      else disconnectNative("Paused by user");
      sendResponse({ ok: true });
      return;
    }
    if (msg?.type === "save_settings") {
      const patch = {};
      if (typeof msg.hostName === "string" && msg.hostName.trim()) patch.hostName = msg.hostName.trim();
      if (Array.isArray(msg.blockedDomains)) patch.blockedDomains = msg.blockedDomains;
      await chrome.storage.local.set(patch);
      disconnectNative("Reconnecting with new settings");
      await connectNative();
      sendResponse({ ok: true });
      return;
    }
    if (msg?.type === "reconnect") {
      disconnectNative("Manual reconnect");
      reconnectDelayMs = 1000;
      await connectNative();
      sendResponse({ ok: true });
      return;
    }
    sendResponse({ ok: false, error: "unknown_message" });
  })();
  return true;
});

function assertSafeNavUrl(url) {
  const clean = String(url || "").trim();
  if (/^\s*(javascript|vbscript|data):/i.test(clean)) {
    throw new Error("Blocked unsafe URL protocol");
  }
  return clean;
}

async function assertUrlAllowed(url) {
  const { blockedDomains } = await getConfig();
  if (!blockedDomains.length || !url) return;
  try {
    const host = new URL(url).hostname.toLowerCase();
    for (const d of blockedDomains) {
      const clean = String(d).trim().toLowerCase();
      if (clean && (host === clean || host.endsWith("." + clean))) {
        throw new Error(`Domain blocked by user settings: ${host}`);
      }
    }
  } catch (e) {
    if (String(e.message).startsWith("Domain blocked")) throw e;
  }
}

async function resolveTab(tabId) {
  let tab = null;
  if (typeof tabId === "number" && tabId > 0) {
    tab = await chrome.tabs.get(tabId);
  } else {
    const active = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    tab = active[0] || (await chrome.tabs.query({}))[0];
  }
  if (!tab || !tab.id) throw new Error("No open tab available");
  await assertUrlAllowed(tab.url || "");
  return tab;
}

function waitForTabComplete(tabId, timeoutMs = 20000) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (s) => {
      if (done) return;
      done = true;
      chrome.tabs.onUpdated.removeListener(onUpd);
      clearTimeout(timer);
      resolve(s);
    };
    const onUpd = (id, info) => { if (id === tabId && info.status === "complete") finish("complete"); };
    chrome.tabs.onUpdated.addListener(onUpd);
    const timer = setTimeout(() => finish("timeout"), timeoutMs);
    chrome.tabs.get(tabId).then((t) => { if (t?.status === "complete") finish("complete"); }).catch(() => finish("error"));
  });
}

async function handleHostMessage(msg) {
  if (!msg || !msg.id) return;
  const cfg = await getConfig();
  if (!cfg.enabled) {
    return sendToHost({ id: msg.id, ok: false, error: "SilentMCP is paused by user" });
  }
  const { id, action, params = {} } = msg;
  const reply = (data) => sendToHost({ id, ok: true, data });

  switch (action) {
    case "ping": {
      const tabs = await chrome.tabs.query({});
      return reply({ pong: true, version: VERSION, tabs: tabs.length, ts: Date.now() });
    }

    case "check_update": {
      await logAction("check_update");
      const updateRes = await triggerUpdateCheck(params.autoReload !== false);
      return reply({ currentVersion: VERSION, ...updateRes });
    }

    case "list_tabs": {
      await logAction("list_tabs");
      const tabs = await chrome.tabs.query({});
      return reply({
        count: tabs.length,
        tabs: tabs.map((t) => ({
          id: t.id, windowId: t.windowId, index: t.index,
          title: t.title || "", url: t.url || "",
          active: !!t.active, pinned: !!t.pinned, status: t.status || "",
        })),
      });
    }

    case "open_tab": {
      const url = assertSafeNavUrl(params.url || "about:blank");
      await assertUrlAllowed(url);
      await logAction("open_tab", url);
      const tab = await chrome.tabs.create({ url, active: params.active === true });
      if (params.wait !== false && url !== "about:blank") {
        await waitForTabComplete(tab.id, Number(params.timeoutMs || 20000));
      }
      const fresh = await chrome.tabs.get(tab.id);
      return reply({ id: fresh.id, windowId: fresh.windowId, title: fresh.title || "", url: fresh.url || "", status: fresh.status || "" });
    }

    case "navigate_tab": {
      const tab = await resolveTab(params.tabId);
      const url = assertSafeNavUrl(params.url || "");
      if (!url) throw new Error("Missing url");
      await assertUrlAllowed(url);
      await logAction("navigate_tab", url);
      await chrome.tabs.update(tab.id, { url });
      if (params.wait !== false) await waitForTabComplete(tab.id, Number(params.timeoutMs || 20000));
      const fresh = await chrome.tabs.get(tab.id);
      return reply({ id: fresh.id, title: fresh.title || "", url: fresh.url || "", status: fresh.status || "" });
    }

    case "reload_tab": {
      const tab = await resolveTab(params.tabId);
      await logAction("reload_tab", tab.url || "");
      await chrome.tabs.reload(tab.id, { bypassCache: !!params.bypassCache });
      if (params.wait !== false) await waitForTabComplete(tab.id, Number(params.timeoutMs || 20000));
      const fresh = await chrome.tabs.get(tab.id);
      return reply({ id: fresh.id, title: fresh.title || "", url: fresh.url || "" });
    }

    case "activate_tab": {
      const tab = await resolveTab(params.tabId);
      await logAction("activate_tab", tab.title || "");
      await chrome.tabs.update(tab.id, { active: true });
      await chrome.windows.update(tab.windowId, { focused: true });
      return reply({ id: tab.id, windowId: tab.windowId, title: tab.title || "", url: tab.url || "" });
    }

    case "close_tab": {
      const tab = await resolveTab(params.tabId);
      if (tab.pinned && !params.force) throw new Error("Pinned tab protected");
      await logAction("close_tab", tab.url || "");
      await chrome.tabs.remove(tab.id);
      return reply({ closed: tab.id, url: tab.url || "" });
    }

    case "read_page": {
      const tab = await resolveTab(params.tabId);
      await logAction("read_page", tab.url || "");
      const maxChars = Math.min(Number(params.maxChars || 12000), 60000);
      const maxInteractive = Math.min(Number(params.maxInteractive || 120), 300);
      const [{ result }] = await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        args: [maxChars, maxInteractive],
        func: (limitChars, limitItems) => {
          const isVis = (el) => {
            const st = getComputedStyle(el);
            if (st.display === "none" || st.visibility === "hidden" || st.opacity === "0") return false;
            const r = el.getBoundingClientRect();
            return r.width > 1 && r.height > 1;
          };
          const cssPath = (el) => {
            if (el.id) return "#" + CSS.escape(el.id);
            const tid = el.getAttribute("data-testid") || el.getAttribute("data-test-id");
            if (tid) return `[data-testid="${CSS.escape(tid)}"]`;
            const nm = el.getAttribute("name");
            if (nm && ["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName)) return `${el.tagName.toLowerCase()}[name="${CSS.escape(nm)}"]`;
            const parts = [];
            let cur = el;
            while (cur && cur.nodeType === 1 && parts.length < 5) {
              let seg = cur.tagName.toLowerCase();
              if (cur.id) { parts.unshift("#" + CSS.escape(cur.id)); break; }
              const sib = cur.parentElement ? Array.from(cur.parentElement.children).filter((c) => c.tagName === cur.tagName) : [];
              if (sib.length > 1) seg += `:nth-of-type(${sib.indexOf(cur) + 1})`;
              parts.unshift(seg);
              cur = cur.parentElement;
            }
            return parts.join(" > ");
          };
          const queryAllDeep = (root, selector, out = [], depth = 0) => {
            if (!root || depth > 5) return out;
            try {
              for (const el of root.querySelectorAll(selector)) out.push(el);
            } catch {}
            const all = root.querySelectorAll ? root.querySelectorAll("*") : [];
            for (const el of all) {
              if (el.shadowRoot) queryAllDeep(el.shadowRoot, selector, out, depth + 1);
            }
            return out;
          };
          const interactive = [];
          const q = 'a[href], button, input, textarea, select, [role="button"], [role="link"], [role="tab"], [role="checkbox"], [role="switch"], [contenteditable="true"]';
          for (const el of queryAllDeep(document, q)) {
            if (interactive.length >= limitItems) break;
            if (!isVis(el)) continue;
            const text = (el.innerText || el.value || el.getAttribute("aria-label") || el.getAttribute("placeholder") || el.getAttribute("title") || "").trim().replace(/\s+/g, " ").slice(0, 100);
            const item = { idx: interactive.length, tag: el.tagName.toLowerCase(), selector: cssPath(el) };
            if (el.getAttribute("type")) item.type = el.getAttribute("type");
            if (el.getAttribute("role")) item.role = el.getAttribute("role");
            if (el.disabled || el.getAttribute("aria-disabled") === "true") item.disabled = true;
            if (el.isContentEditable) item.contentEditable = true;
            if (text) item.text = text;
            if (el.tagName === "A" && el.href) item.href = el.href.slice(0, 200);
            interactive.push(item);
          }
          const raw = (document.body ? document.body.innerText : "").replace(/\n{3,}/g, "\n\n").trim();
          return { url: location.href, title: document.title, textLength: raw.length, text: raw.slice(0, limitChars), interactiveCount: interactive.length, interactive };
        },
      });
      return reply(result);
    }

    case "extract": {
      const tab = await resolveTab(params.tabId);
      const selector = String(params.selector || "body");
      const attr = params.attribute ? String(params.attribute) : "";
      const limit = Math.min(Number(params.limit || 50), 200);
      await logAction("extract", selector);
      const [{ result }] = await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        args: [selector, attr, limit],
        func: (sel, attrName, maxItems) => {
          const list = Array.from(document.querySelectorAll(sel)).slice(0, maxItems);
          return {
            count: list.length,
            items: list.map((el) => ({
              tag: el.tagName.toLowerCase(),
              text: (el.innerText || el.textContent || "").trim().slice(0, 2000),
              value: attrName ? el.getAttribute(attrName) : (el.value ?? null),
            })),
          };
        },
      });
      return reply(result);
    }

    case "click": {
      const tab = await resolveTab(params.tabId);
      const selector = params.selector ? String(params.selector) : "";
      const textMatch = params.text ? String(params.text) : "";
      const index = Number(params.index || 0);
      if (!selector && !textMatch) throw new Error("Provide selector or text");
      await logAction("click", selector || textMatch);
      const [{ result }] = await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        args: [selector, textMatch, index],
        func: (sel, txt, idx) => {
          let el = null;
          if (sel) {
            el = document.querySelectorAll(sel)[idx] || null;
          } else {
            const low = txt.toLowerCase();
            const cands = Array.from(document.querySelectorAll('a, button, input[type="submit"], input[type="button"], [role="button"], [role="link"], [role="tab"], label'))
              .filter((e) => {
                const r = e.getBoundingClientRect();
                return r.width > 2 && r.height > 2 && (e.innerText || e.value || e.getAttribute("aria-label") || "").trim().toLowerCase().includes(low);
              })
              .sort((a, b) => (a.innerText || "").length - (b.innerText || "").length);
            el = cands[idx] || null;
          }
          if (!el) return { ok: false, error: "Element not found" };
          el.scrollIntoView({ behavior: "instant", block: "center" });
          const rect = el.getBoundingClientRect ? el.getBoundingClientRect() : { left: 0, top: 0, width: 0, height: 0 };
          const cx = Math.round(rect.left + rect.width / 2);
          const cy = Math.round(rect.top + rect.height / 2);
          const evOpts = { bubbles: true, cancelable: true, view: window, clientX: cx, clientY: cy, button: 0 };
          try { el.dispatchEvent(new PointerEvent("pointerdown", { ...evOpts, pointerId: 1, pointerType: "mouse", isPrimary: true })); } catch {}
          try { el.dispatchEvent(new MouseEvent("mousedown", evOpts)); } catch {}
          el.focus?.();
          try { el.dispatchEvent(new PointerEvent("pointerup", { ...evOpts, pointerId: 1, pointerType: "mouse", isPrimary: true })); } catch {}
          try { el.dispatchEvent(new MouseEvent("mouseup", evOpts)); } catch {}
          el.click();
          return { ok: true, tag: el.tagName.toLowerCase(), text: (el.innerText || el.value || el.getAttribute("aria-label") || "").trim().slice(0, 120) };
        },
      });
      if (!result?.ok) throw new Error(result?.error || "Click failed");
      return reply(result);
    }

    case "fill": {
      const tab = await resolveTab(params.tabId);
      const selector = String(params.selector || "");
      const value = String(params.value ?? "");
      const submit = !!params.submit;
      const clear = params.clear !== false;
      const submitKey = String(params.submitKey || "enter").toLowerCase();
      if (!selector) throw new Error("Missing selector");
      await logAction("fill", selector);
      const [{ result }] = await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        args: [selector, value, submit, clear, submitKey],
        func: (sel, val, doSubmit, doClear, subKey) => {
          const el = document.querySelector(sel);
          if (!el) return { ok: false, error: "Element not found" };
          el.scrollIntoView?.({ behavior: "instant", block: "center" });
          el.focus?.();

          const readEditableText = () => String(el.innerText ?? el.textContent ?? "").replace(/\r\n/g, "\n");
          const isEditable = !!el.isContentEditable || el.getAttribute?.("contenteditable") === "true" || el.getAttribute?.("contenteditable") === "";
          let method = "value_setter";

          if (isEditable) {
            const selectAll = () => {
              const selObj = window.getSelection?.();
              if (!selObj || !document.createRange) return;
              const range = document.createRange();
              range.selectNodeContents(el);
              selObj.removeAllRanges();
              selObj.addRange(range);
            };
            const collapseEnd = () => {
              const selObj = window.getSelection?.();
              if (!selObj || !document.createRange) return;
              const range = document.createRange();
              range.selectNodeContents(el);
              range.collapse(false);
              selObj.removeAllRanges();
              selObj.addRange(range);
            };

            if (doClear) {
              selectAll();
              try {
                document.execCommand?.("delete", false, null);
              } catch {}
            } else {
              collapseEnd();
            }

            // Tier 1: beforeinput + execCommand('insertText') — Angular/ProseMirror/Slate/Lexical/Google Flow native path
            let inserted = false;
            try {
              el.dispatchEvent(new InputEvent("beforeinput", { bubbles: true, cancelable: true, inputType: "insertText", data: val }));
            } catch {}
            try {
              if (typeof document.execCommand === "function") {
                const okExec = document.execCommand("insertText", false, val);
                const cur = readEditableText();
                if (okExec && (val === "" || cur.includes(val.slice(0, Math.min(20, val.length))))) {
                  inserted = true;
                  method = "execCommand";
                }
              }
            } catch {}

            // Tier 2: synthetic ClipboardEvent('paste') with DataTransfer
            if (!inserted) {
              try {
                if (typeof DataTransfer === "function" && typeof ClipboardEvent === "function") {
                  const dt = new DataTransfer();
                  dt.setData("text/plain", val);
                  const pasteEv = new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: dt });
                  el.dispatchEvent(pasteEv);
                  const cur = readEditableText();
                  if (val === "" || cur.includes(val.slice(0, Math.min(20, val.length)))) {
                    inserted = true;
                    method = "paste";
                  }
                }
              } catch {}
            }

            // Tier 3: direct textContent fallback + full input/change/keyup chain
            if (!inserted) {
              el.textContent = doClear ? val : readEditableText() + val;
              method = "textContent";
            }

            try {
              el.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: val }));
            } catch {
              el.dispatchEvent(new Event("input", { bubbles: true }));
            }
            el.dispatchEvent(new Event("change", { bubbles: true }));
            try {
              el.dispatchEvent(new KeyboardEvent("keyup", { key: "Unidentified", bubbles: true }));
            } catch {}
          } else {
            const proto = el.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
            const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
            const nextVal = doClear ? val : String(el.value || "") + val;
            if (setter) setter.call(el, nextVal);
            else el.value = nextVal;
            try {
              el.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: val }));
            } catch {
              el.dispatchEvent(new Event("input", { bubbles: true }));
            }
            el.dispatchEvent(new Event("change", { bubbles: true }));
          }

          if (doSubmit) {
            if (!isEditable && el.form) {
              el.form.requestSubmit ? el.form.requestSubmit() : el.form.submit();
            } else {
              const keyOpts = {
                key: "Enter",
                code: "Enter",
                keyCode: 13,
                which: 13,
                bubbles: true,
                cancelable: true,
                ctrlKey: subKey === "ctrl+enter",
                metaKey: subKey === "meta+enter",
              };
              el.dispatchEvent(new KeyboardEvent("keydown", keyOpts));
              el.dispatchEvent(new KeyboardEvent("keypress", keyOpts));
              el.dispatchEvent(new KeyboardEvent("keyup", keyOpts));
            }
          }

          const actualLength = isEditable ? readEditableText().length : String(el.value || "").length;
          return { ok: true, tag: el.tagName.toLowerCase(), contentEditable: isEditable, method, length: val.length, actualLength };
        },
      });
      if (!result?.ok) throw new Error(result?.error || "Fill failed");
      return reply(result);
    }

    case "press_key": {
      const tab = await resolveTab(params.tabId);
      const key = String(params.key || "Enter");
      const selector = params.selector ? String(params.selector) : "";
      const ctrlKey = !!params.ctrlKey;
      const metaKey = !!params.metaKey;
      const shiftKey = !!params.shiftKey;
      const altKey = !!params.altKey;
      await logAction("press_key", key);
      const [{ result }] = await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        args: [key, selector, ctrlKey, metaKey, shiftKey, altKey],
        func: (k, sel, ctrl, meta, shift, alt) => {
          const el = sel ? document.querySelector(sel) : (document.activeElement || document.body);
          if (!el) return { ok: false, error: "Target element not found" };
          el.focus?.();
          const codeMap = { Enter: "Enter", Escape: "Escape", Tab: "Tab", Backspace: "Backspace", Space: "Space", " ": "Space" };
          const keyCodeMap = { Enter: 13, Escape: 27, Tab: 9, Backspace: 8, " ": 32, ArrowDown: 40, ArrowUp: 38, ArrowLeft: 37, ArrowRight: 39 };
          const opts = {
            key: k,
            code: codeMap[k] || k,
            keyCode: keyCodeMap[k] || 0,
            which: keyCodeMap[k] || 0,
            bubbles: true,
            cancelable: true,
            ctrlKey: ctrl,
            metaKey: meta,
            shiftKey: shift,
            altKey: alt,
          };
          el.dispatchEvent(new KeyboardEvent("keydown", opts));
          if (k === "Enter" || k.length === 1) el.dispatchEvent(new KeyboardEvent("keypress", opts));
          el.dispatchEvent(new KeyboardEvent("keyup", opts));
          return { ok: true, key: k, tag: (el.tagName || "").toLowerCase() };
        },
      });
      if (!result?.ok) throw new Error(result?.error || "press_key failed");
      return reply(result);
    }

    case "select_option": {
      const tab = await resolveTab(params.tabId);
      const selector = String(params.selector || "");
      const value = params.value !== undefined ? String(params.value) : null;
      const label = params.label !== undefined ? String(params.label) : null;
      if (!selector || (value === null && label === null)) throw new Error("Provide selector and value or label");
      await logAction("select_option", selector);
      const [{ result }] = await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        args: [selector, value, label],
        func: (sel, val, lbl) => {
          const el = document.querySelector(sel);
          if (!el || el.tagName !== "SELECT") return { ok: false, error: "Select element not found" };
          const opts = Array.from(el.options || []);
          const target = opts.find((o) => (val !== null ? o.value === val : o.text.trim().toLowerCase() === lbl.trim().toLowerCase()));
          if (!target) return { ok: false, error: "Option not found" };
          el.value = target.value;
          el.dispatchEvent(new Event("input", { bubbles: true }));
          el.dispatchEvent(new Event("change", { bubbles: true }));
          return { ok: true, value: target.value, label: target.text.trim() };
        },
      });
      if (!result?.ok) throw new Error(result?.error || "select_option failed");
      return reply(result);
    }

    case "get_meta": {
      const tab = await resolveTab(params.tabId);
      await logAction("get_meta", tab.url || "");
      const [{ result }] = await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        func: () => {
          const canonical = document.querySelector('link[rel="canonical"]')?.getAttribute("href") || "";
          const description = document.querySelector('meta[name="description"]')?.getAttribute("content") || "";
          const robots = document.querySelector('meta[name="robots"]')?.getAttribute("content") || "";
          const h1 = Array.from(document.querySelectorAll("h1")).map((e) => (e.innerText || "").trim().slice(0, 120));
          const hreflang = Array.from(document.querySelectorAll('link[rel="alternate"][hreflang]')).map((e) => ({
            lang: e.getAttribute("hreflang") || "",
            href: e.getAttribute("href") || "",
          }));
          const jsonLdCount = document.querySelectorAll('script[type="application/ld+json"]').length;
          return { url: location.href, title: document.title, description, robots, canonical, h1, hreflang, jsonLdCount };
        },
      });
      return reply(result);
    }

    case "hover": {
      const tab = await resolveTab(params.tabId);
      const selector = params.selector ? String(params.selector) : "";
      const textMatch = params.text ? String(params.text) : "";
      const index = Number(params.index || 0);
      if (!selector && !textMatch) throw new Error("Provide selector or text");
      await logAction("hover", selector || textMatch);
      const [{ result }] = await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        args: [selector, textMatch, index],
        func: (sel, txt, idx) => {
          let el = null;
          if (sel) {
            el = document.querySelectorAll(sel)[idx] || null;
          } else {
            const low = txt.toLowerCase();
            const cands = Array.from(document.querySelectorAll('a, button, [role="button"], [role="link"], [role="menuitem"], [role="tab"], li, div'))
              .filter((e) => {
                const r = e.getBoundingClientRect();
                return r.width > 2 && r.height > 2 && (e.innerText || e.getAttribute("aria-label") || "").trim().toLowerCase().includes(low);
              })
              .sort((a, b) => (a.innerText || "").length - (b.innerText || "").length);
            el = cands[idx] || null;
          }
          if (!el) return { ok: false, error: "Element not found" };
          el.scrollIntoView?.({ behavior: "instant", block: "center" });
          const rect = el.getBoundingClientRect ? el.getBoundingClientRect() : { left: 0, top: 0, width: 0, height: 0 };
          const cx = Math.round(rect.left + rect.width / 2);
          const cy = Math.round(rect.top + rect.height / 2);
          const evOpts = { bubbles: true, cancelable: true, view: window, clientX: cx, clientY: cy };
          try { el.dispatchEvent(new PointerEvent("pointerover", { ...evOpts, pointerId: 1, pointerType: "mouse", isPrimary: true })); } catch {}
          try { el.dispatchEvent(new PointerEvent("pointerenter", { ...evOpts, bubbles: false, pointerId: 1, pointerType: "mouse", isPrimary: true })); } catch {}
          try { el.dispatchEvent(new MouseEvent("mouseover", evOpts)); } catch {}
          try { el.dispatchEvent(new MouseEvent("mouseenter", { ...evOpts, bubbles: false })); } catch {}
          try { el.dispatchEvent(new MouseEvent("mousemove", evOpts)); } catch {}
          return { ok: true, tag: el.tagName.toLowerCase(), text: (el.innerText || el.getAttribute("aria-label") || "").trim().slice(0, 120) };
        },
      });
      if (!result?.ok) throw new Error(result?.error || "Hover failed");
      return reply(result);
    }

    case "scroll": {
      const tab = await resolveTab(params.tabId);
      const y = Number(params.y ?? 600);
      const mode = String(params.mode || "by");
      const selector = params.selector ? String(params.selector) : "";
      await logAction("scroll", selector || mode);
      const [{ result }] = await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        args: [y, mode, selector],
        func: (dy, m, sel) => {
          if (sel) {
            const el = document.querySelector(sel);
            if (!el) return { ok: false, error: "Element not found" };
            el.scrollIntoView({ behavior: "instant", block: "center" });
            return { ok: true, scrolledTo: sel, scrollY: window.scrollY, scrollHeight: document.body.scrollHeight };
          }
          if (m === "top") window.scrollTo(0, 0);
          else if (m === "bottom") window.scrollTo(0, document.body.scrollHeight);
          else if (m === "to") window.scrollTo(0, dy);
          else window.scrollBy(0, dy);
          return { ok: true, scrollY: window.scrollY, scrollHeight: document.body.scrollHeight };
        },
      });
      if (result && result.ok === false) throw new Error(result.error || "Scroll failed");
      return reply(result);
    }

    case "wait_for": {
      const tab = await resolveTab(params.tabId);
      const selector = params.selector ? String(params.selector) : "";
      const text = params.text ? String(params.text) : "";
      const gone = Boolean(params.gone);
      const timeoutMs = Math.min(Number(params.timeoutMs || 15000), 45000);
      if (!selector && !text) throw new Error("Provide selector or text");
      await logAction("wait_for", `${gone ? "gone:" : ""}${selector || text}`);
      const [{ result }] = await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        args: [selector, text, timeoutMs, gone],
        func: (sel, txt, timeout, waitGone) => new Promise((resolve) => {
          const isPresent = () => {
            if (sel && document.querySelector(sel)) return true;
            if (txt && (document.body?.innerText || "").includes(txt)) return true;
            return false;
          };
          const check = () => {
            const present = isPresent();
            if (waitGone ? !present : present) return { found: !waitGone, gone: waitGone, matched: sel || txt };
            return null;
          };
          const hit = check();
          if (hit) return resolve({ ...hit, elapsedMs: 0 });
          const started = Date.now();
          const iv = setInterval(() => {
            const h = check();
            if (h) { clearInterval(iv); resolve({ ...h, elapsedMs: Date.now() - started }); }
            else if (Date.now() - started >= timeout) { clearInterval(iv); resolve({ found: false, gone: false, timeout: true, elapsedMs: Date.now() - started }); }
          }, 250);
        }),
      });
      return reply(result);
    }

    case "capture_tab": {
      const tab = await resolveTab(params.tabId);
      await logAction("capture_tab", tab.title || "");
      if (!tab.active) {
        await chrome.tabs.update(tab.id, { active: true });
        await new Promise((r) => setTimeout(r, 150));
      }
      const format = params.format === "png" ? "png" : "jpeg";
      const quality = Math.min(Math.max(Number(params.quality || 82), 20), 100);
      const dataUrl = await chrome.tabs.captureVisibleTab(tab.windowId, { format, quality });
      return reply({ tabId: tab.id, format, dataUrl });
    }

    default:
      throw new Error("Unknown action: " + action);
  }
}

ensureKeepalive();
connectNative();
