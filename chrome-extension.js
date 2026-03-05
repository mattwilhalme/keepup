// ============================================================
// chrome-extension/manifest.json
// ============================================================
{
  "manifest_version": 3,
  "name": "KeepUp",
  "version": "1.0.0",
  "description": "Save any news article to your KeepUp story threads",
  "permissions": ["activeTab", "storage"],
  "action": {
    "default_popup": "popup.html",
    "default_icon": {
      "16": "icon16.png",
      "48": "icon48.png",
      "128": "icon128.png"
    }
  }
}

// ============================================================
// chrome-extension/popup.html
// ============================================================
<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <style>
    * { margin: 0; padding: 0; box-sizing: border-box; }
    body {
      width: 280px;
      font-family: -apple-system, sans-serif;
      background: #faf9f7;
      padding: 16px;
    }
    .logo {
      font-size: 16px;
      font-weight: 800;
      color: #1a1a1a;
      margin-bottom: 14px;
      letter-spacing: -0.02em;
    }
    .logo span { color: #c9a96e; }
    .url-preview {
      font-size: 11px;
      color: #888;
      margin-bottom: 12px;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    button {
      width: 100%;
      padding: 10px;
      background: #1a1a1a;
      color: #fff;
      border: none;
      border-radius: 6px;
      font-size: 13px;
      font-weight: 600;
      cursor: pointer;
    }
    button:disabled { opacity: 0.5; cursor: default; }
    .result {
      margin-top: 10px;
      padding: 10px 12px;
      border-radius: 6px;
      font-size: 13px;
      font-weight: 500;
      display: none;
    }
    .result.success { background: #d4edda; color: #155724; display: block; }
    .result.error { background: #f8d7da; color: #721c24; display: block; }
    .token-section { margin-top: 12px; }
    .token-section input {
      width: 100%;
      padding: 8px 10px;
      border: 1px solid #e8e4de;
      border-radius: 5px;
      font-size: 12px;
      margin-top: 4px;
      background: #fff;
    }
    .token-label { font-size: 11px; color: #888; }
  </style>
</head>
<body>
  <div class="logo">Keep<span>Up</span></div>
  <div class="url-preview" id="urlPreview">Loading...</div>
  <button id="saveBtn">Save to KeepUp</button>
  <div class="result" id="result"></div>
  <div class="token-section">
    <div class="token-label">Capture Token</div>
    <input type="password" id="tokenInput" placeholder="Paste from KeepUp Settings" />
  </div>
  <script src="popup.js"></script>
</body>
</html>

// ============================================================
// chrome-extension/popup.js
// ============================================================
const KEEPUP_URL = "https://yourdomain.com";

const saveBtn = document.getElementById("saveBtn");
const result = document.getElementById("result");
const urlPreview = document.getElementById("urlPreview");
const tokenInput = document.getElementById("tokenInput");

// Load saved token
chrome.storage.local.get(["keepup_token"], (data) => {
  if (data.keepup_token) tokenInput.value = data.keepup_token;
});

// Get current tab URL
chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
  const url = tabs[0]?.url || "";
  urlPreview.textContent = url;
  urlPreview.title = url;
});

saveBtn.addEventListener("click", async () => {
  const token = tokenInput.value.trim();
  if (!token) {
    showResult("error", "Enter your capture token first");
    return;
  }

  // Save token for next time
  chrome.storage.local.set({ keepup_token: token });

  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.url) return;

  saveBtn.disabled = true;
  saveBtn.textContent = "Saving...";

  try {
    const res = await fetch(`${KEEPUP_URL}/api/capture`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Authorization": `Bearer ${token}`,
      },
      body: JSON.stringify({ url: tab.url, title: tab.title }),
    });
    const data = await res.json();

    if (data.success) {
      showResult("success", data.message);
    } else {
      showResult("error", data.error || "Something went wrong");
    }
  } catch {
    showResult("error", "Could not reach KeepUp");
  } finally {
    saveBtn.disabled = false;
    saveBtn.textContent = "Save to KeepUp";
  }
});

function showResult(type, message) {
  result.className = `result ${type}`;
  result.textContent = type === "success" ? `✓ ${message}` : `✗ ${message}`;
}
