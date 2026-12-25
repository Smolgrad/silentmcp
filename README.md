# SilentMCP — AI Browser Bridge

Connect local AI agents (**Antigravity, Claude Code, Cursor, Codex, OpenClaw**, and any MCP client) to Chrome & Microsoft Edge **without** the `"Chrome is being controlled by automated test software"` banner and **without** constant remote-debugging permission popups.

- **Zero Automation Banner:** Uses official Manifest V3 `nativeMessaging` + `scripting` APIs (no `chrome.debugger`).
- **Zero Remote Code:** 100% bundled declarative actions — zero `eval()`, zero `new Function()`.
- **100% Local & Private:** Communicates strictly over `127.0.0.1` with a `0600` per-machine token. Zero telemetry, zero external servers.
- **Built-in User Control:** One-click Master Pause toggle, live activity log, pinned-tab protection, and customizable Domain Blocklist.

## What's New in v1.4.2
- **Indexed `silentmcp_fill` (`index`):** Target the N-th matching element (`index: 0, 1, 2...`) when multiple inputs or rich textboxes share the same CSS selector (e.g., YouTube Studio Title vs Description or multi-composer modals).
- **Polymer / YouTube Studio Menu Support:** Added `tp-yt-paper-item` and `ytd-menu-service-item-renderer` to `read_page` and `click --text` for reliable interaction with YouTube and Polymer dropdown menus.

## What's New in v1.4.1
- **Async Lexical Anti-Duplication in `silentmcp_fill`:** Awaits a short DOM settle (`45ms`) after each rich-editor tier (`beforeinput` → `execCommand` → `insertFromPaste` → `paste` → `textContent`) before checking `textMatched()`, preventing 4× text duplication in async Lexical editors (Threads / Instagram / Facebook).
- **Dropdown Menu Items in `read_page` & `click`:** Includes `[role="menuitem"]`, `[role="menuitemradio"]`, `[role="menuitemcheckbox"]`, and `[role="option"]` so dropdown/popover menu actions can be read and clicked by text cleanly.

## What's New in v1.4.0
- **Background File Upload (`silentmcp_upload_file` — MCP tool #17):** Upload local files (up to 50 MB) directly to `<input type="file">` or drag-and-drop zones with zero OS file picker and zero focus steal, using automatic 450 KB chunked Native Messaging (`upload_begin` → `upload_chunk` → `upload_commit` / `upload_abort`) and in-page `DataTransfer` + `File` injection.
- **Hidden File Input Discovery & Deep Shadow DOM Fallback:** `read_page` now surfaces hidden `<input type="file">` elements (`hiddenFileInput: true`, `accept`, `multiple`), and `click`, `hover`, `scroll`, and `fill` automatically fall back to open Shadow DOM traversal (`queryAllDeep`).
- **Lexical / Draft.js Background-Tab `fill` & `typing_mode`:** Anchors `Selection` inside Lexical's deepest `<p>` child, dispatches `FocusEvent` + `beforeinput(insertFromPaste, dataTransfer)` + `ClipboardEvent('paste')`, supports `auto`/`paste`/`chars` modes, and honestly returns `ok: false` if a controlled editor reverts inserted text.
- **Semantic Dialog-Aware Selectors in `read_page`:** Generates unique `[role="dialog"] [role="textbox"][contenteditable="true"]` / `[aria-label]` selectors instead of fragile bare `div > div:nth-of-type(...)` paths.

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
