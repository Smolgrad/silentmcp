#!/usr/bin/env node
// SilentMCP Open Companion — MCP JSON-RPC 2.0 Server (Node 20+, zero external deps)
import readline from "node:readline";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const TOKEN_FILE = path.join(os.homedir(), ".silentmcp", "bridge.token");

function rpcCall(browser, action, params = {}) {
  const port = browser === "edge" ? 9356 : 9355;
  const token = fs.readFileSync(TOKEN_FILE, "utf8").trim();
  const payload = JSON.stringify({ action, params });
  const timeout = action === "upload_file" ? 120000 : 28000;
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: "127.0.0.1", port, path: "/rpc", method: "POST", headers: { "x-silentmcp-token": token, "content-type": "application/json", "content-length": Buffer.byteLength(payload) }, timeout },
      (res) => {
        let data = "";
        res.on("data", (c) => (data += c));
        res.on("end", () => resolve(data));
      }
    );
    req.on("error", reject);
    req.on("timeout", () => req.destroy(new Error("RPC timeout")));
    req.write(payload);
    req.end();
  });
}

const TOOLS = [
  { name: "silentmcp_tabs", description: "List open browser tabs without automation banners.", inputSchema: { type: "object", properties: { browser: { type: "string", enum: ["chrome", "edge"], default: "chrome" } } } },
  { name: "silentmcp_open", description: "Open a URL in a background or active tab.", inputSchema: { type: "object", required: ["url"], properties: { url: { type: "string" }, active: { type: "boolean", default: false }, browser: { type: "string", enum: ["chrome", "edge"], default: "chrome" } } } },
  { name: "silentmcp_navigate", description: "Navigate an existing tab to a new URL.", inputSchema: { type: "object", required: ["url"], properties: { tab_id: { type: "integer" }, url: { type: "string" }, wait: { type: "boolean", default: true }, browser: { type: "string", enum: ["chrome", "edge"], default: "chrome" } } } },
  { name: "silentmcp_close_tab", description: "Close a browser tab (pinned tabs protected unless force=true).", inputSchema: { type: "object", properties: { tab_id: { type: "integer" }, force: { type: "boolean", default: false }, browser: { type: "string", enum: ["chrome", "edge"], default: "chrome" } } } },
  { name: "silentmcp_read", description: "Read structured visible text and interactive selectors (including open Shadow DOM) from a tab.", inputSchema: { type: "object", properties: { tab_id: { type: "integer" }, max_chars: { type: "integer", default: 12000 }, browser: { type: "string", enum: ["chrome", "edge"], default: "chrome" } } } },
  { name: "silentmcp_click", description: "Click an element by CSS selector or visible text.", inputSchema: { type: "object", properties: { tab_id: { type: "integer" }, selector: { type: "string" }, text: { type: "string" }, browser: { type: "string", enum: ["chrome", "edge"], default: "chrome" } } } },
  { name: "silentmcp_hover", description: "Hover over an element by CSS selector or visible text to open menus or tooltips.", inputSchema: { type: "object", properties: { tab_id: { type: "integer" }, selector: { type: "string" }, text: { type: "string" }, browser: { type: "string", enum: ["chrome", "edge"], default: "chrome" } } } },
  { name: "silentmcp_scroll", description: "Scroll a tab by pixels, to top/bottom, or directly into a CSS selector.", inputSchema: { type: "object", properties: { tab_id: { type: "integer" }, mode: { type: "string", enum: ["by", "to", "top", "bottom"], default: "by" }, y: { type: "integer", default: 600 }, selector: { type: "string" }, browser: { type: "string", enum: ["chrome", "edge"], default: "chrome" } } } },
  { name: "silentmcp_wait_for", description: "Wait until a CSS selector (including Shadow DOM), text, or URL substring appears (or disappears when gone=true) in a tab.", inputSchema: { type: "object", properties: { tab_id: { type: "integer" }, selector: { type: "string" }, text: { type: "string" }, url_includes: { type: "string" }, visible: { type: "boolean", default: false }, gone: { type: "boolean", default: false }, timeout_ms: { type: "integer", default: 15000 }, browser: { type: "string", enum: ["chrome", "edge"], default: "chrome" } } } },
  { name: "silentmcp_capture_tab", description: "Capture a visible tab screenshot as a base64 JPEG or PNG data URL.", inputSchema: { type: "object", properties: { tab_id: { type: "integer" }, format: { type: "string", enum: ["jpeg", "png"], default: "jpeg" }, quality: { type: "integer", default: 82 }, browser: { type: "string", enum: ["chrome", "edge"], default: "chrome" } } } },
  { name: "silentmcp_fill", description: "Fill an input, textarea, or rich contentEditable editor (execCommand/paste/chars cascade for Angular, ProseMirror, Slate, Lexical) with optional index.", inputSchema: { type: "object", required: ["selector", "value"], properties: { tab_id: { type: "integer" }, selector: { type: "string" }, value: { type: "string" }, index: { type: "integer", default: 0 }, clear: { type: "boolean", default: true }, submit: { type: "boolean", default: false }, submit_key: { type: "string", enum: ["enter", "ctrl+enter", "meta+enter"], default: "enter" }, typing_mode: { type: "string", enum: ["auto", "paste", "chars"], default: "auto" }, browser: { type: "string", enum: ["chrome", "edge"], default: "chrome" } } } },
  { name: "silentmcp_press_key", description: "Dispatch keyboard events (Enter, Escape, Tab, arrows) on a selector or active element with optional repeat.", inputSchema: { type: "object", required: ["key"], properties: { tab_id: { type: "integer" }, key: { type: "string" }, selector: { type: "string" }, repeat: { type: "integer", default: 1 }, ctrl: { type: "boolean", default: false }, meta: { type: "boolean", default: false }, shift: { type: "boolean", default: false }, alt: { type: "boolean", default: false }, browser: { type: "string", enum: ["chrome", "edge"], default: "chrome" } } } },
  { name: "silentmcp_select_option", description: "Select an option in a native <select> or custom SPA/portal dropdown ([role=listbox]/[role=option]) by value or label.", inputSchema: { type: "object", required: ["selector"], properties: { tab_id: { type: "integer" }, selector: { type: "string" }, value: { type: "string" }, label: { type: "string" }, timeout_ms: { type: "integer", default: 1500 }, browser: { type: "string", enum: ["chrome", "edge"], default: "chrome" } } } },
  { name: "silentmcp_read_links", description: "Extract deduplicated links (a[href], [role=link], data-href including Shadow DOM) with optional href/text filters.", inputSchema: { type: "object", properties: { tab_id: { type: "integer" }, href_includes: { type: "string" }, text_includes: { type: "string" }, limit: { type: "integer", default: 150 }, browser: { type: "string", enum: ["chrome", "edge"], default: "chrome" } } } },
  { name: "silentmcp_read_table", description: "Extract structured headers, rows, and row links from HTML <table> or SPA [role=table]/[role=grid].", inputSchema: { type: "object", properties: { tab_id: { type: "integer" }, selector: { type: "string" }, limit: { type: "integer", default: 100 }, browser: { type: "string", enum: ["chrome", "edge"], default: "chrome" } } } },
  { name: "silentmcp_get_meta", description: "Read compact SEO/metadata (title, canonical, hreflang, H1, robots, JSON-LD count) without full page text.", inputSchema: { type: "object", properties: { tab_id: { type: "integer" }, browser: { type: "string", enum: ["chrome", "edge"], default: "chrome" } } } },
  { name: "silentmcp_check_update", description: "Trigger Chrome Web Store update check and reload SilentMCP automatically when a newer version is available.", inputSchema: { type: "object", properties: { auto_reload: { type: "boolean", default: true }, browser: { type: "string", enum: ["chrome", "edge"], default: "chrome" } } } },
  { name: "silentmcp_extract", description: "Extract text or attribute values matching a CSS selector.", inputSchema: { type: "object", required: ["selector"], properties: { tab_id: { type: "integer" }, selector: { type: "string" }, attribute: { type: "string" }, browser: { type: "string", enum: ["chrome", "edge"], default: "chrome" } } } },
  { name: "silentmcp_upload_file", description: "Upload local file(s) to a file input or dropzone in the background without OS file picker or focus steal.", inputSchema: { type: "object", properties: { tab_id: { type: "integer" }, selector: { type: "string", default: 'input[type="file"]' }, file_path: { type: "string" }, file_paths: { type: "array", items: { type: "string" } }, index: { type: "integer", default: 0 }, dispatch_drop: { type: "boolean", default: false }, browser: { type: "string", enum: ["chrome", "edge"], default: "chrome" } } } },
];

