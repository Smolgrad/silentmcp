function render(resp) {
  if (!resp || !resp.ok) return;
  const { config, status, extensionId } = resp;
  const connected = !!status.connected;
  document.getElementById("toggleEnabled").checked = config.enabled !== false;
  document.getElementById("statusCard").className = connected ? "status-card" : "status-card off";
  document.getElementById("statusDot").className = connected ? "pulse on" : "pulse";
  document.getElementById("statusText").textContent = connected
    ? "Connected to Local AI Agent"
    : (config.enabled === false ? "Paused by user" : "Waiting for local MCP host");
  document.getElementById("statusMeta").textContent = connected
    ? `Host: ${config.hostName} · Zero automation banner`
    : (status.lastError || `Run local MCP host (${config.hostName}) to connect`);
  document.getElementById("reqCount").textContent = String(status.requestCount || 0);
  document.getElementById("hostName").value = config.hostName || "dev.silentmcp.bridge";
  document.getElementById("blockedDomains").value = (config.blockedDomains || []).join("\n");
  document.getElementById("extId").textContent = `Extension ID: ${extensionId}`;

  const ul = document.getElementById("logList");
  const logs = status.recentActions || [];
  if (!logs.length) {
    ul.innerHTML = `<li class="empty">Waiting for your AI agent…</li>`;
  } else {
    ul.innerHTML = "";
    for (const item of logs) {
      const li = document.createElement("li");
      const act = document.createElement("span");
      act.className = "act";
      act.textContent = item.action;
      const det = document.createElement("span");
      det.className = "det";
      det.textContent = item.detail || new Date(item.ts).toLocaleTimeString();
      li.append(act, det);
      ul.appendChild(li);
    }
  }
}

function loadState() {
  chrome.runtime.sendMessage({ type: "get_state" }, render);
}

document.getElementById("toggleEnabled").addEventListener("change", (e) => {
  chrome.runtime.sendMessage({ type: "set_enabled", enabled: e.target.checked }, () => setTimeout(loadState, 300));
});

document.getElementById("reconnectBtn").addEventListener("click", () => {
  chrome.runtime.sendMessage({ type: "reconnect" }, () => setTimeout(loadState, 350));
});

document.getElementById("saveBtn").addEventListener("click", () => {
  const hostName = document.getElementById("hostName").value.trim() || "dev.silentmcp.bridge";
  const blockedDomains = document.getElementById("blockedDomains").value.split("\n").map((s) => s.trim()).filter(Boolean);
  chrome.runtime.sendMessage({ type: "save_settings", hostName, blockedDomains }, () => setTimeout(loadState, 350));
});

loadState();
