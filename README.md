# SilentMCP — AI Browser Bridge

Connect local AI agents (**Antigravity, Claude Code, Cursor, Codex, OpenClaw**, and any MCP client) to Chrome & Microsoft Edge **without** the `"Chrome is being controlled by automated test software"` banner and **without** constant remote-debugging permission popups.

- **Zero Automation Banner:** Uses official Manifest V3 `nativeMessaging` + `scripting` APIs (no `chrome.debugger`).
- **Zero Remote Code:** 100% bundled declarative actions — zero `eval()`, zero `new Function()`.
- **100% Local & Private:** Communicates strictly over `127.0.0.1` with a `0600` per-machine token. Zero telemetry, zero external servers.
- **Built-in User Control:** One-click Master Pause toggle, live activity log, pinned-tab protection, and customizable Domain Blocklist.

## What's New in v1.3.0
- **16 Declarative MCP Tools:** Exposes `silentmcp_hover`, `silentmcp_scroll` (with CSS selector support), `silentmcp_wait_for` (including `gone: true` to wait until loaders disappear), `silentmcp_navigate`, `silentmcp_close_tab`, and `silentmcp_capture_tab` over JSON-RPC stdio.
- **Open Shadow DOM Inspection:** `read_page` now traverses open Shadow DOM roots (depth 5) so modern Web Components (Google Flow, Angular Material, Meta Business Suite) surface buttons and inputs cleanly.
- **Hardened Navigation Guard:** Blocks `javascript:`, `vbscript:`, and `data:` protocols in `open_tab` / `navigate_tab`.

## What's New in v1.2.1
- **Automatic Hourly Self-Update:** Checks Chrome Web Store automatically every 60 minutes via `chrome.alarms` → `chrome.runtime.requestUpdateCheck()` + `onUpdateAvailable` reload (also callable on demand via `silentmcp_check_update`).

## What's New in v1.2.0
- **Zero-Click Self-Update:** `check_update` action (`chrome.runtime.requestUpdateCheck()`) + `chrome.runtime.onUpdateAvailable` auto-reload so all machines stay up to date automatically after each Chrome Web Store release (`silentmcp_check_update` MCP tool).

## What's New in v1.1.0
- **Rich `contentEditable` Support (Angular, ProseMirror, Slate, Lexical):** 3-tier `fill` cascade (`execCommand('insertText')` → `ClipboardEvent('paste')` → `textContent` fallback) with `clear`, `submit_key` (`enter`/`ctrl+enter`/`meta+enter`), and `actualLength` verification.
- **Full Pointer/Mouse Click Sequence:** Dispatches `pointerdown → mousedown → focus → pointerup → mouseup → click` for modern UI libraries.
- **New Zero-Eval Declarative Tools:** `silentmcp_press_key`, `silentmcp_select_option`, `silentmcp_get_meta`.
- **Protocol Safety & Automated Tests:** Blocks `javascript:`/`vbscript:` navigation URLs; covered by `node --test tests/companion.test.mjs`.

## Quick Setup
1. Install **SilentMCP — AI Browser Bridge** from the Chrome Web Store (`ID: fpdeenjmgchnobcpoohechbapncigjid`).
2. Run the local companion installer (Node.js 20+, macOS/Linux):
   ```bash
   node companion/install.mjs fpdeenjmgchnobcpoohechbapncigjid
   ```
3. Add `silentmcp-mcp.mjs` to your MCP configuration.

## Privacy Policy
Read our zero-telemetry Privacy Policy: [https://smolgrad.github.io/silentmcp/privacy.html](https://smolgrad.github.io/silentmcp/privacy.html)
