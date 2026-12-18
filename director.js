/**
 * EchoCast — "Director" AI Module
 * Phase 3: Analyzes selected text + surrounding context via Gemini 3.5 Flash Lite
 * to produce a structured JSON acting script for expressive multi-speaker TTS.
 */

const GEMINI_DIRECTOR_ENDPOINT =
  'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent';

const EXPRESSIVENESS_GUIDANCE = {
  subtle:
    'Expressiveness level: SUBTLE. Keep delivery restrained, calm, and understated with gentle emotional coloring and natural pauses.',
  natural:
    'Expressiveness level: NATURAL. Use authentic, lifelike human emotion, conversational cadence, and realistic shifts between narration and dialogue.',
  dramatic:
    'Expressiveness level: DRAMATIC. Deliver vivid, theatrical audiobook acting with bold emotional contrast, dynamic pacing, and rich vocal texture.',
};

const DIRECTOR_SYSTEM_INSTRUCTION = [
  'You are an expert audiobook and voice-acting director preparing a structured JSON acting script.',
  '',
  'Strict rules:',
  '1. Context Usage: Use `contextBefore`, `contextAfter`, and `pageTitle` ONLY to infer speaker identity, character traits, relationships, and emotional subtext. NEVER copy, paraphrase, or speak context text into `segments`.',
  '2. Exact Word Preservation: Preserve 100% of the words in `selectedText` in exact order across `segments`. Do not skip, summarize, rewrite, or invent any story words.',
  '3. Clean Segmentation: Split into a new segment whenever the speaker changes OR when there is a major emotional or delivery shift (such as narration transitioning into quoted dialogue or back).',
  '4. Speaker Naming: Use "Narrator" for narration. For dialogue, use the character\'s name when known from text or context, or "Character 1", "Character 2", etc. if unnamed. Every segment `speaker` must match an entry in `speakers[].name`.',
  '5. Continuity: If `existingSpeakers` is provided, reuse those exact speaker `name` and `voiceProfile` values whenever those speakers appear.',
  '6. Acting Cues:',
  '   - `emotion`: short 1-3 word UI badge label (e.g., "Whispering urgently", "Dry sarcasm", "Quiet dread").',
  '   - `stylePrompt`: concise natural-language acting direction for sustained delivery (tone, pacing, energy, vocal texture), scaled to the requested expressiveness level.',
  '   - `text`: exact verbatim slice of `selectedText` for this beat.',
  '   - `annotatedText`: exact spoken words of `text`, optionally adding ONLY sparse point-in-time angle-bracket cues (<short pause>, <long pause>, <sigh>, <laugh>, <chuckle>, <gasp>) when clearly implied by the prose or dialogue.',
  '7. Separation of Directions: Keep sustained delivery instructions strictly inside `stylePrompt`. NEVER insert speaker labels (e.g., "Elena:") or bracketed stage directions (e.g., "[whispers]") into `annotatedText`.',
].join('\n');

const DIRECTOR_RESPONSE_SCHEMA = {
  type: 'OBJECT',
  required: ['sceneMood', 'speakers', 'segments'],
  properties: {
    sceneMood: {
      type: 'STRING',
      description: '3-8 word summary of the scene atmosphere.',
    },
    speakers: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        required: ['name', 'role', 'voiceProfile'],
        properties: {
          name: { type: 'STRING' },
          role: { type: 'STRING', enum: ['narrator', 'character'] },
          voiceProfile: { type: 'STRING' },
        },
      },
    },
    segments: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        required: ['speaker', 'emotion', 'stylePrompt', 'text', 'annotatedText'],
        properties: {
          speaker: { type: 'STRING' },
          emotion: { type: 'STRING' },
          stylePrompt: { type: 'STRING' },
          text: { type: 'STRING' },
          annotatedText: { type: 'STRING' },
        },
      },
    },
  },
};

function buildUserPrompt({
  selectedText,
  contextBefore,
  contextAfter,
  pageTitle,
  expressiveness,
  existingSpeakers,
}) {
  const levelKey = String(expressiveness || 'natural').toLowerCase();
  const guidance = EXPRESSIVENESS_GUIDANCE[levelKey] || EXPRESSIVENESS_GUIDANCE.natural;

  const sections = [
    guidance,
    `Page Title: ${pageTitle || 'Unknown'}`,
  ];

  if (Array.isArray(existingSpeakers) && existingSpeakers.length > 0) {
    sections.push(`Existing Speakers (reuse for continuity):\n${JSON.stringify(existingSpeakers)}`);
  }

  sections.push(
    `<context_before>\n${contextBefore || ''}\n</context_before>`,
    `<selected_text>\n${selectedText}\n</selected_text>`,
    `<context_after>\n${contextAfter || ''}\n</context_after>`
  );

  return sections.join('\n\n');
}

async function parseErrorMessage(response) {
  try {
    const errJson = await response.json();
    return errJson?.error?.message || '';
  } catch {
    return '';
  }
}

