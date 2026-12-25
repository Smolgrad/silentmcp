import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '..');
const mcpScript = path.join(repoRoot, 'companion', 'silentmcp-mcp.mjs');
const hostScript = path.join(repoRoot, 'companion', 'silentmcp-host.mjs');
const manifestPath = path.join(repoRoot, 'extension', 'manifest.json');
const bgPath = path.join(repoRoot, 'extension', 'background.js');

function extractCaseFunc(caseName, funcArgs, isAsync = false) {
  const src = fs.readFileSync(bgPath, 'utf8');
  const start = src.indexOf(`case "${caseName}":`);
  assert.ok(start > 0, `case "${caseName}" not found`);
  const prefix = isAsync ? 'async ' : '';
  const funcMarker = `func: ${prefix}(${funcArgs}) => {`;
  const fStart = src.indexOf(funcMarker, start);
  assert.ok(fStart > 0, `${caseName} func signature not found`);
  const openBrace = src.indexOf('{', fStart);
  let depth = 0;
  let end = -1;
  for (let i = openBrace; i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}') {
      depth--;
      if (depth === 0) {
        end = i;
        break;
      }
    }
  }
  assert.ok(end > openBrace, `${caseName} func body closing brace not found`);
  return `${prefix}(${funcArgs}) => ${src.slice(openBrace, end + 1)}`;
}

function extractFillFunc() {
  return extractCaseFunc('fill', 'sel, val, doSubmit, doClear, subKey, tMode = "auto", idx = 0', true);
}

function makeFakeEditable({ execCommandOk = true, execCommandInserts = true, pasteInserts = false, initial = 'old', appendOnInsert = false } = {}) {
  const events = [];
  const execCalls = [];
  const el = {
    tagName: 'DIV',
    isContentEditable: true,
    innerText: initial,
    textContent: initial,
    scrollIntoView() {},
    focus() { events.push({ type: 'focus' }); },
    getAttribute(k) { return k === 'contenteditable' ? 'true' : null; },
    dispatchEvent(ev) {
      events.push(ev);
      if (ev.type === 'paste' && pasteInserts) {
        const txt = ev.clipboardData?.getData('text/plain') || '';
        el.innerText = txt;
        el.textContent = txt;
      }
      return true;
    },
  };
  const doc = {
    querySelector: () => el,
    querySelectorAll: () => [el],
    createRange: () => ({ selectNodeContents() {}, collapse() {} }),
    execCommand(cmd, _ui, arg) {
      execCalls.push({ cmd, arg });
      if (cmd === 'delete') {
        el.innerText = '';
        el.textContent = '';
        return true;
      }
      if (cmd === 'insertText') {
        if (execCommandInserts) {
          if (appendOnInsert) {
            el.innerText += String(arg ?? '');
            el.textContent += String(arg ?? '');
          } else {
            el.innerText = String(arg ?? '');
            el.textContent = String(arg ?? '');
          }
        }
        return execCommandOk;
      }
      return false;
    },
  };
  class FakeDataTransfer {
    constructor() { this.map = new Map(); }
    setData(t, v) { this.map.set(t, v); }
    getData(t) { return this.map.get(t) || ''; }
  }
  class FakeEvent { constructor(type, opts = {}) { this.type = type; Object.assign(this, opts); } }
  const ctx = {
    document: doc,
    window: { getSelection: () => ({ removeAllRanges() {}, addRange() {} }) },
    DataTransfer: FakeDataTransfer,
    ClipboardEvent: FakeEvent,
    InputEvent: FakeEvent,
    KeyboardEvent: FakeEvent,
    Event: FakeEvent,
    HTMLInputElement: class {},
    HTMLTextAreaElement: class {},
    setTimeout,
  };
  return { el, events, execCalls, ctx };
}

function encodeNativeMsg(obj) {
  const payload = Buffer.from(JSON.stringify(obj), 'utf8');
  const hdr = Buffer.alloc(4);
  hdr.writeUInt32LE(payload.length, 0);
  return Buffer.concat([hdr, payload]);
}

function attachNativeReader(stream, onMessage) {
  let buf = Buffer.alloc(0);
  stream.on('data', (chunk) => {
    buf = Buffer.concat([buf, chunk]);
    while (buf.length >= 4) {
      const len = buf.readUInt32LE(0);
      if (buf.length < 4 + len) break;
      const raw = buf.subarray(4, 4 + len).toString('utf8');
      buf = buf.subarray(4 + len);
      onMessage(JSON.parse(raw), len);
    }
  });
}

