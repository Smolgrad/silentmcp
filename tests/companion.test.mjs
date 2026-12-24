import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '..');
const mcpScript = path.join(repoRoot, 'companion', 'silentmcp-mcp.mjs');
const manifestPath = path.join(repoRoot, 'extension', 'manifest.json');
const bgPath = path.join(repoRoot, 'extension', 'background.js');

function extractFillFunc() {
  const src = fs.readFileSync(bgPath, 'utf8');
  const start = src.indexOf('case "fill":');
  assert.ok(start > 0, 'case "fill" not found');
  const funcMarker = 'func: (sel, val, doSubmit, doClear, subKey) => {';
  const fStart = src.indexOf(funcMarker, start);
  assert.ok(fStart > 0, 'fill func signature not found');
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
  assert.ok(end > openBrace, 'fill func body closing brace not found');
  return `(sel, val, doSubmit, doClear, subKey) => ${src.slice(openBrace, end + 1)}`;
}

function makeFakeEditable({ execCommandOk = true, execCommandInserts = true, pasteInserts = false, initial = 'old' } = {}) {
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
          el.innerText = String(arg ?? '');
          el.textContent = String(arg ?? '');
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
  };
  return { el, events, execCalls, ctx };
}

test('extension manifest v3 is v1.3.0 without debugger or eval', () => {
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  assert.equal(manifest.manifest_version, 3);
  assert.equal(manifest.version, '1.3.0');
  assert.ok(!manifest.permissions.includes('debugger'), 'Must never request chrome.debugger');
  assert.ok(manifest.permissions.includes('nativeMessaging'));
  const rawBg = fs.readFileSync(bgPath, 'utf8');
  assert.ok(rawBg.includes('const VERSION = "1.3.0"'));
  assert.ok(rawBg.includes('Blocked unsafe URL protocol'));
  assert.ok(rawBg.includes('javascript|vbscript|data'));
  assert.ok(rawBg.includes('queryAllDeep'));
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

test('fill uses execCommand insertText for contentEditable (Google Flow / Angular / ProseMirror)', () => {
  const fnSrc = extractFillFunc();
  const { events, execCalls, ctx } = makeFakeEditable({ execCommandOk: true, execCommandInserts: true });
  const fn = vm.runInNewContext(fnSrc, ctx);
  const res = fn('div[contenteditable]', 'Golden sunset over mountains', true, true, 'ctrl+enter');
  assert.equal(res.ok, true);
  assert.equal(res.contentEditable, true);
  assert.equal(res.method, 'execCommand');
  assert.equal(res.actualLength, 'Golden sunset over mountains'.length);
  assert.deepEqual(execCalls.map((c) => c.cmd), ['delete', 'insertText']);
  assert.ok(events.some((e) => e.type === 'beforeinput' && e.inputType === 'insertText'));
  assert.ok(events.some((e) => e.type === 'input' && e.inputType === 'insertText'));
  assert.ok(events.some((e) => e.type === 'keydown' && e.key === 'Enter' && e.ctrlKey === true));
});

test('fill falls back to ClipboardEvent paste when execCommand returns false', () => {
  const fnSrc = extractFillFunc();
  const { el, ctx } = makeFakeEditable({ execCommandOk: false, execCommandInserts: false, pasteInserts: true });
  const fn = vm.runInNewContext(fnSrc, ctx);
  const res = fn('div[contenteditable]', 'Pasted prompt text', false, true, 'enter');
  assert.equal(res.ok, true);
  assert.equal(res.method, 'paste');
  assert.equal(el.textContent, 'Pasted prompt text');
});

test('fill falls back to textContent when execCommand and paste both fail', () => {
  const fnSrc = extractFillFunc();
  const { el, events, ctx } = makeFakeEditable({ execCommandOk: false, execCommandInserts: false, pasteInserts: false });
  const fn = vm.runInNewContext(fnSrc, ctx);
  const res = fn('div[contenteditable]', 'Direct fallback text', false, true, 'enter');
  assert.equal(res.ok, true);
  assert.equal(res.method, 'textContent');
  assert.equal(el.textContent, 'Direct fallback text');
  assert.ok(events.some((e) => e.type === 'change'));
});

test('silentmcp-mcp v1.3.0 exposes all 16 declarative tools over JSON-RPC stdio', async () => {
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
  assert.equal(lines[0].result.serverInfo.version, '1.3.0');
  const toolNames = lines[1].result.tools.map((t) => t.name);
  assert.equal(toolNames.length, 16);
  for (const req of [
    'silentmcp_tabs', 'silentmcp_open', 'silentmcp_navigate', 'silentmcp_close_tab',
    'silentmcp_read', 'silentmcp_click', 'silentmcp_hover', 'silentmcp_scroll',
    'silentmcp_wait_for', 'silentmcp_capture_tab', 'silentmcp_fill', 'silentmcp_press_key',
    'silentmcp_select_option', 'silentmcp_get_meta', 'silentmcp_check_update', 'silentmcp_extract',
  ]) {
    assert.ok(toolNames.includes(req), `Missing MCP tool: ${req}`);
  }
  assert.equal(lines[2].error.code, -32601);
});

test('silentmcp-host enforces per-machine token and answers /health cleanly', async () => {
  const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'smcp-test-'));
  const stateDir = path.join(tmpHome, '.silentmcp');
  fs.mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  const testToken = 'test-token-0123456789abcdef';
  fs.writeFileSync(path.join(stateDir, 'bridge.token'), testToken, { mode: 0o600 });
  const port = 19456;
  const hostScript = path.join(repoRoot, 'companion', 'silentmcp-host.mjs');
  const proc = spawn(process.execPath, [hostScript], {
    env: { ...process.env, HOME: tmpHome, SILENTMCP_PORT: String(port), SILENTMCP_BROWSER: 'chrome' },
    stdio: ['pipe', 'pipe', 'pipe'],
  });

  await new Promise((r) => setTimeout(r, 300));
  try {
    const r401 = await fetch(`http://127.0.0.1:${port}/health`);
    assert.equal(r401.status, 401, 'Missing token must return 401');

    const hello = Buffer.from(JSON.stringify({ type: 'hello', version: '1.1.0', extensionId: 'testext' }), 'utf8');
    const hdr = Buffer.alloc(4);
    hdr.writeUInt32LE(hello.length, 0);
    proc.stdin.write(Buffer.concat([hdr, hello]));
    await new Promise((r) => setTimeout(r, 150));

    const r200 = await fetch(`http://127.0.0.1:${port}/health`, {
      headers: { 'x-silentmcp-token': testToken },
    });
    assert.equal(r200.status, 200);
    const body = await r200.json();
    assert.equal(body.ok, true);
    assert.equal(body.extension.connected, true);
    assert.equal(body.extension.version, '1.1.0');

    await fetch(`http://127.0.0.1:${port}/shutdown`, {
      method: 'POST',
      headers: { 'x-silentmcp-token': testToken },
    });
  } finally {
    proc.kill();
    fs.rmSync(tmpHome, { recursive: true, force: true });
  }
});
