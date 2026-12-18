/**
 * EchoCast — Expressive TTS Engine
 * Phase 4: Speaker voice assignment + modular TTS synthesis (Gemini 3.8 Flash TTS default, ElevenLabs optional).
 */

const GEMINI_TTS_ENDPOINT =
  'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.8-flash-tts:generateContent';

const ELEVENLABS_TTS_BASE = 'https://api.elevenlabs.io/v1/text-to-speech';

const FEMALE_VOICES = ['Kore', 'Aoede', 'Leda', 'Callirrhoe', 'Sulafat', 'Zephyr'];
const MALE_VOICES = ['Puck', 'Fenrir', 'Charon', 'Orus', 'Enceladus', 'Achird'];
const ALL_VOICES = [...FEMALE_VOICES, ...MALE_VOICES];

const ELEVENLABS_VOICE_MAP = {
  Kore: '21m00Tcm4TlvDq8ikWAM', // Rachel
  Aoede: 'EXAVITQu4vr4xnSDxMaL', // Bella
  Leda: 'MF3mGyEYCl7XYWbV9V6O', // Elli
  Callirrhoe: 'AZnzlk1XvdvUeBnXmlld', // Domi
  Sulafat: '21m00Tcm4TlvDq8ikWAM',
  Zephyr: 'EXAVITQu4vr4xnSDxMaL',
  Puck: 'TxGEqnHWrfWFTfGW9XjX', // Josh
  Fenrir: 'VR6AewLTigWG4xSOukaG', // Arnold
  Charon: 'pNInz6obpgDQGcFmaJgB', // Adam
  Orus: 'ErXwobaYiN019PkySvjV', // Antoni
  Enceladus: 'yoZ06aMxZJJ28mfd3POQ', // Sam
  Achird: 'TxGEqnHWrfWFTfGW9XjX',
};

const FEMALE_HINT_RE =
  /\b(female|woman|girl|lady|she|her|mother|mom|sister|daughter|queen|princess|witch|aunt|grandmother|feminine|soprano|alto)\b/i;
const MALE_HINT_RE =
  /\b(male|man|boy|gentleman|he|him|father|dad|brother|son|king|prince|wizard|uncle|grandfather|masculine|baritone|bass|tenor)\b/i;

function pickUnusedVoice(pool, usedVoices, fallbackIndex) {
  const unused = pool.find((voice) => !usedVoices.has(voice));
  if (unused) {
    return unused;
  }
  const anyUnused = ALL_VOICES.find((voice) => !usedVoices.has(voice));
  if (anyUnused) {
    return anyUnused;
  }
  return pool[fallbackIndex % pool.length];
}

/**
 * Assigns distinct Gemini studio voices for all directed speakers while preserving existing mappings.
 *
 * @param {Array<{name: string, role?: string, voiceProfile?: string}>} speakers
 * @param {string} [narratorVoice='Kore']
 * @param {Record<string, string>} [existingVoiceMap={}]
 * @returns {Record<string, string>}
 */
export function assignVoicesForSpeakers(
  speakers = [],
  narratorVoice = 'Kore',
  existingVoiceMap = {}
) {
  const resolvedNarrator =
    typeof narratorVoice === 'string' && narratorVoice.trim() ? narratorVoice.trim() : 'Kore';

  const voiceMap = {
    ...existingVoiceMap,
    Narrator: existingVoiceMap.Narrator || resolvedNarrator,
  };
  const usedVoices = new Set(Object.values(voiceMap));

  let fallbackCounter = 0;

  for (const speaker of speakers) {
    if (!speaker || typeof speaker.name !== 'string') continue;
    const name = speaker.name.trim();
    if (!name) continue;

    if (voiceMap[name]) continue;

    if (speaker.role === 'narrator' || name.toLowerCase() === 'narrator') {
      voiceMap[name] = voiceMap.Narrator;
      continue;
    }

    const profile = String(speaker.voiceProfile || '');
    let preferredPool = ALL_VOICES;

    if (FEMALE_HINT_RE.test(profile)) {
      preferredPool = FEMALE_VOICES;
    } else if (MALE_HINT_RE.test(profile)) {
      preferredPool = MALE_VOICES;
    }

    const chosen = pickUnusedVoice(preferredPool, usedVoices, fallbackCounter);
    fallbackCounter += 1;
    voiceMap[name] = chosen;
    usedVoices.add(chosen);
  }

  return voiceMap;
}