test('extension manifest v3 is v1.5.0 without debugger or eval', () => {
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  assert.equal(manifest.manifest_version, 3);
  assert.equal(manifest.version, '1.5.0');
  assert.ok(!manifest.permissions.includes('debugger'), 'Must never request chrome.debugger');
  assert.ok(manifest.permissions.includes('nativeMessaging'));
  const rawBg = fs.readFileSync(bgPath, 'utf8');
  assert.ok(rawBg.includes('const VERSION = "1.5.0"'));
  assert.ok(rawBg.includes('[role="menuitem"]'));
  assert.ok(rawBg.includes('[role="menuitemradio"]'));
  assert.ok(rawBg.includes('[role="option"]'));
  assert.ok(rawBg.includes('tp-yt-paper-item'));
  assert.ok(rawBg.includes('Blocked unsafe URL protocol'));
  assert.ok(rawBg.includes('javascript|vbscript|data'));
  assert.ok(rawBg.includes('queryAllDeep'));
  assert.ok(rawBg.includes('uploadSessions'));
  assert.ok(rawBg.includes('case "upload_begin":'));
  assert.ok(rawBg.includes('case "upload_chunk":'));
  assert.ok(rawBg.includes('case "upload_abort":'));
  assert.ok(rawBg.includes('case "upload_commit":'));
  assert.ok(rawBg.includes('case "hover":'));
  assert.ok(rawBg.includes('case "wait_for":'));
  assert.ok(rawBg.includes('case "check_update":'));
  assert.ok(rawBg.includes('periodInMinutes: 60'));
  assert.ok(rawBg.includes('chrome.runtime.requestUpdateCheck'));
  assert.ok(rawBg.includes('chrome.runtime.onUpdateAvailable.addListener'));
  const bgCode = rawBg.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  assert.ok(!/\beval\s*\(/.test(bgCode), 'Zero eval() allowed');
  assert.ok(!/\bnew\s+Function\s*\(/.test(bgCode), 'Zero new Function() allowed');
});

test('fill uses execCommand insertText for contentEditable (Google Flow / Angular / ProseMirror)', async () => {
  const fnSrc = extractFillFunc();
  const { events, execCalls, ctx } = makeFakeEditable({ execCommandOk: true, execCommandInserts: true });
  const fn = vm.runInNewContext(fnSrc, ctx);
  const res = await fn('div[contenteditable]', 'Golden sunset over mountains', true, true, 'ctrl+enter');
  assert.equal(res.ok, true);
  assert.equal(res.contentEditable, true);
  assert.equal(res.method, 'execCommand');
  assert.equal(res.actualLength, 'Golden sunset over mountains'.length);
  assert.deepEqual(execCalls.map((c) => c.cmd), ['delete', 'insertText']);
  assert.ok(events.some((e) => e.type === 'beforeinput' && e.inputType === 'insertText'));
  assert.ok(events.some((e) => e.type === 'input' && e.inputType === 'insertText'));
  assert.ok(events.some((e) => e.type === 'keydown' && e.key === 'Enter' && e.ctrlKey === true));
});

test('fill falls back to ClipboardEvent paste when execCommand returns false', async () => {
  const fnSrc = extractFillFunc();
  const { el, ctx } = makeFakeEditable({ execCommandOk: false, execCommandInserts: false, pasteInserts: true });
  const fn = vm.runInNewContext(fnSrc, ctx);
  const res = await fn('div[contenteditable]', 'Pasted prompt text', false, true, 'enter');
  assert.equal(res.ok, true);
  assert.equal(res.method, 'paste');
  assert.equal(el.textContent, 'Pasted prompt text');
});

test('fill falls back to textContent when execCommand and paste both fail', async () => {
  const fnSrc = extractFillFunc();
  const { el, events, ctx } = makeFakeEditable({ execCommandOk: false, execCommandInserts: false, pasteInserts: false });
  const fn = vm.runInNewContext(fnSrc, ctx);
  const res = await fn('div[contenteditable]', 'Direct fallback text', false, true, 'enter');
  assert.equal(res.ok, true);
  assert.equal(res.method, 'textContent');
  assert.equal(el.textContent, 'Direct fallback text');
  assert.ok(events.some((e) => e.type === 'change'));
});

test('fill chars typingMode types character-by-character for strict Lexical editors', async () => {
  const fnSrc = extractFillFunc();
  const { el, events, execCalls, ctx } = makeFakeEditable({
    execCommandOk: true,
    execCommandInserts: true,
    appendOnInsert: true,
  });
  const fn = vm.runInNewContext(fnSrc, ctx);
  const res = await fn('div[contenteditable]', 'Hello!', false, true, 'enter', 'chars');
  assert.equal(res.ok, true);
  assert.equal(res.method, 'chars');
  assert.equal(el.textContent, 'Hello!');
  assert.equal(res.actualLength, 6);
  const insertCalls = execCalls.filter((c) => c.cmd === 'insertText');
  assert.deepEqual(insertCalls.map((c) => c.arg), ['H', 'e', 'l', 'l', 'o', '!']);
  const beforeInputs = events.filter((e) => e.type === 'beforeinput' && e.inputType === 'insertText');
  assert.deepEqual(beforeInputs.map((e) => e.data), ['H', 'e', 'l', 'l', 'o', '!']);
});

test('read_page discovers hidden <input type="file"> while skipping hidden non-file elements', () => {
  const fnSrc = extractCaseFunc('read_page', 'limitChars, limitItems');
  const hiddenFile = {
    tagName: 'INPUT',
    id: 'video-upload',
    nodeType: 1,
    multiple: true,
    innerText: '',
    value: '',
    getAttribute(k) {
      if (k === 'type') return 'file';
      if (k === 'accept') return 'video/mp4,image/png';
      return null;
    },
    hasAttribute(k) { return k === 'multiple'; },
    getBoundingClientRect: () => ({ width: 0, height: 0 }),
    _style: { display: 'none', visibility: 'visible', opacity: '1' },
  };
  const hiddenBtn = {
    tagName: 'BUTTON',
    id: 'secret-btn',
    nodeType: 1,
    innerText: 'Hidden Button',
    getAttribute: () => null,
    hasAttribute: () => false,
    getBoundingClientRect: () => ({ width: 0, height: 0 }),
    _style: { display: 'none', visibility: 'visible', opacity: '1' },
  };
  const visibleBtn = {
    tagName: 'BUTTON',
    id: 'publish-btn',
    nodeType: 1,
    innerText: 'Publish',
    getAttribute: () => null,
    hasAttribute: () => false,
    getBoundingClientRect: () => ({ width: 100, height: 32 }),
    _style: { display: 'inline-block', visibility: 'visible', opacity: '1' },
  };
  const ctx = {
    document: {
      title: 'Upload Studio',
      body: { innerText: 'Upload Studio Publish' },
      querySelectorAll: (sel) => (sel === '*' ? [hiddenFile, hiddenBtn, visibleBtn] : [hiddenFile, hiddenBtn, visibleBtn]),
    },
    location: { href: 'https://studio.example.test/upload' },
    getComputedStyle: (el) => el._style,
    CSS: { escape: (s) => s },
  };
  const fn = vm.runInNewContext(fnSrc, ctx);
  const res = fn(12000, 120);
  assert.equal(res.interactiveCount, 2);
  const fileItem = res.interactive.find((i) => i.selector === '#video-upload');
  assert.ok(fileItem, 'Hidden file input must be discovered');
  assert.equal(fileItem.type, 'file');
  assert.equal(fileItem.hiddenFileInput, true);
  assert.equal(fileItem.accept, 'video/mp4,image/png');
  assert.equal(fileItem.multiple, true);
  assert.ok(!res.interactive.some((i) => i.selector === '#secret-btn'), 'Hidden non-file button must remain excluded');
  assert.ok(res.interactive.some((i) => i.selector === '#publish-btn'), 'Visible button must be included');
});

test('in-page upload_commit assigns DataTransfer File to input[type="file"] (Shadow DOM) and dispatches dropzone DragEvents', async () => {
  const fnSrc = extractCaseFunc('upload_commit', 'sel, idx, forceDrop, filesData');

  const sampleBytes = Buffer.from('SilentMCP-v1.4.0-binary-payload-1234567890');
  const chunk0 = sampleBytes.subarray(0, 20).toString('base64');
  const chunk1 = sampleBytes.subarray(20).toString('base64');

  class FakeFile {
    constructor(parts, name, opts = {}) {
      this.name = name;
      this.type = opts.type || '';
      this.lastModified = opts.lastModified || 0;
      const bufs = parts.map((p) => Buffer.from(p));
      this._buf = Buffer.concat(bufs);
      this.size = this._buf.length;
    }
  }
  class FakeDataTransfer {
    constructor() {
      this._files = [];
      this.items = { add: (f) => { this._files.push(f); } };
    }
    get files() { return this._files; }
  }
  class FakeEvent {
    constructor(type, opts = {}) {
      this.type = type;
      Object.assign(this, opts);
    }
  }

  // Case 1: Shadow DOM hidden <input type="file">
  const inputEvents = [];
  const fileInput = {
    tagName: 'INPUT',
    type: 'file',
    files: null,
    getAttribute: (k) => (k === 'type' ? 'file' : null),
    dispatchEvent(ev) { inputEvents.push(ev); return true; },
  };
  const shadowHost = {
    shadowRoot: {
      querySelectorAll: (s) => (s === 'input[type="file"]' ? [fileInput] : []),
    },
  };
  const ctx1 = {
    document: {
      querySelectorAll: (s) => (s === '*' ? [shadowHost] : []),
    },
    atob: (b64) => Buffer.from(b64, 'base64').toString('binary'),
    Uint8Array,
    DataTransfer: FakeDataTransfer,
    File: FakeFile,
    Event: FakeEvent,
    DragEvent: FakeEvent,
  };
  const fn1 = vm.runInNewContext(fnSrc, ctx1);
  const res1 = fn1('input[type="file"]', 0, false, [
    { name: 'clip.mp4', mimeType: 'video/mp4', size: sampleBytes.length, chunks: [chunk0, chunk1] },
  ]);
  assert.equal(res1.ok, true);
  assert.equal(res1.count, 1);
  assert.equal(res1.targetTag, 'input');
  assert.equal(res1.usedDrop, false);
  assert.deepEqual(JSON.parse(JSON.stringify(res1.files)), [{ name: 'clip.mp4', size: sampleBytes.length, type: 'video/mp4' }]);
  assert.equal(fileInput.files.length, 1);
  assert.ok(fileInput.files[0]._buf.equals(sampleBytes), 'Decoded bytes must match original payload');
  assert.deepEqual(inputEvents.map((e) => e.type), ['input', 'change']);

  // Case 2: Non-input dropzone target dispatches dragenter -> dragover -> drop
  const dropEvents = [];
  const dropZone = {
    tagName: 'DIV',
    getAttribute: () => null,
    dispatchEvent(ev) { dropEvents.push(ev); return true; },
  };
  const ctx2 = {
    ...ctx1,
    document: {
      querySelectorAll: (s) => (s === '.dropzone' ? [dropZone] : []),
    },
  };
  const fn2 = vm.runInNewContext(fnSrc, ctx2);
  const res2 = fn2('.dropzone', 0, false, [
    { name: 'thumb.png', mimeType: 'image/png', size: sampleBytes.length, chunks: [chunk0, chunk1] },
  ]);
  assert.equal(res2.ok, true);
  assert.equal(res2.targetTag, 'div');
  assert.equal(res2.usedDrop, true);
  assert.deepEqual(dropEvents.map((e) => e.type), ['dragenter', 'dragover', 'drop']);
  assert.equal(dropEvents[2].dataTransfer.files.length, 1);
  assert.equal(dropEvents[2].dataTransfer.files[0].name, 'thumb.png');
});

test('silentmcp-mcp v1.5.0 exposes all 19 declarative tools over JSON-RPC stdio', async () => {
  const proc = spawn(process.execPath, [mcpScript], { stdio: ['pipe', 'pipe', 'pipe'] });
  const lines = [];
  let buf = '';
  proc.stdout.on('data', (chunk) => {
    buf += chunk.toString('utf8');
    let idx;
    while ((idx = buf.indexOf('\n')) >= 0) {
      lines.push(JSON.parse(buf.slice(0, idx)));
      buf = buf.slice(idx + 1);
    }
  });

  proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05' } }) + '\n');
  proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
  proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }) + '\n');
  proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'unknown/method' }) + '\n');
  proc.stdin.end();

  await new Promise((resolve) => proc.on('close', resolve));
  assert.equal(lines.length, 3);
  assert.equal(lines[0].result.serverInfo.name, 'silentmcp');
  assert.equal(lines[0].result.serverInfo.version, '1.5.0');
  const tools = lines[1].result.tools;
  const toolNames = tools.map((t) => t.name);
  assert.equal(toolNames.length, 19);
  for (const req of [
    'silentmcp_tabs', 'silentmcp_open', 'silentmcp_navigate', 'silentmcp_close_tab',
    'silentmcp_read', 'silentmcp_click', 'silentmcp_hover', 'silentmcp_scroll',
    'silentmcp_wait_for', 'silentmcp_capture_tab', 'silentmcp_fill', 'silentmcp_press_key',
    'silentmcp_select_option', 'silentmcp_read_links', 'silentmcp_read_table',
    'silentmcp_get_meta', 'silentmcp_check_update', 'silentmcp_extract',
    'silentmcp_upload_file',
  ]) {
    assert.ok(toolNames.includes(req), `Missing MCP tool: ${req}`);
  }
  const fillTool = tools.find((t) => t.name === 'silentmcp_fill');
  assert.deepEqual(fillTool.inputSchema.properties.typing_mode.enum, ['auto', 'paste', 'chars']);
  const uploadTool = tools.find((t) => t.name === 'silentmcp_upload_file');
  assert.equal(uploadTool.inputSchema.properties.selector.default, 'input[type="file"]');
  assert.equal(lines[2].error.code, -32601);
});

