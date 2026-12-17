#!/usr/bin/env node
// One-command installer for SilentMCP Native Messaging Host (macOS & Linux)
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const extId = process.argv[2];
if (!extId || !/^[a-p]{32}$/.test(extId)) {
  console.error("Usage: node companion/install.mjs <32-char-chrome-extension-id>");
  process.exit(1);
}

const here = path.dirname(fileURLToPath(import.meta.url));
const hostScript = path.join(here, "silentmcp-host.mjs");
const stateDir = path.join(os.homedir(), ".silentmcp");
const binDir = path.join(os.homedir(), ".local", "bin");
fs.mkdirSync(stateDir, { recursive: true, mode: 0o700 });
fs.mkdirSync(binDir, { recursive: true });

const tokenFile = path.join(stateDir, "bridge.token");
if (!fs.existsSync(tokenFile)) {
  fs.writeFileSync(tokenFile, crypto.randomBytes(24).toString("hex"), { mode: 0o600 });
}

const wrapper = path.join(binDir, "silentmcp-host");
fs.writeFileSync(wrapper, `#!/bin/sh\nexec "${process.execPath}" "${hostScript}" "$@"\n`, { mode: 0o755 });

const manifest = {
  name: "dev.silentmcp.bridge",
  description: "SilentMCP AI Browser Bridge Native Messaging Host",
  path: wrapper,
  type: "stdio",
  allowed_origins: [`chrome-extension://${extId}/`],
};

const targets = process.platform === "darwin"
  ? [
      path.join(os.homedir(), "Library/Application Support/Google/Chrome/NativeMessagingHosts"),
      path.join(os.homedir(), "Library/Application Support/Microsoft Edge/NativeMessagingHosts"),
    ]
  : [
      path.join(os.homedir(), ".config/google-chrome/NativeMessagingHosts"),
      path.join(os.homedir(), ".config/microsoft-edge/NativeMessagingHosts"),
    ];

for (const dir of targets) {
  fs.mkdirSync(dir, { recursive: true });
  const dst = path.join(dir, "dev.silentmcp.bridge.json");
  fs.writeFileSync(dst, JSON.stringify(manifest, null, 2) + "\n", { mode: 0o644 });
  console.log("Installed Native Messaging Host:", dst);
}
console.log("Done! Click 'Reconnect Bridge' inside the SilentMCP popup.");
