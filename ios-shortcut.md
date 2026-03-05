# KeepUp iOS Shortcut

## What This Does
Adds KeepUp to your iPhone share sheet. When reading any article,
tap Share → KeepUp to save it to your followed stories.

---

## Building the Shortcut (Step by Step)

Open the Shortcuts app on your iPhone and create a new shortcut.

### Actions in order:

**1. Receive input**
- Action: "Receive" 
- Input type: URLs
- If there's no input: Stop and respond with "No URL provided"

**2. Get contents of URL** (optional but recommended — grabs page title)
- Action: "Get Contents of URL"
- URL: Shortcut Input
- Method: GET
- This gives you the raw HTML

**3. Get title from HTML** (optional)
- Action: "Get text from input" → look for og:title pattern
- OR skip steps 2-3 and just send the URL without a title (the API will fetch it)

**4. Get Dictionary from Input** — build the request body
- Action: "Dictionary"
- Add key: "url" → Value: Shortcut Input
- Add key: "title" → Value: (title from step 3, or leave empty)

**5. Get Contents of URL** — the actual API call
- Action: "Get Contents of URL"
- URL: https://yourdomain.com/api/capture
- Method: POST
- Headers:
  - Content-Type: application/json
  - Authorization: Bearer YOUR_CAPTURE_TOKEN_HERE
- Request Body: JSON → select the dictionary from step 4

**6. Get Dictionary from Input**
- Action: "Get Dictionary from Input"
- Input: Contents of URL (from step 5)

**7. Get value from Dictionary**
- Action: "Get Value for Key"  
- Key: message
- Dictionary: Dictionary (from step 6)

**8. Show notification**
- Action: "Show Notification"
- Title: KeepUp ✓
- Body: Value (from step 7)

---

## Getting Your Capture Token

1. Log into KeepUp at yourdomain.com
2. Go to Settings
3. Copy your Capture Token
4. Paste it into step 5 above (replace YOUR_CAPTURE_TOKEN_HERE)

---

## Distributing the Shortcut

Once built, share it via:
- Shortcut menu → Share → Copy iCloud Link
- Post that link on your site's /settings page
- Users tap link → "Add Shortcut" → paste their token

---

## JSON reference for the API call

POST https://yourdomain.com/api/capture
Content-Type: application/json
Authorization: Bearer {capture_token}

{
  "url": "https://reuters.com/article/...",
  "title": "Boeing faces new Senate hearing"  // optional
}

Response:
{
  "success": true,
  "status": "matched",                        // or "queued"
  "thread_title": "Boeing Whistleblower Case",
  "message": "Added to \"Boeing Whistleblower Case\""
}