test('silentmcp-host enforces per-machine token and answers /health cleanly', async () => {
  const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'smcp-test-'));
  const stateDir = path.join(tmpHome, '.silentmcp');
  fs.mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  const testToken = 'test-token-0123456789abcdef';
  fs.writeFileSync(path.join(stateDir, 'bridge.token'), testToken, { mode: 0o600 });
  const port = 19456;
  const proc = spawn(process.execPath, [hostScript], {
    env: { ...process.env, HOME: tmpHome, SILENTMCP_PORT: String(port), SILENTMCP_BROWSER: 'chrome' },
    stdio: ['pipe', 'pipe', 'pipe'],
  });

  // Wait reliably for the host HTTP server to start listening (eliminates flakiness under high VM load)
  for (let i = 0; i < 40; i += 1) {
    try {
      const probe = await fetch(`http://127.0.0.1:${port}/health`);
      if (probe.ok) break;
    } catch {}
    await new Promise((r) => setTimeout(r, 80));
  }
  try {
    const r401 = await fetch(`http://127.0.0.1:${port}/health`);
    assert.equal(r401.status, 401, 'Missing token must return 401');

    proc.stdin.write(encodeNativeMsg({ type: 'hello', version: '1.4.0', extensionId: 'testext' }));
    await new Promise((r) => setTimeout(r, 150));

    const r200 = await fetch(`http://127.0.0.1:${port}/health`, {
      headers: { 'x-silentmcp-token': testToken },
    });
    assert.equal(r200.status, 200);
    const body = await r200.json();
    assert.equal(body.ok, true);
    assert.equal(body.extension.connected, true);
    assert.equal(body.extension.version, '1.4.0');

    await fetch(`http://127.0.0.1:${port}/shutdown`, {
      method: 'POST',
      headers: { 'x-silentmcp-token': testToken },
    });
  } finally {
    proc.kill();
    fs.rmSync(tmpHome, { recursive: true, force: true });
  }
});

