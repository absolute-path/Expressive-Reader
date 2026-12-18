/**
 * EchoCast — Offscreen Audio Player
 * Phase 4: CSP-safe HTMLAudioElement playback via Blob URLs in an MV3 Offscreen Document.
 */

(() => {
  'use strict';

  const HEARTBEAT_INTERVAL_MS = 20000;
  const audio = new Audio();
  let currentObjectUrl = null;
  let currentSessionId = null;
  let currentSegmentIndex = null;
  let heartbeatTimerId = null;

  function startHeartbeat() {
    stopHeartbeat();
    if (currentSessionId == null) {
      return;
    }
    const sessionId = currentSessionId;
    heartbeatTimerId = setInterval(() => {
      if (currentSessionId !== sessionId || audio.paused) {
        stopHeartbeat();
        return;
      }
      chrome.runtime
        .sendMessage({
          type: 'OFFSCREEN_HEARTBEAT',
          sessionId,
        })
        .catch(() => {});
    }, HEARTBEAT_INTERVAL_MS);
  }

  function stopHeartbeat() {
    if (heartbeatTimerId !== null) {
      clearInterval(heartbeatTimerId);
      heartbeatTimerId = null;
    }
  }

  function revokeCurrentUrl() {
    if (currentObjectUrl) {
      URL.revokeObjectURL(currentObjectUrl);
      currentObjectUrl = null;
    }
  }

  function base64ToBlobUrl(base64, mimeType) {
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    const blob = new Blob([bytes], { type: mimeType || 'audio/wav' });
    revokeCurrentUrl();
    currentObjectUrl = URL.createObjectURL(blob);
    return currentObjectUrl;
  }

  function stopPlayback() {
    stopHeartbeat();
    audio.pause();
    currentSessionId = null;
    currentSegmentIndex = null;
    audio.removeAttribute('src');
    audio.load();
    revokeCurrentUrl();
  }

  audio.addEventListener('pause', () => {
    stopHeartbeat();
  });

  audio.addEventListener('ended', () => {
    stopHeartbeat();
    if (currentSessionId == null) {
      return;
    }
    const sessionId = currentSessionId;
    const segmentIndex = currentSegmentIndex;
    chrome.runtime
      .sendMessage({
        type: 'OFFSCREEN_AUDIO_ENDED',
        sessionId,
        segmentIndex,
      })
      .catch(() => {});
  });

  audio.addEventListener('error', () => {
    stopHeartbeat();
    if (currentSessionId == null || !audio.getAttribute('src')) {
      return;
    }
    const mediaError = audio.error;
    const errorMessage = mediaError
      ? `Audio playback error (code ${mediaError.code}).`
      : 'Audio playback failed.';
    const sessionId = currentSessionId;
    const segmentIndex = currentSegmentIndex;

    chrome.runtime
      .sendMessage({
        type: 'OFFSCREEN_AUDIO_ERROR',
        sessionId,
        segmentIndex,
        error: errorMessage,
      })
      .catch(() => {});
  });

  async function handleOffscreenMessage(message) {
    switch (message.type) {
      case 'OFFSCREEN_PLAY': {
        audio.pause();
        currentSessionId = message.sessionId ?? null;
        currentSegmentIndex =
          typeof message.segmentIndex === 'number' ? message.segmentIndex : 0;

        const blobUrl = base64ToBlobUrl(message.audioBase64, message.mimeType);
        audio.src = blobUrl;
        audio.playbackRate = Number(message.playbackRate) || 1;
        await audio.play();
        startHeartbeat();
        return { ok: true };
      }

      case 'OFFSCREEN_PAUSE': {
        stopHeartbeat();
        audio.pause();
        return { ok: true };
      }

      case 'OFFSCREEN_RESUME': {
        if (!audio.getAttribute('src')) {
          return { ok: false, error: 'Audio source unavailable.' };
        }
        if (message.playbackRate != null) {
          audio.playbackRate = Number(message.playbackRate) || 1;
        }
        await audio.play();
        startHeartbeat();
        return { ok: true };
      }

      case 'OFFSCREEN_STOP': {
        stopPlayback();
        return { ok: true };
      }

      case 'OFFSCREEN_SET_RATE': {
        audio.playbackRate = Number(message.playbackRate) || 1;
        return { ok: true };
      }

      default:
        return { ok: false, error: `Unknown offscreen command: ${message.type}` };
    }
  }

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (!message || message.target !== 'offscreen') {
      return false;
    }

    handleOffscreenMessage(message)
      .then((result) => sendResponse(result))
      .catch((err) => {
        if (err && err.name === 'AbortError') {
          sendResponse({ ok: false, aborted: true });
          return;
        }
        sendResponse({ ok: false, error: err?.message || 'Offscreen playback error.' });
      });

    return true;
  });
})();
