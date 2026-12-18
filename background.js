/**
 * EchoCast — MV3 Background Service Worker
 * Phase 5: Long-text batching, progressive directing, 2-segment lookahead audio pre-fetching,
 * MV3 heartbeat/pause recovery, and live playback orchestration.
 */

import { directScript } from './director.js';
import { assignVoicesForSpeakers, synthesizeSegment } from './tts.js';

const CONTEXT_MENU_ID = 'echocast-read-selection';
const OFFSCREEN_URL = 'offscreen.html';
const MAX_BATCH_CHARS = 1200;
const LOOKAHEAD_COUNT = 2;
const PRUNE_BEHIND_COUNT = 3;

const DEFAULT_SETTINGS = {
  ttsProvider: 'gemini',
  geminiApiKey: '',
  elevenlabsApiKey: '',
  defaultVoice: 'Kore',
  expressiveness: 'natural',
  showFloatingButton: true,
  playbackRate: 1,
};

let activeSession = null;
let creatingOffscreenPromise = null;

// ---------------------------------------------------------------------------
// Long-Text Chunking
// ---------------------------------------------------------------------------

function splitLongSentence(sentence, maxChars) {
  const words = sentence.split(/\s+/).filter(Boolean);
  const chunks = [];
  let current = '';

  for (const word of words) {
    if (!current) {
      current = word;
    } else if (current.length + 1 + word.length <= maxChars) {
      current += ` ${word}`;
    } else {
      chunks.push(current);
      current = word;
    }
  }

  if (current) {
    chunks.push(current);
  }
  return chunks;
}