test('silentmcp-host chunks >500 KB upload_file under 900 KB per native message, handles missing files, and aborts on failure', async () => {
  const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'smcp-upload-'));
  const stateDir = path.join(tmpHome, '.silentmcp');
  fs.mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  const testToken = 'upload-token-9876543210';
  fs.writeFileSync(path.join(stateDir, 'bridge.token'), testToken, { mode: 0o600 });

  // Create a 560 KB temp .mp4 file so it splits into 2 chunks (450 KB + 110 KB)
  const bigFile = path.join(tmpHome, 'demo-reel.mp4');
  const rawBytes = crypto.randomBytes(560 * 1024);
  fs.writeFileSync(bigFile, rawBytes);

  const port = 19457;
  const proc = spawn(process.execPath, [hostScript], {
    env: { ...process.env, HOME: tmpHome, SILENTMCP_PORT: String(port), SILENTMCP_BROWSER: 'chrome' },
    stdio: ['pipe', 'pipe', 'pipe'],
  });

  const received = [];
  let failOnChunkIdx = -1;
  attachNativeReader(proc.stdout, (msg, byteLen) => {
    received.push({ msg, byteLen });
    if (msg.action === 'upload_begin') {
      proc.stdin.write(encodeNativeMsg({ id: msg.id, ok: true, data: { uploadId: msg.params.uploadId } }));
    } else if (msg.action === 'upload_chunk') {
      if (msg.params.chunkIdx === failOnChunkIdx) {
        proc.stdin.write(encodeNativeMsg({ id: msg.id, ok: false, error: 'Simulated chunk failure' }));
      } else {
        proc.stdin.write(encodeNativeMsg({ id: msg.id, ok: true, data: { chunkIdx: msg.params.chunkIdx } }));
      }
    } else if (msg.action === 'upload_commit') {
      proc.stdin.write(encodeNativeMsg({
        id: msg.id,
        ok: true,
        data: { ok: true, count: 1, files: [{ name: 'demo-reel.mp4', size: rawBytes.length, type: 'video/mp4' }], targetTag: 'input', usedDrop: false },
      }));
    } else if (msg.action === 'upload_abort') {
      proc.stdin.write(encodeNativeMsg({ id: msg.id, ok: true, data: { aborted: true } }));
    }
  });

  // Wait reliably for the host HTTP server to start listening (eliminates flakiness under high VM load)
  for (let i = 0; i < 40; i += 1) {
    try {
      const probe = await fetch(`http://127.0.0.1:${port}/health`);
      if (probe.ok) break;
    } catch {}
    await new Promise((r) => setTimeout(r, 80));
  }
  try {
    proc.stdin.write(encodeNativeMsg({ type: 'hello', version: '1.4.0', extensionId: 'testext' }));
    await new Promise((r) => setTimeout(r, 100));

    // 1. Happy path: > 500 KB file split into 2 chunks
    const rOk = await fetch(`http://127.0.0.1:${port}/rpc`, {
      method: 'POST',
      headers: { 'x-silentmcp-token': testToken, 'content-type': 'application/json' },
      body: JSON.stringify({
        action: 'upload_file',
        params: { tabId: 42, selector: '#video-input', filePath: bigFile },
      }),
    });
    assert.equal(rOk.status, 200);
    const okBody = await rOk.json();
    assert.equal(okBody.ok, true);
    assert.equal(okBody.data.count, 1);

    assert.deepEqual(
      received.map((r) => r.msg.action),
      ['upload_begin', 'upload_chunk', 'upload_chunk', 'upload_commit']
    );
    for (const r of received) {
      assert.ok(r.byteLen < 900 * 1024, `Native message too large: ${r.byteLen} bytes`);
    }
    const beginParams = received[0].msg.params;
    assert.equal(beginParams.files[0].name, 'demo-reel.mp4');
    assert.equal(beginParams.files[0].mimeType, 'video/mp4');
    assert.equal(beginParams.files[0].size, rawBytes.length);
    assert.equal(beginParams.files[0].chunks, 2);

    const reassembled = Buffer.concat([
      Buffer.from(received[1].msg.params.b64, 'base64'),
      Buffer.from(received[2].msg.params.b64, 'base64'),
    ]);
    assert.ok(reassembled.equals(rawBytes), 'Reassembled chunks must equal original file bytes');

    // 2. Missing file returns { ok: false, error } without sending native messages
    const countBeforeMissing = received.length;
    const rMissing = await fetch(`http://127.0.0.1:${port}/rpc`, {
      method: 'POST',
      headers: { 'x-silentmcp-token': testToken, 'content-type': 'application/json' },
      body: JSON.stringify({
        action: 'upload_file',
        params: { tabId: 42, filePath: path.join(tmpHome, 'does-not-exist.mp4') },
      }),
    });
    assert.equal(rMissing.status, 200);
    const missingBody = await rMissing.json();
    assert.equal(missingBody.ok, false);
    assert.match(missingBody.error, /File not found/i);
    assert.equal(received.length, countBeforeMissing);

    // 3. Extension failure during chunk triggers best-effort upload_abort
    received.length = 0;
    failOnChunkIdx = 1;
    const rFail = await fetch(`http://127.0.0.1:${port}/rpc`, {
      method: 'POST',
      headers: { 'x-silentmcp-token': testToken, 'content-type': 'application/json' },
      body: JSON.stringify({
        action: 'upload_file',
        params: { tabId: 42, filePath: bigFile },
      }),
    });
    assert.equal(rFail.status, 200);
    const failBody = await rFail.json();
    assert.equal(failBody.ok, false);
    assert.match(failBody.error, /Simulated chunk failure/);
    assert.deepEqual(
      received.map((r) => r.msg.action),
      ['upload_begin', 'upload_chunk', 'upload_chunk', 'upload_abort']
    );
    assert.equal(received[3].msg.params.uploadId, received[0].msg.params.uploadId);

    await fetch(`http://127.0.0.1:${port}/shutdown`, {
      method: 'POST',
      headers: { 'x-silentmcp-token': testToken },
    });
  } finally {
    proc.kill();
    fs.rmSync(tmpHome, { recursive: true, force: true });
  }
});

