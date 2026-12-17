# SilentMCP — AI Browser Bridge

Connect local AI agents (**Antigravity, Claude Code, Cursor, Codex, OpenClaw**, and any MCP client) to Chrome & Microsoft Edge **without** the `"Chrome is being controlled by automated test software"` banner and **without** constant remote-debugging permission popups.

- **Zero Automation Banner:** Uses official Manifest V3 `nativeMessaging` + `scripting` APIs (no `chrome.debugger`).
- **Zero Remote Code:** 100% bundled declarative actions — zero `eval()`, zero `new Function()`.
- **100% Local & Private:** Communicates strictly over `127.0.0.1` with a `0600` per-machine token. Zero telemetry, zero external servers.
- **Built-in User Control:** One-click Master Pause toggle, live activity log, pinned-tab protection, and customizable Domain Blocklist.

## Quick Setup
1. Install **SilentMCP — AI Browser Bridge** from the Chrome Web Store (`ID: fpdeenjmgchnobcpoohechbapncigjid`).
2. Run the local companion installer (Node.js 20+, macOS/Linux):
   ```bash
   node companion/install.mjs fpdeenjmgchnobcpoohechbapncigjid
   ```
3. Add `silentmcp-mcp.mjs` to your MCP configuration.

## Privacy Policy
Read our zero-telemetry Privacy Policy: [https://smolgrad.github.io/silentmcp/privacy.html](https://smolgrad.github.io/silentmcp/privacy.html)