function splitLongParagraph(paragraph, maxChars) {
  const sentences = paragraph
    .split(/(?<=[.!?…]["'”’)\]]*)\s+/)
    .map((s) => s.trim())
    .filter(Boolean);

  const batches = [];
  let current = '';

  for (const sentence of sentences) {
    if (sentence.length > maxChars) {
      if (current) {
        batches.push(current);
        current = '';
      }
      batches.push(...splitLongSentence(sentence, maxChars));
      continue;
    }

    if (!current) {
      current = sentence;
    } else if (current.length + 1 + sentence.length <= maxChars) {
      current += ` ${sentence}`;
    } else {
      batches.push(current);
      current = sentence;
    }
  }

  if (current) {
    batches.push(current);
  }
  return batches;
}

/**
 * Splits long text into batches at paragraph, sentence, or space boundaries without cutting words.
 *
 * @param {string} text
 * @param {number} [maxChars=1200]
 * @returns {string[]}
 */
function splitIntoBatches(text, maxChars = MAX_BATCH_CHARS) {
  const trimmed = typeof text === 'string' ? text.trim() : '';
  if (!trimmed) return [];
  if (trimmed.length <= maxChars) return [trimmed];

  const paragraphs = trimmed
    .split(/\n\s*\n+/)
    .map((p) => p.trim())
    .filter(Boolean);

  const batches = [];
  let current = '';

  for (const paragraph of paragraphs) {
    if (paragraph.length > maxChars) {
      if (current) {
        batches.push(current);
        current = '';
      }
      batches.push(...splitLongParagraph(paragraph, maxChars));
      continue;
    }

    if (!current) {
      current = paragraph;
    } else if (current.length + 2 + paragraph.length <= maxChars) {
      current += `\n\n${paragraph}`;
    } else {
      batches.push(current);
      current = paragraph;
    }
  }

  if (current) {
    batches.push(current);
  }
  return batches;
}

// ---------------------------------------------------------------------------
// Context Menu & Messaging Helpers
// ---------------------------------------------------------------------------

function registerContextMenu() {
  chrome.contextMenus.removeAll(() => {
    if (chrome.runtime.lastError) {
      console.warn('[EchoCast] Failed to clear context menus:', chrome.runtime.lastError.message);
    }

    chrome.contextMenus.create(
      {
        id: CONTEXT_MENU_ID,
        title: 'Read Expressively with EchoCast',
        contexts: ['selection'],
      },
      () => {
        if (chrome.runtime.lastError) {
          console.error('[EchoCast] Failed to create context menu:', chrome.runtime.lastError.message);
        }
      }
    );
  });
}

function sendPlayerUpdate(tabId, payload) {
  if (tabId == null) return;
  chrome.tabs.sendMessage(
    tabId,
    {
      type: 'PLAYER_UPDATE',
      ...payload,
    },
    () => {
      if (chrome.runtime.lastError) {
        console.warn('[EchoCast] Could not deliver PLAYER_UPDATE:', chrome.runtime.lastError.message);
      }
    }
  );
}

function logDirectorBatch(batchIndex, totalBatches, script, voiceMap) {
  console.log(`[EchoCast] Director batch ${batchIndex + 1}/${totalBatches} ready:`, {
    sceneMood: script.sceneMood,
    speakers: script.speakers,
    voiceMap,
    batchSegments: script.segments.length,
  });

  script.segments.forEach((seg, idx) => {
    console.log(`[EchoCast] Batch ${batchIndex + 1} Segment ${idx + 1}/${script.segments.length}:`, {
      speaker: seg.speaker,
      voice: voiceMap[seg.speaker] || 'default',
      emotion: seg.emotion,
      stylePrompt: seg.stylePrompt,
      annotatedText: seg.annotatedText,
    });
  });
}

// ---------------------------------------------------------------------------
// Offscreen Document Lifecycle
// ---------------------------------------------------------------------------

async function ensureOffscreenDocument() {
  const existing = await chrome.runtime.getContexts({
    contextTypes: ['OFFSCREEN_DOCUMENT'],
  });
  if (existing.length > 0) {
    return;
  }

  if (creatingOffscreenPromise) {
    await creatingOffscreenPromise;
    return;
  }

  creatingOffscreenPromise = chrome.offscreen
    .createDocument({
      url: OFFSCREEN_URL,
      reasons: ['AUDIO_PLAYBACK'],
      justification: 'Play expressive TTS audio safely outside webpage CSP',
    })
    .finally(() => {
      creatingOffscreenPromise = null;
    });

  await creatingOffscreenPromise;
}

async function sendOffscreenCommand(payload) {
  await ensureOffscreenDocument();
  return chrome.runtime.sendMessage({
    target: 'offscreen',
    ...payload,
  });
}

async function stopOffscreenIfExists() {
  try {
    const existing = await chrome.runtime.getContexts({
      contextTypes: ['OFFSCREEN_DOCUMENT'],
    });
    if (existing.length === 0) {
      return;
    }
    await chrome.runtime.sendMessage({
      target: 'offscreen',
      type: 'OFFSCREEN_STOP',
    });
  } catch (err) {
    console.warn('[EchoCast] Offscreen stop warning:', err?.message || err);
  }
}

// ---------------------------------------------------------------------------
// Session Cleanup, Progressive Directing & Lookahead Audio Queue
// ---------------------------------------------------------------------------

function hasPendingBatches(session) {
  return Boolean(session && session.nextBatchIndex < session.allBatches.length);
}

function abortSessionFetches(session) {
  if (!session) return;

  if (session.directorAbortController) {
    session.directorAbortController.abort();
    session.directorAbortController = null;
  }

  for (const controller of session.bufferControllers.values()) {
    controller.abort();
  }
  session.bufferControllers.clear();
  session.audioBuffer.clear();
  session.settledIndices.clear();
}

async function stopActiveSession() {
  if (activeSession) {
    abortSessionFetches(activeSession);
    activeSession = null;
  }
  await stopOffscreenIfExists();
}

function pruneAudioBuffer(session, currentIndex) {
  const minKeepIndex = currentIndex - PRUNE_BEHIND_COUNT;
  for (const idx of session.audioBuffer.keys()) {
    if (idx < minKeepIndex) {
      const ctrl = session.bufferControllers.get(idx);
      if (ctrl) {
        ctrl.abort();
        session.bufferControllers.delete(idx);
      }
      session.audioBuffer.delete(idx);
      session.settledIndices.delete(idx);
    }
  }
}

function cancelLookaheadOutsideWindow(session, targetIndex) {
  const maxKeepIndex = targetIndex + LOOKAHEAD_COUNT;
  for (const [idx, ctrl] of session.bufferControllers.entries()) {
    if (idx < targetIndex || idx > maxKeepIndex) {
      ctrl.abort();
      session.bufferControllers.delete(idx);
      session.audioBuffer.delete(idx);
      session.settledIndices.delete(idx);
    }
  }
}

function ensureSegmentBuffered(session, index) {
  if (!activeSession || activeSession.sessionId !== session.sessionId) {
    return null;
  }
  if (index < 0 || index >= session.segments.length) {
    return null;
  }

  if (session.audioBuffer.has(index)) {
    return session.audioBuffer.get(index);
  }

  const seg = session.segments[index];
  const voiceName = session.voiceMap[seg.speaker] || session.settings.defaultVoice || 'Kore';
  const controller = new AbortController();
  session.bufferControllers.set(index, controller);

  const promise = synthesizeSegment({
    segment: seg,
    voiceName,
    settings: session.settings,
    signal: controller.signal,
  })
    .then((audio) => {
      session.settledIndices.add(index);
      session.bufferControllers.delete(index);
      return audio;
    })
    .catch((err) => {
      if (session.audioBuffer.get(index) === promise) {
        session.audioBuffer.delete(index);
      }
      session.bufferControllers.delete(index);
      session.settledIndices.delete(index);
      throw err;
    });

  // Prevent unhandled rejection noise if an aborted lookahead entry is never awaited directly.
  promise.catch(() => {});

  session.audioBuffer.set(index, promise);
  return promise;
}

function prefetchLookahead(session, baseIndex) {
  if (!activeSession || activeSession.sessionId !== session.sessionId) {
    return;
  }

  pruneAudioBuffer(session, baseIndex);

  for (let offset = 1; offset <= LOOKAHEAD_COUNT; offset += 1) {
    const idx = baseIndex + offset;
    if (idx < session.segments.length) {
      ensureSegmentBuffered(session, idx);
    }
  }
}

function mergeSpeakers(session, newSpeakers) {
  const knownNames = new Set(session.knownSpeakers.map((s) => s.name));
  for (const speaker of newSpeakers) {
    if (speaker && speaker.name && !knownNames.has(speaker.name)) {
      session.knownSpeakers.push(speaker);
      knownNames.add(speaker.name);
    }
  }
  session.voiceMap = assignVoicesForSpeakers(
    session.knownSpeakers,
    session.settings.defaultVoice,
    session.voiceMap
  );
}

function maybeDirectNextBatch(session, force = false) {
  if (!activeSession || activeSession.sessionId !== session.sessionId) {
    return null;
  }
  if (!hasPendingBatches(session)) {
    return null;
  }
  if (session.directingPromise) {
    return session.directingPromise;
  }

  const remainingDirected = session.segments.length - 1 - session.currentIndex;
  if (!force && remainingDirected > 2) {
    return null;
  }

  const batchIndex = session.nextBatchIndex;
  const batchText = session.allBatches[batchIndex];
  const prevBatchText = session.allBatches[batchIndex - 1] || '';
  const batchContextBefore = prevBatchText.slice(-400).trimStart();
  const isLastBatch = batchIndex === session.allBatches.length - 1;
  const batchContextAfter = isLastBatch
    ? session.originalContextAfter
    : (session.allBatches[batchIndex + 1] || '').slice(0, 200).trimEnd();

  const controller = new AbortController();
  session.directorAbortController = controller;

  const task = (async () => {
    try {
      const nextScript = await directScript({
        selectedText: batchText,
        contextBefore: batchContextBefore,
        contextAfter: batchContextAfter,
        pageTitle: session.pageTitle,
        expressiveness: session.settings.expressiveness,
        apiKey: session.settings.geminiApiKey.trim(),
        existingSpeakers: session.knownSpeakers,
        signal: controller.signal,
      });

      if (!activeSession || activeSession.sessionId !== session.sessionId || controller.signal.aborted) {
        return;
      }

      mergeSpeakers(session, nextScript.speakers);
      session.segments.push(...nextScript.segments);
      session.nextBatchIndex += 1;

      logDirectorBatch(batchIndex, session.allBatches.length, nextScript, session.voiceMap);

      const curSeg = session.segments[session.currentIndex];
      sendPlayerUpdate(session.tabId, {
        status: session.status,
        sceneMood: session.sceneMood,
        speaker: curSeg?.speaker || 'Narrator',
        emotion: curSeg?.emotion || 'Ready',
        currentIndex: session.currentIndex,
        totalSegments: session.segments.length,
        hasPendingBatches: hasPendingBatches(session),
        segments: session.segments,
      });

      prefetchLookahead(session, session.currentIndex);
    } catch (err) {
      if (err && err.name === 'AbortError') {
        return;
      }
      console.error(`[EchoCast] Background Director batch ${batchIndex + 1} error:`, err?.message || err);
      throw err;
    } finally {
      if (session.directorAbortController === controller) {
        session.directorAbortController = null;
      }
      if (session.directingPromise === task) {
        session.directingPromise = null;
      }
      if (
        activeSession &&
        activeSession.sessionId === session.sessionId &&
        hasPendingBatches(session) &&
        session.segments.length - 1 - session.currentIndex <= 2
      ) {
        maybeDirectNextBatch(session);
      }
    }
  })();

  task.catch(() => {});
  session.directingPromise = task;
  return task;
}

async function synthesizeAndPlaySegment(session, index) {
  if (!activeSession || activeSession.sessionId !== session.sessionId) {
    return;
  }
  if (index < 0 || index >= session.segments.length) {
    return;
  }

  session.currentIndex = index;
  const seg = session.segments[index];
  const totalSegments = session.segments.length;
  const pending = hasPendingBatches(session);

  maybeDirectNextBatch(session);
  prefetchLookahead(session, index);

  if (!session.settledIndices.has(index)) {
    session.status = 'synthesizing';
    sendPlayerUpdate(session.tabId, {
      status: 'synthesizing',
      sceneMood: session.sceneMood,
      speaker: seg.speaker,
      emotion: seg.emotion,
      currentIndex: index,
      totalSegments,
      hasPendingBatches: pending,
      segments: session.segments,
    });
  }

  try {
    const audioPromise = ensureSegmentBuffered(session, index);
    if (!audioPromise) return;

    const { audioBase64, mimeType } = await audioPromise;

    if (
      !activeSession ||
      activeSession.sessionId !== session.sessionId ||
      session.currentIndex !== index
    ) {
      return;
    }

    const playResult = await sendOffscreenCommand({
      type: 'OFFSCREEN_PLAY',
      audioBase64,
      mimeType,
      playbackRate: session.playbackRate,
      sessionId: session.sessionId,
      segmentIndex: index,
    });

    if (
      !activeSession ||
      activeSession.sessionId !== session.sessionId ||
      session.currentIndex !== index
    ) {
      return;
    }

    if (playResult && !playResult.ok) {
      if (playResult.aborted) return;
      throw new Error(playResult.error || 'Offscreen audio playback failed.');
    }

    session.status = 'playing';
    sendPlayerUpdate(session.tabId, {
      status: 'playing',
      sceneMood: session.sceneMood,
      speaker: seg.speaker,
      emotion: seg.emotion,
      currentIndex: index,
      totalSegments: session.segments.length,
      hasPendingBatches: hasPendingBatches(session),
    });

    prefetchLookahead(session, index);
    maybeDirectNextBatch(session);
  } catch (err) {
    if (err && err.name === 'AbortError') {
      return;
    }
    if (
      !activeSession ||
      activeSession.sessionId !== session.sessionId ||
      session.currentIndex !== index
    ) {
      return;
    }

    const errorMsg = err?.message || 'Failed to synthesize audio.';
    console.error('[EchoCast] TTS/Playback error:', errorMsg);
    session.status = 'error';
    sendPlayerUpdate(session.tabId, {
      status: 'error',
      error: errorMsg,
      currentIndex: index,
      totalSegments: session.segments.length,
      hasPendingBatches: hasPendingBatches(session),
    });
  }
}

// ---------------------------------------------------------------------------
// Request & Event Handlers
// ---------------------------------------------------------------------------

async function handleStartReading(message, sender, sendResponse) {
  const data = message.payload || message;
  const { selectedText, contextBefore, contextAfter, pageTitle, pageUrl, playbackRate } = data;
  const tabId = sender?.tab?.id ?? null;

  console.log('[EchoCast] START_READING received:', {
    pageTitle,
    pageUrl,
    selectedLength: (selectedText || '').length,
  });

  let session = null;

  try {
    const settings = await chrome.storage.local.get(DEFAULT_SETTINGS);
    const geminiApiKey = (settings.geminiApiKey || '').trim();
    const elevenlabsApiKey = (settings.elevenlabsApiKey || '').trim();

    if (!geminiApiKey) {
      const errorMsg = 'Add your Gemini API key in the EchoCast popup first.';
      sendPlayerUpdate(tabId, { status: 'error', error: errorMsg });
      sendResponse({ ok: false, error: errorMsg });
      return;
    }

    if (settings.ttsProvider === 'elevenlabs' && !elevenlabsApiKey) {
      const errorMsg = 'Add your ElevenLabs API key in the EchoCast popup first.';
      sendPlayerUpdate(tabId, { status: 'error', error: errorMsg });
      sendResponse({ ok: false, error: errorMsg });
      return;
    }

    const batches = splitIntoBatches(selectedText, MAX_BATCH_CHARS);
    if (batches.length === 0) {
      const errorMsg = 'No text was selected to read.';
      sendPlayerUpdate(tabId, { status: 'error', error: errorMsg });
      sendResponse({ ok: false, error: errorMsg });
      return;
    }

    await stopActiveSession();

    const controller = new AbortController();
    const resolvedRate = Number(settings.playbackRate) || Number(playbackRate) || 1;

    session = {
      sessionId: crypto.randomUUID(),
      tabId,
      pageTitle: pageTitle || '',
      originalContextAfter: contextAfter || '',
      allBatches: batches,
      nextBatchIndex: 1,
      sceneMood: '',
      knownSpeakers: [],
      segments: [],
      voiceMap: {},
      currentIndex: 0,
      playbackRate: resolvedRate,
      status: 'analyzing',
      settings,
      directorAbortController: controller,
      directingPromise: null,
      audioBuffer: new Map(),
      bufferControllers: new Map(),
      settledIndices: new Set(),
    };
    activeSession = session;

    sendPlayerUpdate(tabId, {
      status: 'analyzing',
      speaker: 'Director',
      emotion: batches.length > 1 ? `Analyzing part 1/${batches.length}...` : 'Analyzing tone...',
    });

    const batch0ContextAfter =
      batches.length > 1 ? batches[1].slice(0, 200).trimEnd() : contextAfter || '';

    const script = await directScript({
      selectedText: batches[0],
      contextBefore: contextBefore || '',
      contextAfter: batch0ContextAfter,
      pageTitle: pageTitle || '',
      expressiveness: settings.expressiveness,
      apiKey: geminiApiKey,
      signal: controller.signal,
    });

    if (!activeSession || activeSession.sessionId !== session.sessionId || controller.signal.aborted) {
      sendResponse({ ok: false, aborted: true });
      return;
    }

    session.directorAbortController = null;
    session.sceneMood = script.sceneMood;
    session.knownSpeakers = [...script.speakers];
    session.segments = [...script.segments];
    session.voiceMap = assignVoicesForSpeakers(script.speakers, settings.defaultVoice);

    logDirectorBatch(0, batches.length, script, session.voiceMap);

    sendResponse({
      ok: true,
      status: 'synthesizing',
      sceneMood: script.sceneMood,
      speakers: script.speakers,
      segments: session.segments,
      totalSegments: session.segments.length,
      hasPendingBatches: hasPendingBatches(session),
    });

    synthesizeAndPlaySegment(session, 0);
  } catch (err) {
    if (err && err.name === 'AbortError') {
      console.log('[EchoCast] Previous Director request aborted.');
      sendResponse({ ok: false, aborted: true });
      return;
    }

    if (session && (!activeSession || activeSession.sessionId !== session.sessionId)) {
      sendResponse({ ok: false, aborted: true });
      return;
    }

    const errorMsg = err?.message || 'Director failed to analyze the selection.';
    console.error('[EchoCast] Director error:', errorMsg);
    if (activeSession && session && activeSession.sessionId === session.sessionId) {
      activeSession.status = 'error';
    }
    sendPlayerUpdate(tabId, { status: 'error', error: errorMsg });
    sendResponse({ ok: false, error: errorMsg });
  }
}

async function handlePlayerControl(message) {
  const { action } = message;

  if (action === 'stop') {
    await stopActiveSession();
    return { ok: true };
  }

  if (action === 'setRate') {
    const rate = Number(message.playbackRate) || 1;
    await chrome.storage.local.set({ playbackRate: rate }).catch(() => {});

    if (activeSession) {
      activeSession.playbackRate = rate;
      const existing = await chrome.runtime.getContexts({
        contextTypes: ['OFFSCREEN_DOCUMENT'],
      });
      if (existing.length > 0) {
        await chrome.runtime
          .sendMessage({
            target: 'offscreen',
            type: 'OFFSCREEN_SET_RATE',
            playbackRate: rate,
          })
          .catch(() => {});
      }
    }
    return { ok: true, playbackRate: rate };
  }

  if (!activeSession) {
    return { ok: false, error: 'No active reading session.' };
  }

  const session = activeSession;
  const seg = session.segments[session.currentIndex];
  const totalSegments = session.segments.length;
  const pending = hasPendingBatches(session);

  switch (action) {
    case 'togglePlay': {
      if (session.status === 'playing') {
        await sendOffscreenCommand({ type: 'OFFSCREEN_PAUSE' });
        session.status = 'paused';
        sendPlayerUpdate(session.tabId, {
          status: 'paused',
          speaker: seg?.speaker || 'Narrator',
          emotion: seg?.emotion || 'Paused',
          currentIndex: session.currentIndex,
          totalSegments,
          hasPendingBatches: pending,
        });
        return { ok: true, status: 'paused' };
      }

      if (session.status === 'paused') {
        const existing = await chrome.runtime.getContexts({
          contextTypes: ['OFFSCREEN_DOCUMENT'],
        });

        if (existing.length === 0) {
          // Offscreen doc closed during an extended pause; recreate and replay cleanly.
          await ensureOffscreenDocument();
          synthesizeAndPlaySegment(session, session.currentIndex);
          return { ok: true, status: 'synthesizing' };
        }

        const res = await sendOffscreenCommand({
          type: 'OFFSCREEN_RESUME',
          playbackRate: session.playbackRate,
        });

        if (res && !res.ok) {
          if (res.aborted) return { ok: true };
          synthesizeAndPlaySegment(session, session.currentIndex);
          return { ok: true, status: 'synthesizing' };
        }

        session.status = 'playing';
        sendPlayerUpdate(session.tabId, {
          status: 'playing',
          speaker: seg?.speaker || 'Narrator',
          emotion: seg?.emotion || 'Playing',
          currentIndex: session.currentIndex,
          totalSegments,
          hasPendingBatches: pending,
        });
        return { ok: true, status: 'playing' };
      }

      if (['finished', 'ready', 'error'].includes(session.status) && totalSegments > 0) {
        synthesizeAndPlaySegment(session, session.currentIndex);
        return { ok: true, status: 'synthesizing' };
      }

      return { ok: true, status: session.status };
    }

    case 'prev': {
      if (totalSegments === 0) return { ok: false, error: 'No segments available.' };
      const targetIndex = Math.max(0, session.currentIndex - 1);
      cancelLookaheadOutsideWindow(session, targetIndex);
      await stopOffscreenIfExists();
      synthesizeAndPlaySegment(session, targetIndex);
      return { ok: true, currentIndex: targetIndex };
    }

    case 'next': {
      if (totalSegments === 0) return { ok: false, error: 'No segments available.' };
      const nextIndex = session.currentIndex + 1;

      if (nextIndex < totalSegments) {
        cancelLookaheadOutsideWindow(session, nextIndex);
        await stopOffscreenIfExists();
        synthesizeAndPlaySegment(session, nextIndex);
        return { ok: true, currentIndex: nextIndex };
      }

      if (hasPendingBatches(session)) {
        await stopOffscreenIfExists();
        session.status = 'analyzing';
        sendPlayerUpdate(session.tabId, {
          status: 'analyzing',
          speaker: 'Director',
          emotion: 'Directing next part...',
          currentIndex: session.currentIndex,
          totalSegments: session.segments.length,
          hasPendingBatches: true,
        });

        try {
          await maybeDirectNextBatch(session, true);
        } catch (err) {
          if (!activeSession || activeSession.sessionId !== session.sessionId) {
            return { ok: false, aborted: true };
          }
          const errMsg = err?.message || 'Failed to direct next part.';
          session.status = 'error';
          sendPlayerUpdate(session.tabId, {
            status: 'error',
            error: errMsg,
            currentIndex: session.currentIndex,
            totalSegments: session.segments.length,
            hasPendingBatches: hasPendingBatches(session),
          });
          return { ok: false, error: errMsg };
        }

        if (activeSession?.sessionId === session.sessionId && nextIndex < session.segments.length) {
          synthesizeAndPlaySegment(session, nextIndex);
          return { ok: true, currentIndex: nextIndex };
        }
      }

      return { ok: false, error: 'Already at the final segment.' };
    }

    default:
      return { ok: false, error: `Unknown player action: ${action}` };
  }
}

async function handleOffscreenEnded(message) {
  if (!activeSession || activeSession.sessionId !== message.sessionId) {
    return;
  }
  if (message.segmentIndex !== activeSession.currentIndex) {
    return;
  }

  const session = activeSession;
  const nextIndex = session.currentIndex + 1;

  if (nextIndex < session.segments.length) {
    synthesizeAndPlaySegment(session, nextIndex);
    return;
  }

  if (hasPendingBatches(session)) {
    session.status = 'analyzing';
    sendPlayerUpdate(session.tabId, {
      status: 'analyzing',
      speaker: 'Director',
      emotion: 'Directing next part...',
      currentIndex: session.currentIndex,
      totalSegments: session.segments.length,
      hasPendingBatches: true,
    });

    try {
      await maybeDirectNextBatch(session, true);
    } catch (err) {
      if (!activeSession || activeSession.sessionId !== session.sessionId) {
        return;
      }
      session.status = 'error';
      sendPlayerUpdate(session.tabId, {
        status: 'error',
        error: err?.message || 'Failed to direct next part.',
        currentIndex: session.currentIndex,
        totalSegments: session.segments.length,
        hasPendingBatches: hasPendingBatches(session),
      });
      return;
    }

    if (activeSession?.sessionId === session.sessionId && nextIndex < session.segments.length) {
      synthesizeAndPlaySegment(session, nextIndex);
      return;
    }
  }

  session.status = 'finished';
  const lastSeg = session.segments[session.currentIndex];
  sendPlayerUpdate(session.tabId, {
    status: 'finished',
    speaker: lastSeg?.speaker || 'Narrator',
    emotion: lastSeg?.emotion || 'Finished',
    currentIndex: session.currentIndex,
    totalSegments: session.segments.length,
    hasPendingBatches: false,
  });
}

function handleOffscreenError(message) {
  if (!activeSession || activeSession.sessionId !== message.sessionId) {
    return;
  }
  activeSession.status = 'error';
  sendPlayerUpdate(activeSession.tabId, {
    status: 'error',
    error: message.error || 'Audio playback failed.',
    currentIndex: activeSession.currentIndex,
    totalSegments: activeSession.segments.length,
    hasPendingBatches: hasPendingBatches(activeSession),
  });
}

chrome.runtime.onInstalled.addListener((details) => {
  console.log(`[EchoCast] Service worker installed (reason: ${details.reason}).`);
  registerContextMenu();
});

chrome.runtime.onStartup.addListener(() => {
  console.log('[EchoCast] Browser startup initialized.');
});

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId !== CONTEXT_MENU_ID || !tab || tab.id == null) {
    return;
  }

  chrome.tabs.sendMessage(
    tab.id,
    {
      type: 'TRIGGER_FROM_CONTEXT_MENU',
      fallbackText: info.selectionText || '',
    },
    () => {
      if (chrome.runtime.lastError) {
        console.warn('[EchoCast] Could not reach content script in active tab:', chrome.runtime.lastError.message);
      }
    }
  );
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || message.target === 'offscreen') {
    return false;
  }

  switch (message.type) {
    case 'START_READING':
      handleStartReading(message, sender, sendResponse);
      return true;

    case 'PLAYER_CONTROL':
      handlePlayerControl(message)
        .then((res) => sendResponse(res))
        .catch((err) => sendResponse({ ok: false, error: err?.message || 'Player control failed.' }));
      return true;

    case 'OFFSCREEN_HEARTBEAT':
      sendResponse({ ok: true });
      return false;

    case 'OFFSCREEN_AUDIO_ENDED':
      handleOffscreenEnded(message);
      sendResponse({ ok: true });
      return false;

    case 'OFFSCREEN_AUDIO_ERROR':
      handleOffscreenError(message);
      sendResponse({ ok: true });
      return false;

    default:
      return false;
  }
});