test('fill Lexical background-tab path anchors Selection inside <p>, avoids 4x async duplication, and returns ok:false on editor rollback', async () => {
  const fnSrc = extractFillFunc();
  const rangeTargets = [];
  const pChild = { tagName: 'P' };
  const events = [];
  let mode = 'async_beforeinput';

  const makeLexicalCtx = () => {
    const execCalls = [];
    const el = {
      tagName: 'DIV',
      isContentEditable: true,
      innerText: '',
      textContent: '',
      firstChild: pChild,
      querySelector: (s) => (s.includes('p') ? pChild : null),
      scrollIntoView() {},
      focus() { events.push({ type: 'focus_call' }); },
      getAttribute: (k) => (k === 'contenteditable' ? 'true' : null),
      dispatchEvent(ev) {
        events.push(ev);
        if (mode === 'async_beforeinput' && ev.type === 'beforeinput' && ev.inputType === 'insertText') {
          const txt = ev.data || '';
          setTimeout(() => {
            el.innerText += txt;
            el.textContent += txt;
          }, 15);
        } else if (mode === 'paste_only' && ev.type === 'beforeinput' && ev.inputType === 'insertFromPaste') {
          const txt = ev.dataTransfer?.getData('text/plain') || '';
          setTimeout(() => {
            el.innerText += txt;
            el.textContent += txt;
          }, 10);
        }
        return true;
      },
    };
    class FakeDT {
      constructor() { this.m = new Map(); }
      setData(k, v) { this.m.set(k, v); }
      getData(k) { return this.m.get(k) || ''; }
    }
    class FakeEv { constructor(type, opts = {}) { this.type = type; Object.assign(this, opts); } }
    return {
      el,
      execCalls,
      ctx: {
        document: {
          querySelector: () => el,
          querySelectorAll: () => [el],
          createRange: () => ({
            selectNodeContents(node) { rangeTargets.push(node); },
            collapse() {},
          }),
          execCommand(cmd, _ui, arg) {
            execCalls.push({ cmd, arg });
            if (cmd === 'insertText') {
              el.innerText += String(arg ?? '');
              el.textContent += String(arg ?? '');
              return true;
            }
            return false;
          },
        },
        window: { getSelection: () => ({ removeAllRanges() {}, addRange() {} }) },
        DataTransfer: FakeDT,
        ClipboardEvent: FakeEv,
        InputEvent: FakeEv,
        FocusEvent: FakeEv,
        KeyboardEvent: FakeEv,
        Event: FakeEv,
        HTMLInputElement: class {},
        HTMLTextAreaElement: class {},
        setTimeout,
      },
    };
  };

  // 1. Async Lexical beforeinput(insertText) commits after 15ms -> MUST stop immediately (1x text, NEVER 4x!)
  mode = 'async_beforeinput';
  const env0 = makeLexicalCtx();
  const fn0 = vm.runInNewContext(fnSrc, env0.ctx);
  const res0 = await fn0('[role="dialog"] [role="textbox"]', 'Проходит тест ровно 1 раз!', false, true, 'enter', 'auto');
  assert.equal(res0.ok, true);
  assert.equal(res0.method, 'beforeinput');
  assert.equal(env0.el.textContent, 'Проходит тест ровно 1 раз!');
  assert.equal(env0.execCalls.filter((c) => c.cmd === 'insertText').length, 0, 'Must NOT fall through to execCommand after async beforeinput commit');

  // 2. Lexical accepts async beforeinput(insertFromPaste) when insertText is ignored
  mode = 'paste_only';
  const env1 = makeLexicalCtx();
  env1.ctx.document.execCommand = () => false;
  const fn1 = vm.runInNewContext(fnSrc, env1.ctx);
  const res1 = await fn1('[role="dialog"] [role="textbox"]', 'Hello from background Threads tab!', false, true, 'enter', 'auto');
  assert.equal(res1.ok, true);
  assert.equal(res1.method, 'beforeinput_paste');
  assert.equal(env1.el.textContent, 'Hello from background Threads tab!');
  assert.ok(rangeTargets.includes(pChild), 'Selection must anchor inside deepest <p> child');
  assert.ok(events.some((e) => e.type === 'focusin'));

  // 3. Editor reverts textContent back to empty <p><br></p> -> MUST return ok: false!
  mode = 'revert';
  const env2 = makeLexicalCtx();
  env2.ctx.document.execCommand = () => false;
  Object.defineProperty(env2.el, 'textContent', {
    get: () => '\n',
    set: () => {},
  });
  Object.defineProperty(env2.el, 'innerText', {
    get: () => '\n',
    set: () => {},
  });
  const fn2 = vm.runInNewContext(fnSrc, env2.ctx);
  const res2 = await fn2('[role="dialog"] [role="textbox"]', 'This gets reverted by Lexical', false, true, 'enter', 'auto');
  assert.equal(res2.ok, false);
  assert.match(res2.error, /reverted/i);
  assert.equal(res2.actualLength, 0);
});

