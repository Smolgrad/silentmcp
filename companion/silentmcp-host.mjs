#!/usr/bin/env node
// SilentMCP Open Companion — Native Messaging Host (Node 20+, zero dependencies)
// Binds strictly to 127.0.0.1 with per-machine 0600 token (Chrome :9355, Edge :9356).

import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";

const STATE_DIR = path.join(os.homedir(), ".silentmcp");
const TOKEN_FILE = path.join(STATE_DIR, "bridge.token");
fs.mkdirSync(STATE_DIR, { recursive: true, mode: 0o700 });

function detectBrowser() {
  if (process.env.SILENTMCP_BROWSER) return process.env.SILENTMCP_BROWSER.toLowerCase();
  try {
    const out = execFileSync("/bin/ps", ["-o", "command=", "-p", String(process.ppid)], { encoding: "utf8", timeout: 1500 }).toLowerCase();
    if (out.includes("edge")) return "edge";
  } catch {}
  return "chrome";
}

const BROWSER = detectBrowser();
const PORT = Number(process.env.SILENTMCP_PORT || (BROWSER === "edge" ? 9356 : 9355));
const TOKEN = fs.readFileSync(TOKEN_FILE, "utf8").trim();

let rxBuf = Buffer.alloc(0);
const pending = new Map();
let seq = 1;
let extMeta = { connected: false, version: null, lastHeartbeat: 0 };

function sendNative(obj) {
  const payload = Buffer.from(JSON.stringify(obj), "utf8");
  const hdr = Buffer.alloc(4);
  hdr.writeUInt32LE(payload.length, 0);
  process.stdout.write(Buffer.concat([hdr, payload]));
}

process.stdin.on("data", (chunk) => {
  rxBuf = Buffer.concat([rxBuf, chunk]);
  while (rxBuf.length >= 4) {
    const len = rxBuf.readUInt32LE(0);
    if (len > 32 * 1024 * 1024) process.exit(1);
    if (rxBuf.length < 4 + len) break;
    const raw = rxBuf.subarray(4, 4 + len).toString("utf8");
    rxBuf = rxBuf.subarray(4 + len);
    try {
      const msg = JSON.parse(raw);
      if (msg.type === "hello") extMeta = { connected: true, version: msg.version, extensionId: msg.extensionId, lastHeartbeat: Date.now() };
      else if (msg.type === "heartbeat") { extMeta.connected = true; extMeta.lastHeartbeat = Date.now(); }
      else if (msg.id && pending.has(msg.id)) {
        const e = pending.get(msg.id);
        pending.delete(msg.id);
        clearTimeout(e.t);
        e.resolve(msg);
      }
    } catch {}
  }
});

process.stdin.on("end", () => { server.close(() => process.exit(0)); setTimeout(() => process.exit(0), 300).unref(); });

function callExt(action, params = {}, timeoutMs = 25000) {
  return new Promise((resolve, reject) => {
    const id = `smcp_${seq++}_${Date.now()}`;
    const t = setTimeout(() => { pending.delete(id); reject(new Error("Extension RPC timeout")); }, timeoutMs);
    pending.set(id, { resolve, t });
    sendNative({ id, action, params });
  });
}

const UPLOAD_MAX_BYTES = 50 * 1024 * 1024;
const UPLOAD_CHUNK_BYTES = 450 * 1024;
const MIME_BY_EXT = {
  mp4: "video/mp4",
  mov: "video/quicktime",
  webm: "video/webm",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
  gif: "image/gif",
  svg: "image/svg+xml",
  pdf: "application/pdf",
  txt: "text/plain",
  csv: "text/csv",
  json: "application/json",
};

function detectMimeType(filePath) {
  const ext = path.extname(filePath).slice(1).toLowerCase();
  return MIME_BY_EXT[ext] || "application/octet-stream";
}

