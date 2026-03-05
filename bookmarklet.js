// ============================================================
// KEEPUP BOOKMARKLET
// Minify this and prepend with javascript: to create bookmarklet
// Or host capture.js and load it dynamically
// ============================================================

(function() {
  const KEEPUP_URL = "https://yourdomain.com";
  const TOKEN_KEY = "keepup_token";

  // Get or prompt for token
  let token = localStorage.getItem(TOKEN_KEY);
  if (!token) {
    token = prompt("Enter your KeepUp capture token (from Settings):");
    if (!token) return;
    localStorage.setItem(TOKEN_KEY, token);
  }

  // Build overlay
  const overlay = document.createElement("div");
  overlay.id = "__keepup_overlay";
  overlay.style.cssText = `
    position:fixed;bottom:24px;right:24px;z-index:999999;
    background:#1a1a1a;color:#fff;padding:14px 18px;border-radius:10px;
    font-family:-apple-system,sans-serif;font-size:14px;font-weight:500;
    box-shadow:0 4px 24px rgba(0,0,0,0.4);min-width:220px;
    transition:opacity 0.3s;
  `;
  overlay.textContent = "Saving to KeepUp...";
  document.body.appendChild(overlay);

  fetch(`${KEEPUP_URL}/api/capture`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Authorization": `Bearer ${token}`,
    },
    body: JSON.stringify({
      url: window.location.href,
      title: document.querySelector('meta[property="og:title"]')?.getAttribute("content")
             || document.title || "",
    }),
  })
  .then(r => r.json())
  .then(data => {
    if (data.error === "Invalid token") {
      localStorage.removeItem(TOKEN_KEY);
      overlay.textContent = "⚠️ Invalid token — removed. Try again.";
    } else {
      overlay.style.background = data.success ? "#2d8a4e" : "#c0392b";
      overlay.textContent = data.success
        ? `✓ ${data.message}`
        : `✗ ${data.error || "Something went wrong"}`;
    }
    setTimeout(() => overlay.remove(), 3000);
  })
  .catch(() => {
    overlay.style.background = "#c0392b";
    overlay.textContent = "✗ Could not reach KeepUp";
    setTimeout(() => overlay.remove(), 3000);
  });
})();