test('read_page cssPath generates semantic [role="dialog"] [role="textbox"][contenteditable="true"] selector', () => {
  const fnSrc = extractCaseFunc('read_page', 'limitChars, limitItems');
  const textbox = {
    tagName: 'DIV',
    nodeType: 1,
    id: '',
    isContentEditable: true,
    innerText: '',
    attrs: { role: 'textbox', contenteditable: 'true', 'aria-label': 'Начать ветку' },
    getAttribute(k) { return this.attrs[k] ?? null; },
    closest(s) { return s === '[role="dialog"]' ? { tagName: 'DIV' } : null; },
    getBoundingClientRect: () => ({ width: 320, height: 80 }),
  };
  const ctx = {
    CSS: { escape: (s) => s },
    getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' }),
    location: { href: 'https://www.threads.com/' },
    document: {
      title: 'Threads',
      body: { innerText: 'Threads composer' },
      querySelectorAll(sel) {
        if (sel.includes('a[href]')) return [textbox];
        if (sel === '[role="dialog"] [role="textbox"][contenteditable="true"]') return [textbox];
        if (sel === '[role="textbox"][contenteditable="true"]') return [textbox, {}]; // non-unique outside dialog!
        return [];
      },
    },
  };
  const fn = vm.runInNewContext(fnSrc, ctx);
  const res = fn(4000, 50);
  assert.equal(res.interactiveCount, 1);
  assert.equal(res.interactive[0].selector, '[role="dialog"] [role="textbox"][contenteditable="true"]');
});