async function handleUploadFile(params = {}) {
  const rawPaths = Array.isArray(params.filePaths) && params.filePaths.length > 0
    ? params.filePaths
    : (typeof params.filePath === "string" && params.filePath.trim() ? [params.filePath] : []);
  if (!rawPaths.length) return { ok: false, error: "Provide filePath or filePaths" };

  const files = [];
  let totalBytes = 0;
  for (const p of rawPaths) {
    const resolved = path.resolve(String(p));
    let st;
    try {
      st = fs.statSync(resolved);
    } catch {
      return { ok: false, error: `File not found: ${resolved}` };
    }
    if (!st.isFile()) return { ok: false, error: `Not a regular file: ${resolved}` };
    totalBytes += st.size;
    if (totalBytes > UPLOAD_MAX_BYTES) {
      return { ok: false, error: `Total upload size exceeds 50 MB limit (${totalBytes} bytes)` };
    }
    const buf = fs.readFileSync(resolved);
    const chunks = buf.length === 0 ? 0 : Math.ceil(buf.length / UPLOAD_CHUNK_BYTES);
    files.push({
      name: path.basename(resolved),
      mimeType: detectMimeType(resolved),
      size: buf.length,
      chunks,
      buf,
    });
  }

  const uploadId = `up_${seq++}_${Date.now()}`;
  let begun = false;
  try {
    const beginRes = await callExt("upload_begin", {
      uploadId,
      files: files.map(({ name, mimeType, size, chunks }) => ({ name, mimeType, size, chunks })),
    });
    if (!beginRes?.ok) throw new Error(beginRes?.error || "upload_begin failed");
    begun = true;

    for (let fileIdx = 0; fileIdx < files.length; fileIdx++) {
      const f = files[fileIdx];
      for (let chunkIdx = 0; chunkIdx < f.chunks; chunkIdx++) {
        const start = chunkIdx * UPLOAD_CHUNK_BYTES;
        const end = Math.min(start + UPLOAD_CHUNK_BYTES, f.buf.length);
        const b64 = f.buf.subarray(start, end).toString("base64");
        const chunkRes = await callExt("upload_chunk", { uploadId, fileIdx, chunkIdx, b64 });
        if (!chunkRes?.ok) throw new Error(chunkRes?.error || `upload_chunk failed (${fileIdx}:${chunkIdx})`);
      }
    }

    const commitRes = await callExt("upload_commit", {
      uploadId,
      tabId: params.tabId,
      selector: params.selector || 'input[type="file"]',
      index: Number(params.index || 0),
      dispatchDrop: !!params.dispatchDrop,
    }, 45000);
    if (!commitRes?.ok) throw new Error(commitRes?.error || "upload_commit failed");
    return commitRes;
  } catch (e) {
    if (begun) {
      try { await callExt("upload_abort", { uploadId }, 5000); } catch {}
    }
    return { ok: false, error: String(e?.message || e) };
  }
}

function sendJson(res, code, body) {
  const raw = JSON.stringify(body);
  res.writeHead(code, { "content-type": "application/json", "content-length": Buffer.byteLength(raw) });
  res.end(raw);
}

const server = http.createServer((req, res) => {
  if ((req.headers["x-silentmcp-token"] || "") !== TOKEN) return sendJson(res, 401, { ok: false, error: "unauthorized" });
  const u = new URL(req.url || "/", `http://127.0.0.1:${PORT}`);
  if (req.method === "GET" && u.pathname === "/health") return sendJson(res, 200, { ok: true, browser: BROWSER, port: PORT, extension: extMeta });
  if (req.method === "POST" && u.pathname === "/shutdown") { sendJson(res, 200, { ok: true }); server.close(() => process.exit(0)); return; }
  if (req.method === "POST" && u.pathname === "/rpc") {
    let raw = "";
    req.on("data", (c) => { raw += c; if (raw.length > 8e6) req.destroy(); });
    req.on("end", async () => {
      try {
        const b = JSON.parse(raw || "{}");
        if (b.action === "upload_file") {
          return sendJson(res, 200, await handleUploadFile(b.params || {}));
        }
        sendJson(res, 200, await callExt(b.action, b.params || {}, Number(b.timeoutMs || 25000)));
      } catch (e) { sendJson(res, 500, { ok: false, error: String(e.message || e) }); }
    });
    return;
  }
  sendJson(res, 404, { ok: false, error: "not_found" });
});

server.listen(PORT, "127.0.0.1");
