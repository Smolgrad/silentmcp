// SilentMCP — AI Browser Bridge (MV3 Service Worker)
// 100% Chrome Web Store compliant: zero eval/new Function, zero remote code, 100% localhost Native Messaging.

const DEFAULT_HOST = "dev.silentmcp.bridge";
const ALARM_NAME = "silentmcp-keepalive";
const UPDATE_ALARM_NAME = "silentmcp-autoupdate";
const VERSION = "1.5.0";

const UPLOAD_TTL_MS = 60_000;
const UPLOAD_MAX_TOTAL_BYTES = 100 * 1024 * 1024;
const uploadSessions = new Map();

function sweepUploadSessions() {
  const now = Date.now();
  for (const [id, sess] of uploadSessions.entries()) {
    if (now - sess.updatedAt > UPLOAD_TTL_MS) {
      uploadSessions.delete(id);
    }
  }
}

function getUploadTotalBytes() {
  let total = 0;
  for (const sess of uploadSessions.values()) total += sess.totalBytes;
  return total;
}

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
  sweepUploadSessions();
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
            const isUnique = (cand) => {
              if (!cand) return false;
              try { return document.querySelectorAll(cand).length === 1; } catch { return false; }
            };
            if (el.id) {
              const idSel = "#" + CSS.escape(el.id);
              if (isUnique(idSel)) return idSel;
            }
            const tid = el.getAttribute("data-testid") || el.getAttribute("data-test-id");
            if (tid) {
              const tidAttr = el.getAttribute("data-testid") ? "data-testid" : "data-test-id";
              const tidSel = `[${tidAttr}="${CSS.escape(tid)}"]`;
              if (isUnique(tidSel)) return tidSel;
            }
            const nm = el.getAttribute("name");
            if (nm && ["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName)) {
              const nmSel = `${el.tagName.toLowerCase()}[name="${CSS.escape(nm)}"]`;
              if (isUnique(nmSel)) return nmSel;
            }
            const tag = el.tagName.toLowerCase();
            const role = el.getAttribute("role") || "";
            const ariaLabel = (el.getAttribute("aria-label") || "").trim();
            const isCe = !!el.isContentEditable || el.getAttribute("contenteditable") === "true";
            const inDialog = !!(el.closest && el.closest('[role="dialog"]'));
            const semCands = [];
            if (role && isCe) semCands.push(`[role="${CSS.escape(role)}"][contenteditable="true"]`);
            if (tag === "input" && (el.getAttribute("type") || "").toLowerCase() === "file") {
              const acc = (el.getAttribute("accept") || "").trim();
              if (acc) semCands.push(`input[type="file"][accept="${CSS.escape(acc)}"]`);
              semCands.push('input[type="file"]');
            }
            if (ariaLabel && ariaLabel.length <= 80) {
              const rolePart = role ? `[role="${CSS.escape(role)}"]` : "";
              semCands.push(`${tag}${rolePart}[aria-label="${CSS.escape(ariaLabel)}"]`);
              if (isCe) semCands.push(`[contenteditable="true"][aria-label="${CSS.escape(ariaLabel)}"]`);
            }
            if (role) semCands.push(`[role="${CSS.escape(role)}"]`);
            if (isCe) semCands.push('[contenteditable="true"]');
            for (const c of semCands) {
              if (inDialog && isUnique(`[role="dialog"] ${c}`)) return `[role="dialog"] ${c}`;
              if (isUnique(c)) return c;
            }
            if (inDialog && semCands.length) return `[role="dialog"] ${semCands[0]}`;
            const parts = [];
            let cur = el;
            while (cur && cur.nodeType === 1 && parts.length < 6) {
              let seg = cur.tagName.toLowerCase();
              if (cur.id) { parts.unshift("#" + CSS.escape(cur.id)); break; }
              if (cur.getAttribute && cur.getAttribute("role") === "dialog") {
                parts.unshift('[role="dialog"]');
                break;
              }
              const curTid = cur.getAttribute && (cur.getAttribute("data-testid") || cur.getAttribute("data-test-id"));
              if (curTid) {
                const aName = cur.getAttribute("data-testid") ? "data-testid" : "data-test-id";
                parts.unshift(`[${aName}="${CSS.escape(curTid)}"]`);
                break;
              }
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
          const q = 'a[href], button, input, textarea, select, [role="button"], [role="link"], [role="tab"], [role="checkbox"], [role="switch"], [role="menuitem"], [role="menuitemradio"], [role="menuitemcheckbox"], [role="option"], tp-yt-paper-item, ytd-menu-service-item-renderer, [contenteditable="true"]';
          for (const el of queryAllDeep(document, q)) {
            if (interactive.length >= limitItems) break;
            const isFileInput = el.tagName === "INPUT" && (el.getAttribute("type") || "").toLowerCase() === "file";
            const visible = isVis(el);
            if (!visible && !isFileInput) continue;
            const text = (el.innerText || el.value || el.getAttribute("aria-label") || el.getAttribute("placeholder") || el.getAttribute("title") || "").trim().replace(/\s+/g, " ").slice(0, 100);
            const item = { idx: interactive.length, tag: el.tagName.toLowerCase(), selector: cssPath(el) };
            if (el.getAttribute("type")) item.type = el.getAttribute("type");
            if (el.getAttribute("role")) item.role = el.getAttribute("role");
            if (el.disabled || el.getAttribute("aria-disabled") === "true") item.disabled = true;
            if (el.isContentEditable) item.contentEditable = true;
            if (isFileInput) {
              if (!visible) item.hiddenFileInput = true;
              const accept = el.getAttribute("accept");
              if (accept) item.accept = accept;
              if (el.multiple || el.hasAttribute?.("multiple")) item.multiple = true;
            }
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
          const queryAllDeep = (root, selector, out = [], depth = 0) => {
            if (!root || depth > 5) return out;
            try {
              for (const node of root.querySelectorAll(selector)) out.push(node);
            } catch {}
            const all = root.querySelectorAll ? root.querySelectorAll("*") : [];
            for (const node of all) {
              if (node.shadowRoot) queryAllDeep(node.shadowRoot, selector, out, depth + 1);
            }
            return out;
          };
          let el = null;
          if (sel) {
            let list = Array.from(document.querySelectorAll(sel));
            if (!list.length) list = queryAllDeep(document, sel);
            el = list[idx] || null;
          } else {
            const low = txt.toLowerCase();
            const q = 'a, button, input[type="submit"], input[type="button"], [role="button"], [role="link"], [role="tab"], [role="menuitem"], [role="menuitemradio"], [role="menuitemcheckbox"], [role="option"], tp-yt-paper-item, ytd-menu-service-item-renderer, label';
            const matchText = (nodes) => nodes
              .filter((e) => {
                const r = e.getBoundingClientRect();
                return r.width > 2 && r.height > 2 && (e.innerText || e.value || e.getAttribute("aria-label") || "").trim().toLowerCase().includes(low);
              })
              .sort((a, b) => (a.innerText || "").length - (b.innerText || "").length);
            let cands = matchText(Array.from(document.querySelectorAll(q)));
            if (!cands.length) cands = matchText(queryAllDeep(document, q));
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
      const typingMode = ["auto", "paste", "chars"].includes(String(params.typingMode || "auto").toLowerCase())
        ? String(params.typingMode || "auto").toLowerCase()
        : "auto";
      const index = Math.max(0, Number(params.index || 0));
      if (!selector) throw new Error("Missing selector");
      await logAction("fill", selector);
      const [{ result }] = await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        args: [selector, value, submit, clear, submitKey, typingMode, index],
        func: async (sel, val, doSubmit, doClear, subKey, tMode = "auto", idx = 0) => {
          const settle = (ms = 45) => new Promise((r) => setTimeout(r, ms));
          const queryAllDeep = (root, selector, out = [], depth = 0) => {
            if (!root || depth > 5) return out;
            try {
              for (const node of root.querySelectorAll(selector)) out.push(node);
            } catch {}
            const all = root.querySelectorAll ? root.querySelectorAll("*") : [];
            for (const node of all) {
              if (node.shadowRoot) queryAllDeep(node.shadowRoot, selector, out, depth + 1);
            }
            return out;
          };
          let list = [];
          try { list = Array.from(document.querySelectorAll(sel)); } catch {}
          if (!list.length) list = queryAllDeep(document, sel);
          const el = list[idx] || null;
          if (!el) return { ok: false, error: "Element not found" };
          el.scrollIntoView?.({ behavior: "instant", block: "center" });
          el.focus?.();
          try { el.dispatchEvent(new FocusEvent("focusin", { bubbles: true })); } catch {}
          try { el.dispatchEvent(new FocusEvent("focus", { bubbles: false })); } catch {}

          const readEditableText = () => String(el.innerText || el.textContent || "").replace(/\r\n/g, "\n");
          const isEditable = !!el.isContentEditable || el.getAttribute?.("contenteditable") === "true" || el.getAttribute?.("contenteditable") === "";
          let method = "value_setter";

          if (isEditable) {
            const getAnchorNode = () => {
              const deep = el.querySelector?.("p, span[data-lexical-text], div");
              return deep || el.firstChild || el;
            };
            const selectAll = () => {
              const selObj = window.getSelection?.();
              if (!selObj || !document.createRange) return;
              const range = document.createRange();
              range.selectNodeContents(getAnchorNode());
              selObj.removeAllRanges();
              selObj.addRange(range);
            };
            const collapseEnd = () => {
              const selObj = window.getSelection?.();
              if (!selObj || !document.createRange) return;
              const range = document.createRange();
              range.selectNodeContents(getAnchorNode());
              range.collapse(false);
              selObj.removeAllRanges();
              selObj.addRange(range);
            };

            if (doClear) {
              selectAll();
              try {
                document.execCommand?.("delete", false, null);
              } catch {}
              await settle(25);
            } else {
              collapseEnd();
            }

            let inserted = false;
            const textMatched = () => {
              const cur = readEditableText();
              return val === "" || cur.includes(val.slice(0, Math.min(20, val.length)));
            };

            // Optional chars mode: character-by-character beforeinput (with execCommand fallback only if char didn't land)
            if (tMode === "chars") {
              let allOk = true;
              for (const ch of val) {
                const beforeLen = readEditableText().length;
                try {
                  el.dispatchEvent(new InputEvent("beforeinput", { bubbles: true, cancelable: true, inputType: "insertText", data: ch }));
                } catch {}
                await settle(10);
                if (readEditableText().length <= beforeLen) {
                  let okCh = false;
                  try {
                    if (typeof document.execCommand === "function") {
                      okCh = document.execCommand("insertText", false, ch);
                    }
                  } catch {}
                  if (!okCh) allOk = false;
                }
              }
              await settle(40);
              if (allOk && textMatched()) {
                inserted = true;
                method = "chars";
              }
            }

            // Tier 1a: Async beforeinput('insertText') — Lexical (Threads/IG/FB) commits asynchronously!
            // Always settle & check textMatched() BEFORE trying execCommand/paste so text is NEVER duplicated 4x.
            if (!inserted && tMode !== "paste") {
              try {
                el.dispatchEvent(new InputEvent("beforeinput", { bubbles: true, cancelable: true, inputType: "insertText", data: val }));
              } catch {}
              await settle(45);
              if (textMatched()) {
                inserted = true;
                method = "beforeinput";
              }
            }

            // Tier 1b: execCommand('insertText') — Angular/ProseMirror/Slate/Google Flow native path (ONLY if Tier 1a didn't commit)
            if (!inserted && tMode !== "paste") {
              try {
                if (typeof document.execCommand === "function") {
                  const okExec = document.execCommand("insertText", false, val);
                  await settle(45);
                  if (okExec && textMatched()) {
                    inserted = true;
                    method = "execCommand";
                  }
                }
              } catch {}
            }

            // Tier 2a: Lexical background-tab path — Selection inside deepest <p> + beforeinput(insertFromPaste, dataTransfer)
            if (!inserted) {
              try {
                if (typeof DataTransfer === "function" && typeof InputEvent === "function") {
                  collapseEnd();
                  const dt = new DataTransfer();
                  dt.setData("text/plain", val);
                  el.dispatchEvent(new InputEvent("beforeinput", {
                    bubbles: true,
                    cancelable: true,
                    inputType: "insertFromPaste",
                    data: val,
                    dataTransfer: dt,
                  }));
                  await settle(45);
                  if (textMatched()) {
                    inserted = true;
                    method = "beforeinput_paste";
                  }
                }
              } catch {}
            }

            // Tier 2b: synthetic ClipboardEvent('paste') with DataTransfer (Selection anchored inside <p>)
            if (!inserted) {
              try {
                if (typeof DataTransfer === "function" && typeof ClipboardEvent === "function") {
                  collapseEnd();
                  const dt = new DataTransfer();
                  dt.setData("text/plain", val);
                  const pasteEv = new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: dt });
                  el.dispatchEvent(pasteEv);
                  await settle(45);
                  if (textMatched()) {
                    inserted = true;
                    method = "paste";
                  }
                }
              } catch {}
            }

            // Tier 3: direct textContent fallback + full input/change/keyup chain + settle to catch async rollback
            if (!inserted) {
              el.textContent = doClear ? val : readEditableText() + val;
              method = "textContent";
              try {
                el.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: val }));
              } catch {
                el.dispatchEvent(new Event("input", { bubbles: true }));
              }
              el.dispatchEvent(new Event("change", { bubbles: true }));
              try {
                el.dispatchEvent(new KeyboardEvent("keyup", { key: "Unidentified", bubbles: true }));
              } catch {}
              await settle(45);
            } else if (method === "execCommand" || method === "chars") {
              try {
                el.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: val }));
              } catch {
                el.dispatchEvent(new Event("input", { bubbles: true }));
              }
              el.dispatchEvent(new Event("change", { bubbles: true }));
            } else {
              el.dispatchEvent(new Event("change", { bubbles: true }));
            }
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

          const actualLength = isEditable ? readEditableText().trim().length : String(el.value || "").length;
          if (isEditable && val.trim().length > 5 && actualLength < 3) {
            return {
              ok: false,
              error: `Editable editor reverted text (actualLength=${actualLength} for length=${val.length})`,
              tag: el.tagName.toLowerCase(),
              contentEditable: true,
              method,
              length: val.length,
              actualLength,
            };
          }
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
      const repeat = Math.min(Math.max(1, Number(params.repeat || 1)), 20);
      await logAction("press_key", repeat > 1 ? `${key} x${repeat}` : key);
      const [{ result }] = await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        args: [key, selector, ctrlKey, metaKey, shiftKey, altKey, repeat],
        func: async (k, sel, ctrl, meta, shift, alt, times) => {
          const queryAllDeep = (root, selectorStr, out = [], depth = 0) => {
            if (!root || depth > 5) return out;
            try {
              for (const node of root.querySelectorAll(selectorStr)) out.push(node);
            } catch {}
            const all = root.querySelectorAll ? root.querySelectorAll("*") : [];
            for (const node of all) {
              if (node.shadowRoot) queryAllDeep(node.shadowRoot, selectorStr, out, depth + 1);
            }
            return out;
          };
          const el = sel
            ? (document.querySelector(sel) || queryAllDeep(document, sel)[0] || null)
            : (document.activeElement || document.body);
          if (!el) return { ok: false, error: "Target element not found" };
          el.focus?.();
          const codeMap = {
            Enter: "Enter", Escape: "Escape", Tab: "Tab", Backspace: "Backspace",
            Delete: "Delete", Space: "Space", " ": "Space",
            ArrowDown: "ArrowDown", ArrowUp: "ArrowUp", ArrowLeft: "ArrowLeft", ArrowRight: "ArrowRight",
            Home: "Home", End: "End", PageUp: "PageUp", PageDown: "PageDown",
          };
          const keyCodeMap = {
            Enter: 13, Escape: 27, Tab: 9, Backspace: 8, Delete: 46, " ": 32, Space: 32,
            ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40,
            Home: 36, End: 35, PageUp: 33, PageDown: 34,
          };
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
          for (let i = 0; i < times; i += 1) {
            el.dispatchEvent(new KeyboardEvent("keydown", opts));
            if (k === "Enter" || k.length === 1) el.dispatchEvent(new KeyboardEvent("keypress", opts));
            el.dispatchEvent(new KeyboardEvent("keyup", opts));
            if (i + 1 < times) await new Promise((r) => setTimeout(r, 25));
          }
          return { ok: true, key: k, repeat: times, tag: (el.tagName || "").toLowerCase() };
        },
      });
      if (!result?.ok) throw new Error(result?.error || "press_key failed");
      return reply(result);
    }

    case "select_option": {
      const tab = await resolveTab(params.tabId);
      const selector = String(params.selector || "");
      const value = params.value !== undefined && params.value !== null ? String(params.value) : null;
      const label = params.label !== undefined && params.label !== null
        ? String(params.label)
        : (params.text !== undefined && params.text !== null ? String(params.text) : null);
      const timeoutMs = Math.min(Math.max(200, Number(params.timeoutMs || 1500)), 5000);
      if (!selector || (value === null && label === null)) throw new Error("Provide selector and value or label");
      await logAction("select_option", selector);
      const [{ result }] = await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        args: [selector, value, label, timeoutMs],
        func: async (sel, val, lbl, waitMs) => {
          const queryAllDeep = (root, selectorStr, out = [], depth = 0) => {
            if (!root || depth > 5) return out;
            try {
              for (const node of root.querySelectorAll(selectorStr)) out.push(node);
            } catch {}
            const all = root.querySelectorAll ? root.querySelectorAll("*") : [];
            for (const node of all) {
              if (node.shadowRoot) queryAllDeep(node.shadowRoot, selectorStr, out, depth + 1);
            }
            return out;
          };
          const el = document.querySelector(sel) || queryAllDeep(document, sel)[0] || null;
          if (!el) return { ok: false, error: "Select element not found" };

          // Mode 1: Native <select>
          if (el.tagName === "SELECT") {
            const opts = Array.from(el.options || []);
            const needle = lbl !== null ? lbl.trim().toLowerCase() : null;
            let target = opts.find((o) =>
              val !== null ? o.value === val : o.text.trim().toLowerCase() === needle
            );
            if (!target && needle) {
              target = opts.find((o) => o.text.trim().toLowerCase().includes(needle));
            }
            if (!target) return { ok: false, error: "Option not found" };
            el.value = target.value;
            el.dispatchEvent(new Event("input", { bubbles: true }));
            el.dispatchEvent(new Event("change", { bubbles: true }));
            return { ok: true, mode: "native_select", value: target.value, label: target.text.trim() };
          }

          // Mode 2: Custom SPA / Portal dropdown ([role="combobox"], input autocomplete, custom button)
          el.scrollIntoView?.({ behavior: "instant", block: "center" });
          el.focus?.();
          try {
            el.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, cancelable: true }));
            el.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
            el.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, cancelable: true }));
            el.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, cancelable: true }));
          } catch {}
          el.click?.();

          const optionQuery = '[role="listbox"] [role="option"], [role="option"], [role="menu"] [role="menuitem"], [role="menuitemradio"], tp-yt-paper-item, ytd-menu-service-item-renderer, li[data-value]';
          const needle = (lbl !== null ? lbl : val || "").trim().toLowerCase();
          const findPortalOption = () => {
            const nodes = queryAllDeep(document, optionQuery);
            const readTxt = (n) => (n.innerText || n.textContent || n.getAttribute?.("aria-label") || "").trim();
            let hit = nodes.find((n) => {
              const dv = (n.getAttribute?.("data-value") || n.getAttribute?.("value") || "").trim().toLowerCase();
              const tx = readTxt(n).toLowerCase();
              return (val !== null && dv === val.trim().toLowerCase()) || tx === needle;
            });
            if (!hit && needle) {
              hit = nodes.find((n) => readTxt(n).toLowerCase().includes(needle));
            }
            return hit || null;
          };

          const started = Date.now();
          let optEl = findPortalOption();
          while (!optEl && Date.now() - started < waitMs) {
            await new Promise((r) => setTimeout(r, 60));
            optEl = findPortalOption();
          }
          if (!optEl) return { ok: false, error: "Portal option not found" };

          optEl.scrollIntoView?.({ behavior: "instant", block: "center" });
          try {
            optEl.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, cancelable: true }));
            optEl.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
            optEl.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, cancelable: true }));
            optEl.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, cancelable: true }));
          } catch {}
          optEl.click?.();
          return {
            ok: true,
            mode: "portal_dropdown",
            value: optEl.getAttribute?.("data-value") || optEl.getAttribute?.("value") || "",
            label: (optEl.innerText || optEl.textContent || "").trim().slice(0, 120),
          };
        },
      });
      if (!result?.ok) throw new Error(result?.error || "select_option failed");
      return reply(result);
    }

    case "read_links": {
      const tab = await resolveTab(params.tabId);
      const hrefIncludes = params.hrefIncludes ? String(params.hrefIncludes).toLowerCase() : "";
      const textIncludes = params.textIncludes ? String(params.textIncludes).toLowerCase() : "";
      const limit = Math.min(Math.max(1, Number(params.limit || 150)), 400);
      await logAction("read_links", hrefIncludes || textIncludes || tab.url || "");
      const [{ result }] = await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        args: [hrefIncludes, textIncludes, limit],
        func: (hrefSub, textSub, maxLinks) => {
          const queryAllDeep = (root, selectorStr, out = [], depth = 0) => {
            if (!root || depth > 5) return out;
            try {
              for (const node of root.querySelectorAll(selectorStr)) out.push(node);
            } catch {}
            const all = root.querySelectorAll ? root.querySelectorAll("*") : [];
            for (const node of all) {
              if (node.shadowRoot) queryAllDeep(node.shadowRoot, selectorStr, out, depth + 1);
            }
            return out;
          };
          const seen = new Set();
          const links = [];
          const nodes = queryAllDeep(document, 'a[href], [role="link"][href], [data-href]');
          for (const el of nodes) {
            if (links.length >= maxLinks) break;
            const rawHref = el.href || el.getAttribute?.("href") || el.getAttribute?.("data-href") || "";
            if (!rawHref || rawHref.startsWith("javascript:")) continue;
            const text = (el.innerText || el.textContent || el.getAttribute?.("aria-label") || el.getAttribute?.("title") || "").trim().replace(/\s+/g, " ").slice(0, 140);
            if (hrefSub && !rawHref.toLowerCase().includes(hrefSub)) continue;
            if (textSub && !text.toLowerCase().includes(textSub)) continue;
            const key = `${rawHref}|${text}`;
            if (seen.has(key)) continue;
            seen.add(key);
            links.push({ href: rawHref.slice(0, 500), text });
          }
          return { url: location.href, count: links.length, links };
        },
      });
      return reply(result);
    }

    case "read_table": {
      const tab = await resolveTab(params.tabId);
      const selector = params.selector ? String(params.selector) : "";
      const limit = Math.min(Math.max(1, Number(params.limit || 100)), 300);
      await logAction("read_table", selector || tab.url || "");
      const [{ result }] = await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        args: [selector, limit],
        func: (sel, maxRows) => {
          const queryAllDeep = (root, selectorStr, out = [], depth = 0) => {
            if (!root || depth > 5) return out;
            try {
              for (const node of root.querySelectorAll(selectorStr)) out.push(node);
            } catch {}
            const all = root.querySelectorAll ? root.querySelectorAll("*") : [];
            for (const node of all) {
              if (node.shadowRoot) queryAllDeep(node.shadowRoot, selectorStr, out, depth + 1);
            }
            return out;
          };
          const tableQ = sel || 'table, [role="table"], [role="grid"]';
          const tables = queryAllDeep(document, tableQ);
          if (!tables.length) return { ok: false, error: "Table or grid not found", tablesCount: 0, headers: [], rows: [] };
          const tbl = tables[0];
          const isNative = tbl.tagName === "TABLE";
          const headerNodes = isNative
            ? Array.from(tbl.querySelectorAll("thead th, tr:first-child th"))
            : Array.from(tbl.querySelectorAll('[role="columnheader"]'));
          const headers = headerNodes.map((h) => (h.innerText || h.textContent || "").trim().replace(/\s+/g, " ").slice(0, 80));

          const rowNodes = isNative
            ? Array.from(tbl.querySelectorAll("tbody tr, tr")).filter((tr) => tr.querySelectorAll("td").length > 0)
            : Array.from(tbl.querySelectorAll('[role="row"]')).filter((r) => r.querySelectorAll('[role="cell"], [role="gridcell"]').length > 0);

          const rows = [];
          for (const r of rowNodes.slice(0, maxRows)) {
            const cellNodes = isNative
              ? Array.from(r.querySelectorAll("td"))
              : Array.from(r.querySelectorAll('[role="cell"], [role="gridcell"]'));
            const cells = cellNodes.map((c) => (c.innerText || c.textContent || "").trim().replace(/\s+/g, " ").slice(0, 200));
            const rowLinks = Array.from(r.querySelectorAll("a[href]"))
              .map((a) => ({ href: (a.href || a.getAttribute("href") || "").slice(0, 400), text: (a.innerText || a.textContent || "").trim().slice(0, 100) }))
              .filter((x) => x.href && !x.href.startsWith("javascript:"));
            rows.push(rowLinks.length ? { cells, links: rowLinks } : { cells });
          }
          return { ok: true, url: location.href, tablesCount: tables.length, headers, rowCount: rows.length, rows };
        },
      });
      if (result && result.ok === false) throw new Error(result.error || "read_table failed");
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
          const queryAllDeep = (root, selector, out = [], depth = 0) => {
            if (!root || depth > 5) return out;
            try {
              for (const node of root.querySelectorAll(selector)) out.push(node);
            } catch {}
            const all = root.querySelectorAll ? root.querySelectorAll("*") : [];
            for (const node of all) {
              if (node.shadowRoot) queryAllDeep(node.shadowRoot, selector, out, depth + 1);
            }
            return out;
          };
          let el = null;
          if (sel) {
            let list = Array.from(document.querySelectorAll(sel));
            if (!list.length) list = queryAllDeep(document, sel);
            el = list[idx] || null;
          } else {
            const low = txt.toLowerCase();
            const q = 'a, button, [role="button"], [role="link"], [role="menuitem"], [role="tab"], li, div';
            const matchText = (nodes) => nodes
              .filter((e) => {
                const r = e.getBoundingClientRect();
                return r.width > 2 && r.height > 2 && (e.innerText || e.getAttribute("aria-label") || "").trim().toLowerCase().includes(low);
              })
              .sort((a, b) => (a.innerText || "").length - (b.innerText || "").length);
            let cands = matchText(Array.from(document.querySelectorAll(q)));
            if (!cands.length) cands = matchText(queryAllDeep(document, q));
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
          const queryAllDeep = (root, selector, out = [], depth = 0) => {
            if (!root || depth > 5) return out;
            try {
              for (const node of root.querySelectorAll(selector)) out.push(node);
            } catch {}
            const all = root.querySelectorAll ? root.querySelectorAll("*") : [];
            for (const node of all) {
              if (node.shadowRoot) queryAllDeep(node.shadowRoot, selector, out, depth + 1);
            }
            return out;
          };
          if (sel) {
            const el = document.querySelector(sel) || queryAllDeep(document, sel)[0] || null;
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
      const urlIncludes = params.urlIncludes ? String(params.urlIncludes) : "";
      const gone = Boolean(params.gone);
      const visibleOnly = Boolean(params.visible);
      const timeoutMs = Math.min(Number(params.timeoutMs || 15000), 45000);
      if (!selector && !text && !urlIncludes) throw new Error("Provide selector, text, or urlIncludes");
      await logAction("wait_for", `${gone ? "gone:" : ""}${selector || text || urlIncludes}`);
      const [{ result }] = await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        args: [selector, text, urlIncludes, timeoutMs, gone, visibleOnly],
        func: (sel, txt, urlSub, timeout, waitGone, requireVis) => {
          return new Promise((resolve) => {
          const queryAllDeep = (root, selectorStr, out = [], depth = 0) => {
            if (!root || depth > 5) return out;
            try {
              for (const node of root.querySelectorAll(selectorStr)) out.push(node);
            } catch {}
            const all = root.querySelectorAll ? root.querySelectorAll("*") : [];
            for (const node of all) {
              if (node.shadowRoot) queryAllDeep(node.shadowRoot, selectorStr, out, depth + 1);
            }
            return out;
          };
          const isVis = (el) => {
            if (!el) return false;
            try {
              const st = getComputedStyle(el);
              if (st.display === "none" || st.visibility === "hidden" || st.opacity === "0") return false;
              const r = el.getBoundingClientRect();
              return r.width > 1 && r.height > 1;
            } catch {
              return true;
            }
          };
          const isPresent = () => {
            if (urlSub && !String(location.href || "").includes(urlSub)) return false;
            if (sel) {
              const found = queryAllDeep(document, sel);
              const okSel = requireVis ? found.some(isVis) : found.length > 0;
              if (!okSel) return false;
            }
            if (txt && !(document.body?.innerText || "").includes(txt)) return false;
            return true;
          };
          const check = () => {
            const present = isPresent();
            if (waitGone ? !present : present) {
              return { found: !waitGone, gone: waitGone, matched: sel || txt || urlSub, url: location.href };
            }
            return null;
          };
          const hit = check();
          if (hit) return resolve({ ...hit, elapsedMs: 0 });
          const started = Date.now();
          const iv = setInterval(() => {
            const h = check();
            if (h) { clearInterval(iv); resolve({ ...h, elapsedMs: Date.now() - started }); }
            else if (Date.now() - started >= timeout) { clearInterval(iv); resolve({ found: false, gone: false, timeout: true, url: location.href, elapsedMs: Date.now() - started }); }
          }, 200);
          });
        },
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

    case "upload_begin": {
      sweepUploadSessions();
      const uploadId = String(params.uploadId || "").trim();
      const files = Array.isArray(params.files) ? params.files : [];
      if (!uploadId) throw new Error("Missing uploadId");
      if (!files.length) throw new Error("Missing files metadata");
      const totalBytes = files.reduce((sum, f) => sum + Math.max(0, Number(f.size || 0)), 0);
      if (getUploadTotalBytes() + totalBytes > UPLOAD_MAX_TOTAL_BYTES) {
        throw new Error("Upload session memory cap exceeded (100 MB)");
      }
      uploadSessions.set(uploadId, {
        uploadId,
        createdAt: Date.now(),
        updatedAt: Date.now(),
        totalBytes,
        files: files.map((f) => ({
          name: String(f.name || "file"),
          mimeType: String(f.mimeType || "application/octet-stream"),
          size: Math.max(0, Number(f.size || 0)),
          expectedChunks: Math.max(0, Number(f.chunks || 0)),
          chunks: new Array(Math.max(0, Number(f.chunks || 0))),
        })),
      });
      return reply({ uploadId, files: files.length, totalBytes });
    }

    case "upload_chunk": {
      sweepUploadSessions();
      const uploadId = String(params.uploadId || "").trim();
      const sess = uploadSessions.get(uploadId);
      if (!sess) throw new Error("Upload session not found or expired");
      const fileIdx = Number(params.fileIdx);
      const chunkIdx = Number(params.chunkIdx);
      const b64 = params.b64;
      if (!Number.isInteger(fileIdx) || fileIdx < 0 || fileIdx >= sess.files.length) {
        throw new Error("Invalid fileIdx");
      }
      const fileEntry = sess.files[fileIdx];
      if (!Number.isInteger(chunkIdx) || chunkIdx < 0 || chunkIdx >= fileEntry.expectedChunks) {
        throw new Error("Invalid chunkIdx");
      }
      if (typeof b64 !== "string") throw new Error("Invalid chunk payload");
      fileEntry.chunks[chunkIdx] = b64;
      sess.updatedAt = Date.now();
      return reply({ uploadId, fileIdx, chunkIdx });
    }

    case "upload_abort": {
      const uploadId = String(params.uploadId || "").trim();
      const aborted = uploadSessions.delete(uploadId);
      return reply({ uploadId, aborted });
    }

    case "upload_commit": {
      sweepUploadSessions();
      const uploadId = String(params.uploadId || "").trim();
      const sess = uploadSessions.get(uploadId);
      if (!sess) throw new Error("Upload session not found or expired");
      try {
        for (let fi = 0; fi < sess.files.length; fi++) {
          const f = sess.files[fi];
          for (let ci = 0; ci < f.expectedChunks; ci++) {
            if (typeof f.chunks[ci] !== "string") {
              throw new Error(`Missing chunk ${ci} for file ${f.name}`);
            }
          }
        }
        const tab = await resolveTab(params.tabId);
        const selector = String(params.selector || 'input[type="file"]');
        const index = Number(params.index || 0);
        const dispatchDrop = !!params.dispatchDrop;
        await logAction("upload_file", `${sess.files.map((f) => f.name).join(", ")} -> ${selector}`);
        const payloadFiles = sess.files.map((f) => ({
          name: f.name,
          mimeType: f.mimeType,
          size: f.size,
          chunks: f.chunks,
        }));
        const [{ result }] = await chrome.scripting.executeScript({
          target: { tabId: tab.id },
          args: [selector, index, dispatchDrop, payloadFiles],
          func: (sel, idx, forceDrop, filesData) => {
            const queryAllDeep = (root, selectorStr, out = [], depth = 0) => {
              if (!root || depth > 5) return out;
              try {
                for (const node of root.querySelectorAll(selectorStr)) out.push(node);
              } catch {}
              const all = root.querySelectorAll ? root.querySelectorAll("*") : [];
              for (const node of all) {
                if (node.shadowRoot) queryAllDeep(node.shadowRoot, selectorStr, out, depth + 1);
              }
              return out;
            };
            let matches = [];
            try {
              matches = Array.from(document.querySelectorAll(sel));
            } catch {}
            if (!matches.length) matches = queryAllDeep(document, sel);
            const target = matches[idx] || null;
            if (!target) return { ok: false, error: "Upload target element not found" };

            const decodeChunks = (b64Chunks) => {
              const parts = [];
              let total = 0;
              for (const b64 of b64Chunks) {
                const bin = atob(b64);
                const arr = new Uint8Array(bin.length);
                for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
                parts.push(arr);
                total += arr.length;
              }
              const out = new Uint8Array(total);
              let offset = 0;
              for (const p of parts) {
                out.set(p, offset);
                offset += p.length;
              }
              return out;
            };

            const dt = new DataTransfer();
            const createdFiles = [];
            for (const f of filesData) {
              const bytes = decodeChunks(f.chunks || []);
              const file = new File([bytes], f.name, {
                type: f.mimeType || "application/octet-stream",
                lastModified: Date.now(),
              });
              dt.items.add(file);
              createdFiles.push({ name: file.name, size: file.size, type: file.type });
            }

            const isFileInput =
              target.tagName === "INPUT" &&
              (target.type || target.getAttribute?.("type") || "").toLowerCase() === "file";
            let usedDrop = false;

            if (isFileInput) {
              target.files = dt.files;
              target.dispatchEvent(new Event("input", { bubbles: true }));
              target.dispatchEvent(new Event("change", { bubbles: true }));
            }

            if (forceDrop || !isFileInput) {
              usedDrop = true;
              for (const evType of ["dragenter", "dragover", "drop"]) {
                const ev = new DragEvent(evType, {
                  bubbles: true,
                  cancelable: true,
                  dataTransfer: dt,
                });
                target.dispatchEvent(ev);
              }
            }

            return {
              ok: true,
              count: createdFiles.length,
              files: createdFiles,
              targetTag: (target.tagName || "").toLowerCase(),
              usedDrop,
            };
          },
        });
        if (!result?.ok) throw new Error(result?.error || "upload_commit failed");
        return reply(result);
      } finally {
        uploadSessions.delete(uploadId);
      }
    }

    default:
      throw new Error("Unknown action: " + action);
  }
}

ensureKeepalive();
connectNative();
