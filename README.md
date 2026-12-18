# EchoCast

**EchoCast** is a Manifest V3 Chrome Extension built with plain vanilla HTML, CSS, and JavaScript (no bundler or build step required) that reads highlighted text on any webpage aloud with human-like emotional expression, pacing, and multi-speaker dialogue.

> **Status:** Phases 1–5 are implemented and working end-to-end. Phase 6 (caching, keyboard shortcut, and final polish) is planned — see [PLAN.md](PLAN.md).

---

## Features

- **Context-Aware Selection Capture** — Highlights on any page capture the exact selection along with surrounding DOM text (`contextBefore` up to 500 chars, `contextAfter` up to 300 chars) while skipping hidden elements, scripts/styles, editable inputs, and EchoCast's own UI.
- **Shadow DOM Floating UI** — Minimalist dark `"Read"` trigger pill near selections and a fixed bottom-right mini-player isolated inside an open Shadow DOM (`#echocast-root`) so host webpage CSS never leaks in.
- **AI "Director" Script Engine** — Uses **Gemini 3.5 Flash Lite** (`gemini-3.5-flash-lite`) with strict JSON schema output to infer scene mood, speakers, vocal profiles, short emotion badges, sustained delivery instructions (`stylePrompt`), and sparse point-in-time cues (`<short pause>`, `<long pause>`, `<sigh>`, `<laugh>`, `<chuckle>`, `<gasp>`) without altering or skipping any selected words.
- **Multi-Speaker Expressive TTS** — Modular provider layer supporting:
  - **Gemini 3.8 Flash TTS** (`gemini-3.8-flash-tts`, default) with automatic RIFF/WAVE header wrapping when raw 24 kHz `audio/L16` PCM is returned.
  - **ElevenLabs** (`eleven_v3`, optional adapter) returning `audio/mpeg`.
  - Automatic distinct voice casting across narrator and characters using `voiceProfile` gender hints, keeping speaker voices consistent across long passages.
- **CSP-Safe Offscreen Audio Playback** — Plays decoded Blob URL audio inside an MV3 Offscreen Document (`offscreen.html` / `offscreen.js`) with live playback rate control and URL cleanup (`URL.revokeObjectURL`).
- **Long-Text Chunking & Lookahead Buffering** — Splits long selections (up to 1200 chars per batch) at paragraph, sentence, or word boundaries; directs Batch 0 immediately for fast startup; progressively directs upcoming batches in the background; and pre-fetches the next 2 audio segments (`audioBuffer`) with automatic pruning of older segments.
- **MV3 Resilience** — Sends a 20-second heartbeat while playing to keep the service worker alive, and transparently recreates the offscreen document and replays cleanly if Chrome closes it during an extended pause.
- **Live Mini-Player Controls** — Status indicator (`Analyzing...`, `Synthesizing...`, `Playing`, `Paused`, `Finished`, `Error`), speaker & emotion badge, slim progress bar (indeterminate while preparing, determinate during playback), `Line X / Y` (`Line X / Y+` while more batches remain), Previous/Next navigation, Play/Pause, persistent Speed cycler (`0.85x` / `1x` / `1.15x` / `1.3x`), and Close (`×`).

---

## Architecture

```mermaid
flowchart LR
    Page["Webpage (content.js)\nShadow DOM Pill & Mini-Player"] -->|START_READING\nPLAYER_CONTROL| SW["Service Worker (background.js)\nBatching, Lookahead & Session State"]
    SW -->|PLAYER_UPDATE| Page
    SW -->|directScript()| Director["Director AI (director.js)\nGemini 3.5 Flash Lite"]
    SW -->|synthesizeSegment()| TTS["TTS Engine (tts.js)\nGemini 3.8 Flash TTS / ElevenLabs"]
    SW -->|OFFSCREEN_PLAY / PAUSE\nRESUME / STOP / SET_RATE| Offscreen["Offscreen Doc (offscreen.js)\nHTMLAudioElement + Blob URLs"]
    Offscreen -->|OFFSCREEN_AUDIO_ENDED\nHEARTBEAT / ERROR| SW
    Popup["Settings Popup (popup.js)"] <-->|chrome.storage.local| SW
    Popup <-->|chrome.storage.local| Page
```

---

## Project Structure

```text
Expressive-Reader/
├── manifest.json      # Manifest V3 configuration (ES module service worker, permissions, content script)
├── background.js      # MV3 service worker: context menu, batching, Director/TTS orchestration, lookahead queue, pause recovery
├── content.js         # Content script: selection detection, context extraction, Shadow DOM pill & mini-player
├── director.js        # Gemini 3.5 Flash Lite REST client producing structured JSON acting scripts
├── tts.js             # Voice assignment + modular TTS adapters (Gemini 3.8 Flash TTS & ElevenLabs) + PCM-to-WAV helper
├── offscreen.html     # Minimal MV3 offscreen document host
├── offscreen.js       # HTMLAudioElement playback manager, Blob URL lifecycle, and 20s playback heartbeat
├── popup.html         # Extension settings popup markup
├── popup.css          # Minimalist dark theme styling for the settings popup
├── popup.js           # Loads and persists settings in chrome.storage.local
├── icons/             # Extension PNG icons (16x16, 48x48, 128x128)
├── PLAN.md            # 6-phase development roadmap and storage schema
└── README.md          # Project documentation
```

