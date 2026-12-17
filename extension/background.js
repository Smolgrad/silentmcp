// SilentMCP — AI Browser Bridge (MV3 Service Worker)
// 100% Chrome Web Store compliant: zero eval/new Function, zero remote code, 100% localhost Native Messaging.

const DEFAULT_HOST = "dev.silentmcp.bridge";
const ALARM_NAME = "silentmcp-keepalive";
const VERSION = "1.0.0";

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
}

chrome.runtime.onStartup.addListener(() => { ensureKeepalive(); connectNative(); });
chrome.runtime.onInstalled.addListener(() => { ensureKeepalive(); connectNative(); });

chrome.alarms.onAlarm.addListener(async (alarm) => {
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
      const url = String(params.url || "about:blank");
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
      const url = String(params.url || "");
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
          const interactive = [];
          const q = 'a[href], button, input, textarea, select, [role="button"], [role="link"], [role="tab"], [role="checkbox"], [role="switch"], [contenteditable="true"]';
          for (const el of document.querySelectorAll(q)) {
            if (interactive.length >= limitItems) break;
            if (!isVis(el)) continue;
            const text = (el.innerText || el.value || el.getAttribute("aria-label") || el.getAttribute("placeholder") || el.getAttribute("title") || "").trim().replace(/\s+/g, " ").slice(0, 100);
            const item = { idx: interactive.length, tag: el.tagName.toLowerCase(), selector: cssPath(el) };
            if (el.getAttribute("type")) item.type = el.getAttribute("type");
            if (el.getAttribute("role")) item.role = el.getAttribute("role");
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
          el.focus?.();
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
      if (!selector) throw new Error("Missing selector");
      await logAction("fill", selector);
      const [{ result }] = await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        args: [selector, value, submit],
        func: (sel, val, doSubmit) => {
          const el = document.querySelector(sel);
          if (!el) return { ok: false, error: "Element not found" };
          el.scrollIntoView({ behavior: "instant", block: "center" });
          el.focus?.();
          if (el.isContentEditable) {
            el.textContent = val;
            el.dispatchEvent(new InputEvent("input", { bubbles: true, data: val }));
          } else {
            const proto = el.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
            const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
            if (setter) setter.call(el, val);
            else el.value = val;
            el.dispatchEvent(new Event("input", { bubbles: true }));
            el.dispatchEvent(new Event("change", { bubbles: true }));
          }
          if (doSubmit) {
            if (el.form) el.form.requestSubmit ? el.form.requestSubmit() : el.form.submit();
            else el.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", keyCode: 13, bubbles: true }));
          }
          return { ok: true, tag: el.tagName.toLowerCase(), length: val.length };
        },
      });
      if (!result?.ok) throw new Error(result?.error || "Fill failed");
      return reply(result);
    }

    case "scroll": {
      const tab = await resolveTab(params.tabId);
      const y = Number(params.y ?? 600);
      const mode = String(params.mode || "by");
      const [{ result }] = await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        args: [y, mode],
        func: (dy, m) => {
          if (m === "top") window.scrollTo(0, 0);
          else if (m === "bottom") window.scrollTo(0, document.body.scrollHeight);
          else if (m === "to") window.scrollTo(0, dy);
          else window.scrollBy(0, dy);
          return { scrollY: window.scrollY, scrollHeight: document.body.scrollHeight };
        },
      });
      return reply(result);
    }

    case "wait_for": {
      const tab = await resolveTab(params.tabId);
      const selector = params.selector ? String(params.selector) : "";
      const text = params.text ? String(params.text) : "";
      const timeoutMs = Math.min(Number(params.timeoutMs || 15000), 45000);
      const [{ result }] = await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        args: [selector, text, timeoutMs],
        func: (sel, txt, timeout) => new Promise((resolve) => {
          const check = () => {
            if (sel && document.querySelector(sel)) return { found: true, matched: sel };
            if (txt && (document.body?.innerText || "").includes(txt)) return { found: true, matched: txt };
            return null;
          };
          const hit = check();
          if (hit) return resolve(hit);
          const started = Date.now();
          const iv = setInterval(() => {
            const h = check();
            if (h) { clearInterval(iv); resolve({ ...h, elapsedMs: Date.now() - started }); }
            else if (Date.now() - started >= timeout) { clearInterval(iv); resolve({ found: false, timeout: true }); }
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
