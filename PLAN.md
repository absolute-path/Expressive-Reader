# EchoCast — 6-Phase Roadmap

**EchoCast** is a Manifest V3 Chrome Extension (vanilla HTML, CSS, and JavaScript—no bundler or build step) that reads highlighted text on any webpage aloud with human-like emotional expression, pacing, and multi-speaker dialogue.

---

## Roadmap

### Phase 1: Manifest V3 Shell & Settings Popup *(Done)*
- `manifest.json` (MV3) with `storage`, `activeTab`, `contextMenus`, `offscreen`, and `<all_urls>` host permissions.
- Minimal `background.js` service worker logging install/startup lifecycle events.
- Minimalist dark Settings Popup (`popup.html`, `popup.css`, `popup.js`) backed by `chrome.storage.local`:
  - TTS Provider (`gemini` / `elevenlabs`)
  - API Key inputs (Gemini + conditional ElevenLabs, with visibility toggles)
  - Default Narrator Voice (`Kore`, `Aoede`, `Puck`, `Fenrir`, `Charon`, `Leda`)
  - Expressiveness level (`subtle` / `natural` / `dramatic`)
  - Floating play button toggle on text selection
- Valid placeholder PNG icons in `icons/` (`16x16`, `48x48`, `128x128`).

### Phase 2: Content Script, Context Capture & Shadow DOM UI *(Done)*
- Content script detecting non-empty text selections and capturing surrounding DOM/paragraph context.
- Isolated Shadow DOM floating trigger button near selection and a sleek mini-player overlay.
- Right-click context menu ("Read with EchoCast") registered in `background.js`.

### Phase 3: "Director" AI Module *(Done)*
- AI analysis module that takes the selected text + surrounding context + expressiveness setting and generates a structured JSON acting script (speakers, inferred gender/persona, voice mapping, emotions, pauses, and delivery cues).

### Phase 4: Expressive TTS Engine & Offscreen Audio Playback *(Done)*
- Modular TTS provider abstraction with **Gemini 3.8 Flash TTS** as the default provider and **ElevenLabs** as an alternate provider.
- MV3 Offscreen Document (`offscreen.html` / `offscreen.js`) for CSP-safe audio decoding, playback, and state messaging with the service worker.

### Phase 5: Long-Text Chunking, Lookahead Queue & Live Mini-Player *(Done)*
- Smart sentence/scene chunking for long selections.
- Lookahead pre-fetching queue to eliminate gaps between chunks.
- Real-time mini-player controls (play/pause, skip chunk, playback speed, stop, live progress/speaker status).

### Phase 6: Caching, Keyboard Shortcut & Polish *(Next)*
- Short-term audio/script caching to avoid redundant API calls on replays.
- Keyboard shortcut (`Alt+R`) via `commands` to read current selection immediately.
- Robust error handling (missing API keys, rate limits, offline/network errors) and final UI polish.

---

## Shared Settings Schema (`chrome.storage.local`)

| Key | Type | Default |
| --- | --- | --- |
| `ttsProvider` | `'gemini' \| 'elevenlabs'` | `'gemini'` |
| `geminiApiKey` | `string` | `''` |
| `elevenlabsApiKey` | `string` | `''` |
| `defaultVoice` | `string` | `'Kore'` |
| `expressiveness` | `'subtle' \| 'natural' \| 'dramatic'` | `'natural'` |
| `showFloatingButton` | `boolean` | `true` |
| `playbackRate` | `number` | `1` |