test('fill supports index parameter to target the N-th matching input or textbox', async () => {
  const fnSrc = extractFillFunc();
  const makeInput = () => ({
    tagName: 'INPUT',
    value: '',
    isContentEditable: false,
    scrollIntoView() {},
    focus() {},
    getAttribute: () => null,
    dispatchEvent: () => true,
  });
  const first = makeInput();
  const second = makeInput();
  class FakeEv { constructor(type, opts = {}) { this.type = type; Object.assign(this, opts); } }
  const ctx = {
    document: {
      querySelectorAll: (s) => (s === 'input.field' ? [first, second] : []),
    },
    InputEvent: FakeEv,
    FocusEvent: FakeEv,
    KeyboardEvent: FakeEv,
    Event: FakeEv,
    HTMLInputElement: class {},
    HTMLTextAreaElement: class {},
    setTimeout,
  };
  const fn = vm.runInNewContext(fnSrc, ctx);
  const res = await fn('input.field', 'Second field value', false, true, 'enter', 'auto', 1);
  assert.equal(res.ok, true);
  assert.equal(first.value, '');
  assert.equal(second.value, 'Second field value');
});

test('v1.5.0 press_key dispatches repeated ArrowDown + keyCode and finds Shadow DOM target', async () => {
  const fnSrc = extractCaseFunc('press_key', 'k, sel, ctrl, meta, shift, alt, times', true);
  const dispatched = [];
  const shadowInput = {
    tagName: 'INPUT',
    focus() { dispatched.push('focus'); },
    dispatchEvent(ev) { dispatched.push(`${ev.type}:${ev.key}:${ev.keyCode}`); return true; },
  };
  const hostEl = {
    shadowRoot: {
      querySelectorAll: (s) => (s === '#cat-input' ? [shadowInput] : []),
    },
  };
  class FakeKeyEv { constructor(type, opts = {}) { this.type = type; Object.assign(this, opts); } }
  const ctx = {
    document: {
      querySelector: () => null,
      querySelectorAll: (s) => (s === '*' ? [hostEl] : []),
    },
    KeyboardEvent: FakeKeyEv,
    setTimeout,
  };
  const fn = vm.runInNewContext(fnSrc, ctx);
  const res = await fn('ArrowDown', '#cat-input', false, false, false, false, 3);
  assert.equal(res.ok, true);
  assert.equal(res.repeat, 3);
  assert.equal(dispatched.filter((x) => x === 'keydown:ArrowDown:40').length, 3);
  assert.equal(dispatched.filter((x) => x === 'keyup:ArrowDown:40').length, 3);
});

test('v1.5.0 select_option handles BOTH native <select> and custom SPA portal dropdowns', async () => {
  const fnSrc = extractCaseFunc('select_option', 'sel, val, lbl, waitMs', true);
  class FakeEv { constructor(type, opts = {}) { this.type = type; Object.assign(this, opts); } }

  // 1) Native <select>
  const nativeEvents = [];
  const nativeSelect = {
    tagName: 'SELECT',
    value: 'games',
    options: [
      { value: 'games', text: 'Games' },
      { value: 'lifestyle', text: 'Lifestyle & Wellness' },
    ],
    dispatchEvent(ev) { nativeEvents.push(ev.type); return true; },
  };
  const fn1 = vm.runInNewContext(fnSrc, {
    document: { querySelector: () => nativeSelect, querySelectorAll: () => [] },
    Event: FakeEv, PointerEvent: FakeEv, MouseEvent: FakeEv, setTimeout, Date,
  });
  const r1 = await fn1('#cat', null, 'Lifestyle', 500);
  assert.equal(r1.ok, true);
  assert.equal(r1.mode, 'native_select');
  assert.equal(nativeSelect.value, 'lifestyle');
  assert.deepEqual(nativeEvents, ['input', 'change']);

  // 2) Custom SPA Portal dropdown ([role="listbox"] [role="option"] appears asynchronously after click)
  let portalOpen = false;
  let optionClicked = false;
  const portalOption = {
    innerText: 'Lifestyle',
    getAttribute: (a) => (a === 'data-value' ? 'cat_life' : null),
    scrollIntoView() {},
    dispatchEvent() { return true; },
    click() { optionClicked = true; },
  };
  const triggerInput = {
    tagName: 'INPUT',
    scrollIntoView() {},
    focus() {},
    dispatchEvent() { return true; },
    click() { setTimeout(() => { portalOpen = true; }, 40); },
  };
  const fn2 = vm.runInNewContext(fnSrc, {
    document: {
      querySelector: (s) => (s === '#categoryLevel > input' ? triggerInput : null),
      querySelectorAll: (s) => (s.includes('[role="option"]') && portalOpen ? [portalOption] : []),
    },
    Event: FakeEv, PointerEvent: FakeEv, MouseEvent: FakeEv, setTimeout, Date,
  });
  const r2 = await fn2('#categoryLevel > input', null, 'Lifestyle', 800);
  assert.equal(r2.ok, true);
  assert.equal(r2.mode, 'portal_dropdown');
  assert.equal(r2.value, 'cat_life');
  assert.equal(optionClicked, true);
});