function uint8ArrayToBase64(bytes) {
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode.apply(null, slice);
  }
  return btoa(binary);
}

function base64ToUint8Array(base64) {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function writeAscii(view, offset, str) {
  for (let i = 0; i < str.length; i += 1) {
    view.setUint8(offset + i, str.charCodeAt(i));
  }
}

/**
 * Prepends a 44-byte RIFF/WAVE header onto raw 16-bit signed little-endian mono PCM base64.
 *
 * @param {string} base64Pcm
 * @param {number} [sampleRate=24000]
 * @returns {string}
 */
export function pcmBase64ToWavBase64(base64Pcm, sampleRate = 24000) {
  const pcmBytes = base64ToUint8Array(base64Pcm);
  const numChannels = 1;
  const bitsPerSample = 16;
  const byteRate = (sampleRate * numChannels * bitsPerSample) / 8;
  const blockAlign = (numChannels * bitsPerSample) / 8;

  const wavBuffer = new ArrayBuffer(44 + pcmBytes.length);
  const view = new DataView(wavBuffer);

  writeAscii(view, 0, 'RIFF');
  view.setUint32(4, 36 + pcmBytes.length, true);
  writeAscii(view, 8, 'WAVE');
  writeAscii(view, 12, 'fmt ');
  view.setUint32(16, 16, true); // PCM subchunk size
  view.setUint16(20, 1, true); // PCM format
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, byteRate, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, bitsPerSample, true);
  writeAscii(view, 36, 'data');
  view.setUint32(40, pcmBytes.length, true);

  const wavBytes = new Uint8Array(wavBuffer);
  wavBytes.set(pcmBytes, 44);
  return uint8ArrayToBase64(wavBytes);
}

function parseSampleRateFromMime(mimeType) {
  const match = /rate=(\d+)/i.exec(mimeType || '');
  return match ? Number(match[1]) || 24000 : 24000;
}

async function parseErrorDetail(response) {
  try {
    const json = await response.json();
    return json?.error?.message || json?.detail?.message || json?.detail || '';
  } catch {
    return '';
  }
}

function buildProviderHttpError(providerLabel, status, detail) {
  const suffix = detail ? ` (${detail})` : '';

  if (status === 401 || status === 403) {
    return new Error(`Invalid or unauthorized ${providerLabel} API key. Check your EchoCast settings.`);
  }
  if (status === 400 && /api key/i.test(String(detail))) {
    return new Error(`Invalid ${providerLabel} API key. Check your EchoCast settings.`);
  }
  if (status === 429) {
    return new Error(`${providerLabel} rate limit reached. Wait a moment and try again.`);
  }
  if (status >= 500) {
    return new Error(`${providerLabel} TTS service is temporarily unavailable. Please try again.`);
  }
  return new Error(`${providerLabel} TTS failed with status ${status}${suffix}.`);
}