---

## Installation

Because EchoCast uses plain vanilla HTML, CSS, and JavaScript, there is no build step or `npm install`:

1. Clone this repository:
   ```bash
   git clone https://github.com/absolute-path/Expressive-Reader.git
   cd Expressive-Reader
   ```
2. Open Chrome and navigate to `chrome://extensions`.
3. Enable **Developer mode** (top-right toggle).
4. Click **Load unpacked** and select the `Expressive-Reader` folder.
5. Pin **EchoCast** from Chrome's Extensions menu for quick access to Settings.

---

## Configuration

Click the **EchoCast** toolbar icon to open the settings popup. Preferences are stored locally in `chrome.storage.local`:

| Key | UI Control | Values | Default |
| --- | --- | --- | --- |
| `ttsProvider` | TTS Provider | `gemini`, `elevenlabs` | `gemini` |
| `geminiApiKey` | Gemini API Key | Your Gemini API key *(required for Director and Gemini TTS)* | `""` |
| `elevenlabsApiKey` | ElevenLabs API Key | Your ElevenLabs API key *(visible/required only when `elevenlabs` is selected)* | `""` |
| `defaultVoice` | Default Narrator Voice | `Kore`, `Aoede`, `Puck`, `Fenrir`, `Charon`, `Leda` | `Kore` |
| `expressiveness` | Expressiveness | `subtle`, `natural`, `dramatic` | `natural` |
| `showFloatingButton` | Floating play button toggle | `true`, `false` | `true` |
| `playbackRate` | Mini-player speed button | `0.85`, `1`, `1.15`, `1.3` | `1` |

> **Note:** Even when **ElevenLabs** is selected for audio synthesis, a **Gemini API key** is still required to run the AI Director script analysis step.

---

## Usage

1. Highlight at least 3 characters of text on any webpage.
2. Start playback using either:
   - The floating **Read** pill near the end of your selection (when enabled in Settings), or
   - Right-click the highlighted text → **Read Expressively with EchoCast**.
3. Use the bottom-right mini-player to:
   - Monitor live status (`Analyzing...`, `Synthesizing...`, `Playing`, `Paused`, `Finished`, or readable `Error` messages).
   - Inspect the active **Speaker • Emotion** badge (hover over the badge to view the acting cue `stylePrompt` and `annotatedText`).
   - Pause/resume, replay, skip **Previous** / **Next** segments, cycle playback speed (`0.85x`–`1.3x`, persisted automatically), or close (`×`) to stop playback and cancel pending requests.

---

## Voice Assignment

EchoCast always assigns your selected `defaultVoice` to the `Narrator` and assigns distinct voices to additional characters based on `voiceProfile` hints while preserving existing voice assignments across batches:

- **Female pool:** `Kore`, `Aoede`, `Leda`, `Callirrhoe`, `Sulafat`, `Zephyr`
- **Male pool:** `Puck`, `Fenrir`, `Charon`, `Orus`, `Enceladus`, `Achird`

When using the **ElevenLabs** provider, Gemini voice names are mapped to expressive ElevenLabs voice IDs internally inside `tts.js`.

---

## Permissions & Privacy

| Permission | Reason |
| --- | --- |
| `storage` | Persist user settings, API keys, and playback speed in `chrome.storage.local`. |
| `activeTab` | Interact with the active tab when triggered from the context menu. |
| `contextMenus` | Register the `"Read Expressively with EchoCast"` right-click menu item. |
| `offscreen` | Create an MV3 offscreen document for CSP-safe audio playback. |
| `<all_urls>` | Inject the selection capture and Shadow DOM UI content script on webpages. |

- API keys are stored strictly on your device in `chrome.storage.local` and are never committed to the repository or sent to any third-party proxy.
- Requests go directly from the extension service worker to Google's Generative Language API (`x-goog-api-key` header) and, if selected, ElevenLabs' API (`xi-api-key` header).

---

## Troubleshooting

- **"Add your Gemini API key in the EchoCast popup first."** — Open the toolbar popup, enter your key, and click **Save Settings**.
- **Changes after pulling updates or reloading code** — Click the reload icon on EchoCast in `chrome://extensions`, then refresh any already-open webpage tabs so the updated content script reconnects.
- **Inspecting Director logs & voices** — Go to `chrome://extensions` → **Inspect views: service worker** to view each batch's `sceneMood`, `speakers`, `voiceMap`, and segment cues.

---

## Roadmap

See [PLAN.md](PLAN.md) for the full 6-phase roadmap, including the upcoming **Phase 6** (short-term audio/script caching, `Alt+R` keyboard shortcut, and final polish).