test('v1.5.0 wait_for supports urlIncludes and Shadow DOM selector discovery', async () => {
  const fnSrc = extractCaseFunc('wait_for', 'sel, txt, urlSub, timeout, waitGone, requireVis', false);
  const loc = { href: 'https://developer.amazon.com/apps/new' };
  let shadowReady = false;
  setTimeout(() => {
    loc.href = 'https://developer.amazon.com/apps/amzn1.devportal.mobileapp.123';
    shadowReady = true;
  }, 50);
  const shadowBtn = {
    getBoundingClientRect: () => ({ width: 80, height: 30 }),
  };
  const host = {
    shadowRoot: {
      querySelectorAll: (s) => (s === '.save-ok' && shadowReady ? [shadowBtn] : []),
    },
  };
  const fn = vm.runInNewContext(fnSrc, {
    location: loc,
    document: {
      body: { innerText: 'Saved successfully' },
      querySelectorAll: (s) => (s === '*' ? [host] : []),
    },
    getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' }),
    setInterval, clearInterval, Date, Promise,
  });
  const res = await fn('.save-ok', 'Saved', 'amzn1.devportal.mobileapp', 1000, false, true);
  assert.equal(res.found, true);
  assert.match(res.url, /amzn1\.devportal\.mobileapp\.123/);
});

test('v1.5.0 read_links extracts Shadow DOM hrefs, filters by hrefIncludes, and skips javascript:', () => {
  const fnSrc = extractCaseFunc('read_links', 'hrefSub, textSub, maxLinks', false);
  const a1 = { href: 'https://developer.amazon.com/apps/amzn1.devportal.mobileapp.001', innerText: 'App One' };
  const a2 = { href: 'https://developer.amazon.com/apps/amzn1.devportal.mobileapp.002', innerText: 'App Two' };
  const bad = { href: 'javascript:void(0)', innerText: 'Noop' };
  const other = { href: 'https://developer.amazon.com/docs', innerText: 'Docs' };
  const shadowHost = {
    shadowRoot: {
      querySelectorAll: (s) => (s.includes('a[href]') ? [a2] : []),
    },
  };
  const fn = vm.runInNewContext(fnSrc, {
    location: { href: 'https://developer.amazon.com/apps' },
    document: {
      querySelectorAll: (s) => (s === '*' ? [shadowHost] : [a1, a1, bad, other]),
    },
  });
  const res = fn('amzn1.devportal.mobileapp', '', 50);
  assert.equal(res.count, 2);
  assert.deepEqual(Array.from(res.links.map((x) => x.text)), ['App One', 'App Two']);
});

test('v1.5.0 read_table extracts structured SPA [role="grid"] headers, cells, and row links', () => {
  const fnSrc = extractCaseFunc('read_table', 'sel, maxRows', false);
  const row1 = {
    querySelectorAll: (q) => {
      if (q.includes('gridcell')) return [{ innerText: 'Sizmrebi' }, { innerText: 'LIVE' }];
      if (q === 'a[href]') return [{ href: 'https://store.example/app/123', innerText: 'Open' }];
      return [];
    },
  };
  const grid = {
    tagName: 'DIV',
    querySelectorAll: (q) => {
      if (q === '[role="columnheader"]') return [{ innerText: 'App Name' }, { innerText: 'Status' }];
      if (q === '[role="row"]') return [row1];
      return [];
    },
  };
  const fn = vm.runInNewContext(fnSrc, {
    location: { href: 'https://store.example/apps' },
    document: {
      querySelectorAll: (s) => (s.includes('[role="grid"]') ? [grid] : []),
    },
  });
  const res = fn('', 50);
  assert.equal(res.ok, true);
  assert.deepEqual(Array.from(res.headers), ['App Name', 'Status']);
  assert.equal(res.rowCount, 1);
  assert.deepEqual(Array.from(res.rows[0].cells), ['Sizmrebi', 'LIVE']);
  assert.equal(res.rows[0].links[0].href, 'https://store.example/app/123');
});

test('v1.5.0 security invariant: zero eval/new Function/debugger permissions in extension', () => {
  const bg = fs.readFileSync(path.join(repoRoot, 'extension', 'background.js'), 'utf8');
  const mf = JSON.parse(fs.readFileSync(path.join(repoRoot, 'extension', 'manifest.json'), 'utf8'));
  assert.equal(mf.version, '1.5.0');
  assert.ok(!mf.permissions.includes('debugger'));
  assert.ok(!/\beval\s*\(|new\s+Function\s*\(/.test(bg));
});