const send = (obj) => process.stdout.write(JSON.stringify(obj) + "\n");
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on("line", async (line) => {
  if (!line.trim()) return;
  let req;
  try { req = JSON.parse(line); } catch { return; }
  const { id, method, params } = req;
  if (method === "notifications/initialized") return;
  try {
    if (method === "initialize") return send({ jsonrpc: "2.0", id, result: { protocolVersion: params?.protocolVersion || "2024-11-05", capabilities: { tools: {} }, serverInfo: { name: "silentmcp", version: "1.5.0" } } });
    if (method === "tools/list") return send({ jsonrpc: "2.0", id, result: { tools: TOOLS } });
    if (method === "tools/call") {
      const a = params?.arguments || {};
      const b = a.browser || "chrome";
      const map = { silentmcp_tabs: "list_tabs", silentmcp_open: "open_tab", silentmcp_navigate: "navigate_tab", silentmcp_close_tab: "close_tab", silentmcp_read: "read_page", silentmcp_click: "click", silentmcp_hover: "hover", silentmcp_scroll: "scroll", silentmcp_wait_for: "wait_for", silentmcp_capture_tab: "capture_tab", silentmcp_fill: "fill", silentmcp_press_key: "press_key", silentmcp_select_option: "select_option", silentmcp_read_links: "read_links", silentmcp_read_table: "read_table", silentmcp_get_meta: "get_meta", silentmcp_check_update: "check_update", silentmcp_extract: "extract", silentmcp_upload_file: "upload_file" };
      const act = map[params?.name];
      if (!act) throw new Error("Unknown tool: " + params?.name);
      const out = await rpcCall(b, act, { tabId: a.tab_id, url: a.url, active: a.active, wait: a.wait, force: a.force, maxChars: a.max_chars, selector: a.selector, text: a.text, mode: a.mode, y: a.y, gone: a.gone, visible: a.visible, urlIncludes: a.url_includes, timeoutMs: a.timeout_ms, format: a.format, quality: a.quality, value: a.value, label: a.label, clear: a.clear, submit: a.submit, submitKey: a.submit_key, typingMode: a.typing_mode, key: a.key, repeat: a.repeat, ctrlKey: a.ctrl, metaKey: a.meta, shiftKey: a.shift, altKey: a.alt, autoReload: a.auto_reload, attribute: a.attribute, filePath: a.file_path, filePaths: a.file_paths, index: a.index, dispatchDrop: a.dispatch_drop, hrefIncludes: a.href_includes, textIncludes: a.text_includes, limit: a.limit });
      return send({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text: out }] } });
    }
    if (id !== undefined) send({ jsonrpc: "2.0", id, error: { code: -32601, message: "Method not found" } });
  } catch (e) {
    if (id !== undefined) send({ jsonrpc: "2.0", id, result: { isError: true, content: [{ type: "text", text: JSON.stringify({ ok: false, error: String(e.message || e) }) }] } });
  }
});