function buildHttpError(status, apiMessage) {
  const detail = apiMessage ? ` (${apiMessage})` : '';

  if (status === 401 || status === 403) {
    return new Error('Invalid or unauthorized Gemini API key. Check your key in the EchoCast popup.');
  }
  if (status === 400) {
    if (/api key/i.test(apiMessage)) {
      return new Error('Invalid Gemini API key. Check your key in the EchoCast popup.');
    }
    return new Error(`Gemini rejected the request${detail}.`);
  }
  if (status === 429) {
    return new Error('Gemini API rate limit reached. Wait a moment and try again.');
  }
  if (status >= 500) {
    return new Error('Gemini API is temporarily unavailable. Please try again.');
  }
  return new Error(`Gemini API request failed with status ${status}${detail}.`);
}

function normalizeScript(raw) {
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.segments) || raw.segments.length === 0) {
    throw new Error('Director returned an empty script. Try highlighting a longer passage.');
  }

  const speakers = Array.isArray(raw.speakers)
    ? raw.speakers
        .filter((s) => s && typeof s.name === 'string' && s.name.trim())
        .map((s) => ({
          name: s.name.trim(),
          role: s.role === 'character' ? 'character' : 'narrator',
          voiceProfile: String(s.voiceProfile || 'balanced natural voice').trim(),
        }))
    : [];

  const segments = raw.segments
    .filter((seg) => seg && typeof seg.text === 'string' && seg.text.trim())
    .map((seg) => ({
      speaker: String(seg.speaker || 'Narrator').trim() || 'Narrator',
      emotion: String(seg.emotion || 'Neutral').trim() || 'Neutral',
      stylePrompt: String(seg.stylePrompt || 'natural conversational delivery').trim(),
      text: seg.text,
      annotatedText:
        typeof seg.annotatedText === 'string' && seg.annotatedText.trim()
          ? seg.annotatedText
          : seg.text,
    }));

  if (segments.length === 0) {
    throw new Error('Director returned no readable segments.');
  }

  return {
    sceneMood: String(raw.sceneMood || 'Neutral passage').trim(),
    speakers,
    segments,
  };
}

/**
 * Analyzes selected webpage text and surrounding context to produce a directed JSON script.
 *
 * @param {Object} params
 * @param {string} params.selectedText
 * @param {string} [params.contextBefore]
 * @param {string} [params.contextAfter]
 * @param {string} [params.pageTitle]
 * @param {string} [params.expressiveness]
 * @param {string} params.apiKey
 * @param {Array} [params.existingSpeakers]
 * @param {AbortSignal} [params.signal]
 * @returns {Promise<{sceneMood: string, speakers: Array, segments: Array}>}
 */
export async function directScript({
  selectedText,
  contextBefore = '',
  contextAfter = '',
  pageTitle = '',
  expressiveness = 'natural',
  apiKey,
  existingSpeakers = [],
  signal,
}) {
  const trimmedKey = typeof apiKey === 'string' ? apiKey.trim() : '';
  if (!trimmedKey) {
    throw new Error('Add your Gemini API key in the EchoCast popup first.');
  }

  const trimmedSelection = typeof selectedText === 'string' ? selectedText.trim() : '';
  if (!trimmedSelection) {
    throw new Error('No text was selected to read.');
  }

  const requestBody = {
    systemInstruction: {
      parts: [{ text: DIRECTOR_SYSTEM_INSTRUCTION }],
    },
    contents: [
      {
        role: 'user',
        parts: [
          {
            text: buildUserPrompt({
              selectedText: trimmedSelection,
              contextBefore,
              contextAfter,
              pageTitle,
              expressiveness,
              existingSpeakers,
            }),
          },
        ],
      },
    ],
    generationConfig: {
      temperature: 0.4,
      responseMimeType: 'application/json',
      responseSchema: DIRECTOR_RESPONSE_SCHEMA,
    },
  };

  let response;
  try {
    response = await fetch(GEMINI_DIRECTOR_ENDPOINT, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': trimmedKey,
      },
      body: JSON.stringify(requestBody),
      signal,
    });
  } catch (err) {
    if (err && err.name === 'AbortError') {
      throw err;
    }
    throw new Error('Network error contacting Gemini API. Check your connection and try again.');
  }

  if (!response.ok) {
    const apiMessage = await parseErrorMessage(response);
    throw buildHttpError(response.status, apiMessage);
  }

  let data;
  try {
    data = await response.json();
  } catch {
    throw new Error('Received an invalid JSON envelope from Gemini API.');
  }

  const candidate = data?.candidates?.[0];
  const rawText = (candidate?.content?.parts || [])
    .map((part) => (typeof part.text === 'string' ? part.text : ''))
    .join('')
    .trim();

  if (!rawText) {
    const reason = candidate?.finishReason ? ` (${candidate.finishReason})` : '';
    throw new Error(`Gemini returned an empty response${reason}.`);
  }

  let parsed;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    throw new Error('Director returned malformed script JSON. Please try again.');
  }

  return normalizeScript(parsed);
}