async function synthesizeWithGemini({ segment, voiceName, apiKey, signal }) {
  const trimmedKey = typeof apiKey === 'string' ? apiKey.trim() : '';
  if (!trimmedKey) {
    throw new Error('Add your Gemini API key in the EchoCast popup first.');
  }

  const textToSpeak = segment.annotatedText || segment.text || '';
  const style = segment.stylePrompt || '';

  const payload = {
    contents: [
      {
        role: 'user',
        parts: [
          {
            text: textToSpeak,
            speechMetadata: {
              style,
            },
          },
        ],
      },
    ],
    generationConfig: {
      responseModalities: ['AUDIO'],
      speechConfig: {
        voiceConfig: {
          prebuiltVoiceConfig: {
            voiceName: voiceName || 'Kore',
          },
        },
      },
    },
  };

  let response;
  try {
    response = await fetch(GEMINI_TTS_ENDPOINT, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': trimmedKey,
      },
      body: JSON.stringify(payload),
      signal,
    });
  } catch (err) {
    if (err && err.name === 'AbortError') {
      throw err;
    }
    throw new Error('Network error reaching Gemini TTS. Check your connection and try again.');
  }

  if (!response.ok) {
    const detail = await parseErrorDetail(response);
    throw buildProviderHttpError('Gemini', response.status, detail);
  }

  let data;
  try {
    data = await response.json();
  } catch {
    throw new Error('Gemini TTS returned an invalid JSON response.');
  }

  const parts = data?.candidates?.[0]?.content?.parts || [];
  const audioPart = parts.find((part) => part?.inlineData?.data);
  if (!audioPart) {
    throw new Error('Gemini TTS returned no audio data for this segment.');
  }

  const rawBase64 = audioPart.inlineData.data;
  const rawMime = audioPart.inlineData.mimeType || 'audio/wav';

  if (/^audio\/l16/i.test(rawMime)) {
    const sampleRate = parseSampleRateFromMime(rawMime);
    return {
      audioBase64: pcmBase64ToWavBase64(rawBase64, sampleRate),
      mimeType: 'audio/wav',
    };
  }

  return {
    audioBase64: rawBase64,
    mimeType: rawMime,
  };
}

async function synthesizeWithElevenLabs({ segment, voiceName, apiKey, signal }) {
  const trimmedKey = typeof apiKey === 'string' ? apiKey.trim() : '';
  if (!trimmedKey) {
    throw new Error('Add your ElevenLabs API key in the EchoCast popup first.');
  }

  const voiceId = ELEVENLABS_VOICE_MAP[voiceName] || ELEVENLABS_VOICE_MAP.Kore;
  const textToSpeak = segment.annotatedText || segment.text || '';

  let response;
  try {
    response = await fetch(`${ELEVENLABS_TTS_BASE}/${voiceId}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'audio/mpeg',
        'xi-api-key': trimmedKey,
      },
      body: JSON.stringify({
        text: textToSpeak,
        model_id: 'eleven_v3',
      }),
      signal,
    });
  } catch (err) {
    if (err && err.name === 'AbortError') {
      throw err;
    }
    throw new Error('Network error reaching ElevenLabs TTS. Check your connection and try again.');
  }

  if (!response.ok) {
    const detail = await parseErrorDetail(response);
    throw buildProviderHttpError('ElevenLabs', response.status, detail);
  }

  const buffer = await response.arrayBuffer();
  if (!buffer || buffer.byteLength === 0) {
    throw new Error('ElevenLabs returned an empty audio buffer.');
  }

  return {
    audioBase64: uint8ArrayToBase64(new Uint8Array(buffer)),
    mimeType: 'audio/mpeg',
  };
}

/**
 * Synthesizes a directed segment into playable base64 audio.
 *
 * @param {Object} params
 * @param {Object} params.segment
 * @param {string} params.voiceName
 * @param {Object} params.settings
 * @param {AbortSignal} [params.signal]
 * @returns {Promise<{audioBase64: string, mimeType: string}>}
 */
export async function synthesizeSegment({ segment, voiceName, settings = {}, signal }) {
  if (!segment) {
    throw new Error('Missing segment to synthesize.');
  }

  const provider = settings.ttsProvider || 'gemini';
  if (provider === 'elevenlabs') {
    return synthesizeWithElevenLabs({
      segment,
      voiceName,
      apiKey: settings.elevenlabsApiKey || settings.elevenLabsApiKey || '',
      signal,
    });
  }

  return synthesizeWithGemini({
    segment,
    voiceName,
    apiKey: settings.geminiApiKey || '',
    signal,
  });
}
