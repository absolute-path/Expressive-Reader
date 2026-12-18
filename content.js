/**
 * EchoCast — Content Script
 * Phase 2: Selection detection, surrounding context capture, Shadow DOM floating pill & mini-player.
 */

(() => {
  'use strict';

  const HOST_ID = 'echocast-root';
  if (document.getElementById(HOST_ID)) {
    return;
  }

  const STORAGE_KEY_FLOATING_BTN = 'showFloatingButton';
  const STORAGE_KEY_PLAYBACK_RATE = 'playbackRate';
  const SPEED_STEPS = ['0.85x', '1x', '1.15x', '1.3x'];
  const SKIP_TAGS = new Set([
    'SCRIPT',
    'STYLE',
    'NOSCRIPT',
    'TEMPLATE',
    'SVG',
    'INPUT',
    'TEXTAREA',
    'SELECT',
  ]);

  const state = {
    showFloatingButton: true,
    isPlayerVisible: false,
    playbackStatus: 'idle', // 'idle' | 'connecting' | 'analyzing' | 'synthesizing' | 'ready' | 'playing' | 'paused' | 'finished' | 'error'
    speedIndex: 1, // '1x'
    activeRange: null,
    sceneMood: '',
    segments: [],
    currentIndex: 0,
    totalSegments: 0,
    hasPendingBatches: false,
  };

  // ---------------------------------------------------------------------------
  // Shadow DOM Host & UI Construction
  // ---------------------------------------------------------------------------

  const host = document.createElement('div');
  host.id = HOST_ID;
  host.style.cssText = [
    'all: initial',
    'position: fixed',
    'top: 0',
    'left: 0',
    'width: 0',
    'height: 0',
    'overflow: visible',
    'z-index: 2147483647',
    'pointer-events: none',
  ].join(';');

  const shadow = host.attachShadow({ mode: 'open' });

  const styleEl = document.createElement('style');
  styleEl.textContent = `
    :host {
      all: initial;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Inter, sans-serif;
      font-size: 13px;
      line-height: 1.4;
      color: #eef0f6;
      -webkit-font-smoothing: antialiased;
    }

    *, *::before, *::after {
      box-sizing: border-box;
      margin: 0;
      padding: 0;
    }

    [hidden] {
      display: none !important;
    }

    /* Floating Selection Trigger Pill */
    .ec-pill {
      position: fixed;
      top: 0;
      left: 0;
      z-index: 2147483647;
      pointer-events: auto;
      display: inline-flex;
      align-items: center;
      gap: 6px;
      height: 30px;
      padding: 0 11px 0 9px;
      border-radius: 999px;
      border: 1px solid #2b3142;
      background: #151821;
      color: #eef0f6;
      font-family: inherit;
      font-size: 12px;
      font-weight: 500;
      letter-spacing: 0.01em;
      cursor: pointer;
      box-shadow: 0 8px 22px rgba(0, 0, 0, 0.45), 0 0 0 1px rgba(99, 102, 241, 0.16);
      transition: background-color 0.15s ease, border-color 0.15s ease, transform 0.1s ease;
      user-select: none;
    }

    .ec-pill:hover {
      background: #1c202b;
      border-color: #6366f1;
    }

    .ec-pill:active {
      transform: scale(0.97);
    }

    .ec-pill-icon {
      color: #818cf8;
      display: inline-flex;
      align-items: center;
      justify-content: center;
    }

    /* Floating Mini-Player Bar */
    .ec-player {
      position: fixed;
      right: 20px;
      bottom: 20px;
      z-index: 2147483647;
      pointer-events: auto;
      width: 320px;
      max-width: calc(100vw - 24px);
      background: #151821;
      border: 1px solid #252a38;
      border-radius: 12px;
      padding: 11px 12px;
      display: flex;
      flex-direction: column;
      gap: 9px;
      box-shadow: 0 14px 36px rgba(0, 0, 0, 0.55), 0 0 0 1px rgba(255, 255, 255, 0.03);
      font-family: inherit;
    }

    .ec-player-top {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
    }

    .ec-player-top-right {
      display: inline-flex;
      align-items: center;
      gap: 6px;
    }

    .ec-counter {
      font-size: 11px;
      font-weight: 500;
      color: #8b93a7;
      font-variant-numeric: tabular-nums;
      padding: 1px 6px;
      border-radius: 999px;
      background: #1c202b;
      border: 1px solid #252a38;
    }

    .ec-status {
      display: inline-flex;
      align-items: center;
      gap: 7px;
      font-size: 11.5px;
      font-weight: 600;
      color: #eef0f6;
      letter-spacing: 0.01em;
    }

    .ec-status-dot {
      width: 7px;
      height: 7px;
      border-radius: 50%;
      background: #8b93a7;
      flex-shrink: 0;
      transition: background-color 0.2s ease, box-shadow 0.2s ease;
    }

    .ec-status-dot[data-status="connecting"],
    .ec-status-dot[data-status="analyzing"] {
      background: #fbbf24;
      box-shadow: 0 0 0 3px rgba(251, 191, 36, 0.18);
    }

    .ec-status-dot[data-status="synthesizing"] {
      background: #818cf8;
      box-shadow: 0 0 0 3px rgba(129, 140, 248, 0.22);
    }

    .ec-status-dot[data-status="ready"],
    .ec-status-dot[data-status="finished"] {
      background: #34d399;
      box-shadow: 0 0 0 3px rgba(52, 211, 153, 0.16);
    }

    .ec-status-dot[data-status="playing"] {
      background: #6366f1;
      box-shadow: 0 0 0 3px rgba(99, 102, 241, 0.22);
    }

    .ec-status-dot[data-status="paused"] {
      background: #8b93a7;
    }

    .ec-status-dot[data-status="error"] {
      background: #f87171;
      box-shadow: 0 0 0 3px rgba(248, 113, 113, 0.18);
    }

    .ec-close-btn {
      width: 24px;
      height: 24px;
      border: none;
      border-radius: 6px;
      background: transparent;
      color: #8b93a7;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      cursor: pointer;
      transition: background-color 0.15s ease, color 0.15s ease;
    }

    .ec-close-btn:hover {
      background: #1c202b;
      color: #eef0f6;
    }

    .ec-badge {
      font-size: 11.5px;
      color: #a5b4fc;
      background: rgba(99, 102, 241, 0.12);
      border: 1px solid rgba(99, 102, 241, 0.24);
      border-radius: 7px;
      padding: 5px 8px;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    .ec-badge[data-error="true"] {
      color: #fca5a5;
      background: rgba(248, 113, 113, 0.12);
      border-color: rgba(248, 113, 113, 0.28);
      white-space: normal;
      overflow: visible;
      text-overflow: clip;
      line-height: 1.35;
    }

    .ec-progress-track {
      position: relative;
      width: 100%;
      height: 3px;
      border-radius: 999px;
      background: #222736;
      overflow: hidden;
    }

    .ec-progress-fill {
      height: 100%;
      width: 0%;
      border-radius: 999px;
      background: #6366f1;
      transition: width 0.25s ease, background-color 0.2s ease;
    }

    .ec-progress-fill[data-status="finished"] {
      background: #34d399;
    }

    .ec-progress-fill[data-status="error"] {
      background: #f87171;
    }

    .ec-progress-fill[data-indeterminate="true"] {
      position: absolute;
      width: 40% !important;
      background: linear-gradient(90deg, transparent, #818cf8, transparent);
      animation: ec-indeterminate 1.15s ease-in-out infinite;
    }

    @keyframes ec-indeterminate {
      0% {
        left: -40%;
      }
      100% {
        left: 100%;
      }
    }

    .ec-controls {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding-top: 2px;
    }

    .ec-transport {
      display: inline-flex;
      align-items: center;
      gap: 6px;
    }

    .ec-btn {
      height: 30px;
      border: 1px solid #252a38;
      border-radius: 8px;
      background: #1c202b;
      color: #eef0f6;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      cursor: pointer;
      font-family: inherit;
      transition: background-color 0.15s ease, border-color 0.15s ease, transform 0.1s ease;
    }

    .ec-btn:hover:not(:disabled) {
      background: #232837;
      border-color: #343b4f;
    }

    .ec-btn:active:not(:disabled) {
      transform: scale(0.96);
    }

    .ec-btn:disabled {
      opacity: 0.38;
      cursor: not-allowed;
    }

    .ec-btn-icon {
      width: 30px;
      color: #cbd5e1;
    }

    .ec-btn-play {
      width: 36px;
      background: #6366f1;
      border-color: #6366f1;
      color: #ffffff;
    }

    .ec-btn-play:hover {
      background: #5558e6;
      border-color: #5558e6;
    }

    .ec-btn-speed {
      min-width: 48px;
      padding: 0 9px;
      font-size: 11.5px;
      font-weight: 600;
      color: #cbd5e1;
      font-variant-numeric: tabular-nums;
    }

    .ec-icon-pause {
      display: none;
    }

    .ec-btn-play[data-playing="true"] .ec-icon-play {
      display: none;
    }

    .ec-btn-play[data-playing="true"] .ec-icon-pause {
      display: block;
    }
  `;

  const container = document.createElement('div');
  container.innerHTML = `
    <button type="button" class="ec-pill" id="ecPill" hidden aria-label="Read selected text with EchoCast">
      <span class="ec-pill-icon" aria-hidden="true">
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round">
          <path d="M4 10v4" />
          <path d="M9 6v12" />
          <path d="M14 4v16" />
          <path d="M19 8v8" />
        </svg>
      </span>
      <span>Read</span>
    </button>

    <section class="ec-player" id="ecPlayer" hidden role="region" aria-label="EchoCast Mini-Player">
      <div class="ec-player-top">
        <div class="ec-status">
          <span class="ec-status-dot" id="ecStatusDot" data-status="idle"></span>
          <span id="ecStatusText">Ready</span>
        </div>
        <div class="ec-player-top-right">
          <span class="ec-counter" id="ecCounter" hidden>1 / 1</span>
          <button type="button" class="ec-close-btn" id="ecCloseBtn" aria-label="Close EchoCast mini-player" title="Close">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round">
              <line x1="18" y1="6" x2="6" y2="18" />
              <line x1="6" y1="6" x2="18" y2="18" />
            </svg>
          </button>
        </div>
      </div>

      <div class="ec-badge" id="ecBadge">Narrator • Ready</div>

      <div class="ec-progress-track" aria-hidden="true">
        <div class="ec-progress-fill" id="ecProgressFill"></div>
      </div>

      <div class="ec-controls">
        <div class="ec-transport">
          <button type="button" class="ec-btn ec-btn-icon" id="ecPrevBtn" aria-label="Previous segment" title="Previous">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
              <polygon points="19 20 9 12 19 4 19 20" />
              <line x1="5" y1="19" x2="5" y2="5" />
            </svg>
          </button>
          <button type="button" class="ec-btn ec-btn-play" id="ecPlayPauseBtn" data-playing="false" aria-label="Play" title="Play / Pause">
            <svg class="ec-icon-play" width="14" height="14" viewBox="0 0 24 24" fill="currentColor">
              <polygon points="6 4 20 12 6 20 6 4" />
            </svg>
            <svg class="ec-icon-pause" width="14" height="14" viewBox="0 0 24 24" fill="currentColor">
              <rect x="6" y="4" width="4" height="16" rx="1" />
              <rect x="14" y="4" width="4" height="16" rx="1" />
            </svg>
          </button>
          <button type="button" class="ec-btn ec-btn-icon" id="ecNextBtn" aria-label="Next segment" title="Next">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
              <polygon points="5 4 15 12 5 20 5 4" />
              <line x1="19" y1="5" x2="19" y2="19" />
            </svg>
          </button>
        </div>

        <button type="button" class="ec-btn ec-btn-speed" id="ecSpeedBtn" aria-label="Playback speed" title="Cycle playback speed">
          1x
        </button>
      </div>
    </section>
  `;

  shadow.appendChild(styleEl);
  shadow.appendChild(container);
  (document.documentElement || document.body).appendChild(host);

  const ui = {
    pill: shadow.getElementById('ecPill'),
    player: shadow.getElementById('ecPlayer'),
    statusDot: shadow.getElementById('ecStatusDot'),
    statusText: shadow.getElementById('ecStatusText'),
    counter: shadow.getElementById('ecCounter'),
    badge: shadow.getElementById('ecBadge'),
    progressFill: shadow.getElementById('ecProgressFill'),
    prevBtn: shadow.getElementById('ecPrevBtn'),
    playPauseBtn: shadow.getElementById('ecPlayPauseBtn'),
    nextBtn: shadow.getElementById('ecNextBtn'),
    speedBtn: shadow.getElementById('ecSpeedBtn'),
    closeBtn: shadow.getElementById('ecCloseBtn'),
  };

  // ---------------------------------------------------------------------------
  // Selection & Editable Guard Helpers
  // ---------------------------------------------------------------------------

  function isEventInsideHost(event) {
    if (!event) return false;
    if (typeof event.composedPath === 'function') {
      return event.composedPath().includes(host);
    }
    return event.target === host || host.contains(event.target);
  }

  function isNodeEditable(node) {
    if (!node) return false;
    let el = node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement;
    while (el) {
      if (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable) {
        return true;
      }
      el = el.parentElement;
    }
    return false;
  }

  function isEditableContext(event, selection) {
    if (isNodeEditable(document.activeElement)) return true;
    if (event && isNodeEditable(event.target)) return true;
    if (selection) {
      if (isNodeEditable(selection.anchorNode) || isNodeEditable(selection.focusNode)) {
        return true;
      }
    }
    return false;
  }

  function getValidSelection(event) {
    const selection = window.getSelection();
    if (!selection || selection.rangeCount === 0 || selection.isCollapsed) {
      return null;
    }
    if (isEditableContext(event, selection)) {
      return null;
    }
    const cleaned = selection.toString().replace(/^\s+|\s+$/g, '');
    if (cleaned.length < 3) {
      return null;
    }
    return {
      selection,
      range: selection.getRangeAt(0).cloneRange(),
      selectedText: cleaned,
    };
  }

  // ---------------------------------------------------------------------------
  // Surrounding Context Extraction
  // ---------------------------------------------------------------------------

  function findContextContainer(range) {
    const common = range.commonAncestorContainer;
    const startEl = common.nodeType === Node.ELEMENT_NODE ? common : common.parentElement;
    if (!startEl) {
      return document.body || document.documentElement;
    }

    const minDesiredLength = range.toString().length + 600;
    let current = startEl;
    while (current && current !== document.body && current !== document.documentElement) {
      const tag = current.tagName;
      if (tag === 'ARTICLE' || tag === 'MAIN' || current.getAttribute('role') === 'main') {
        return current;
      }
      if (tag === 'SECTION' && (current.textContent || '').length >= minDesiredLength) {
        return current;
      }
      current = current.parentElement;
    }

    return document.body || document.documentElement;
  }

  function createTextNodeFilter(container) {
    const visibilityCache = new WeakMap();

    function isElementVisible(el) {
      if (visibilityCache.has(el)) {
        return visibilityCache.get(el);
      }
      if (el.id === HOST_ID || SKIP_TAGS.has(el.tagName) || el.hidden) {
        visibilityCache.set(el, false);
        return false;
      }
      const style = window.getComputedStyle(el);
      const visible = style.display !== 'none' && style.visibility !== 'hidden';
      visibilityCache.set(el, visible);
      return visible;
    }

    return {
      acceptNode(textNode) {
        let el = textNode.parentElement;
        while (el) {
          if (!isElementVisible(el)) {
            return NodeFilter.FILTER_REJECT;
          }
          if (el === container) {
            break;
          }
          el = el.parentElement;
        }
        return textNode.nodeValue && textNode.nodeValue.trim().length > 0
          ? NodeFilter.FILTER_ACCEPT
          : NodeFilter.FILTER_SKIP;
      },
    };
  }

  function deepestLastChild(node) {
    let cur = node;
    while (cur && cur.lastChild) {
      cur = cur.lastChild;
    }
    return cur;
  }

  function normalizeSegment(text) {
    return text.replace(/\s+/g, ' ').trim();
  }

  function joinChunks(chunks) {
    return chunks.join(' ').replace(/\s+/g, ' ').trim();
  }

  function collectContextBefore(container, range, filter, maxChars) {
    const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT, filter);
    const parts = [];
    let approxLen = 0;

    function pushFront(raw) {
      const norm = normalizeSegment(raw);
      if (!norm) return;
      parts.unshift(norm);
      approxLen += norm.length + 1;
    }

    const sc = range.startContainer;
    const so = range.startOffset;

    if (sc.nodeType === Node.TEXT_NODE) {
      if (filter.acceptNode(sc) === NodeFilter.FILTER_ACCEPT) {
        pushFront(sc.nodeValue.slice(0, so));
      }
      walker.currentNode = sc;
    } else if (so > 0 && sc.childNodes[so - 1]) {
      const target = deepestLastChild(sc.childNodes[so - 1]);
      if (target && target.nodeType === Node.TEXT_NODE && filter.acceptNode(target) === NodeFilter.FILTER_ACCEPT) {
        pushFront(target.nodeValue);
      }
      walker.currentNode = target || sc;
    } else {
      walker.currentNode = sc;
    }

    while (approxLen < maxChars + 40 && walker.previousNode()) {
      pushFront(walker.currentNode.nodeValue);
    }

    const joined = joinChunks(parts);
    return joined.length > maxChars ? joined.slice(-maxChars).trimStart() : joined;
  }

  function collectContextAfter(container, range, filter, maxChars) {
    const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT, filter);
    const parts = [];
    let approxLen = 0;

    function pushBack(raw) {
      const norm = normalizeSegment(raw);
      if (!norm) return;
      parts.push(norm);
      approxLen += norm.length + 1;
    }

    const ec = range.endContainer;
    const eo = range.endOffset;

    if (ec.nodeType === Node.TEXT_NODE) {
      if (filter.acceptNode(ec) === NodeFilter.FILTER_ACCEPT) {
        pushBack(ec.nodeValue.slice(eo));
      }
      walker.currentNode = ec;
    } else if (eo === 0) {
      walker.currentNode = ec;
    } else if (eo < ec.childNodes.length) {
      walker.currentNode = deepestLastChild(ec.childNodes[eo - 1]) || ec;
    } else {
      walker.currentNode = deepestLastChild(ec);
    }

    while (approxLen < maxChars + 40 && walker.nextNode()) {
      pushBack(walker.currentNode.nodeValue);
    }

    const joined = joinChunks(parts);
    return joined.length > maxChars ? joined.slice(0, maxChars).trimEnd() : joined;
  }

  function extractPayload(validSelection, fallbackText = '') {
    if (!validSelection) {
      const cleanedFallback = (fallbackText || '').replace(/^\s+|\s+$/g, '');
      return {
        selectedText: cleanedFallback,
        contextBefore: '',
        contextAfter: '',
        pageTitle: document.title,
        pageUrl: window.location.href,
      };
    }

    const { range, selectedText } = validSelection;
    const container = findContextContainer(range);
    const filter = createTextNodeFilter(container);

    return {
      selectedText,
      contextBefore: collectContextBefore(container, range, filter, 500),
      contextAfter: collectContextAfter(container, range, filter, 300),
      pageTitle: document.title,
      pageUrl: window.location.href,
    };
  }

  // ---------------------------------------------------------------------------
  // Floating Pill Positioning & Visibility
  // ---------------------------------------------------------------------------

  function getSelectionAnchorRect(range) {
    const rects = range.getClientRects();
    for (let i = rects.length - 1; i >= 0; i -= 1) {
      if (rects[i].width > 0 || rects[i].height > 0) {
        return rects[i];
      }
    }
    return range.getBoundingClientRect();
  }

  function showPillForRange(range) {
    if (!state.showFloatingButton || !range) {
      hidePill();
      return;
    }

    const rect = getSelectionAnchorRect(range);
    if (!rect || (rect.width === 0 && rect.height === 0)) {
      hidePill();
      return;
    }

    ui.pill.style.visibility = 'hidden';
    ui.pill.hidden = false;

    const pillRect = ui.pill.getBoundingClientRect();
    const margin = 8;
    const gap = 8;

    let left = rect.right - pillRect.width * 0.5;
    let top = rect.bottom + gap;

    if (top + pillRect.height + margin > window.innerHeight) {
      top = rect.top - pillRect.height - gap;
    }

    const maxLeft = Math.max(margin, window.innerWidth - pillRect.width - margin);
    const maxTop = Math.max(margin, window.innerHeight - pillRect.height - margin);

    left = Math.min(Math.max(margin, left), maxLeft);
    top = Math.min(Math.max(margin, top), maxTop);

    ui.pill.style.left = `${Math.round(left)}px`;
    ui.pill.style.top = `${Math.round(top)}px`;
    ui.pill.style.visibility = 'visible';
  }

  function hidePill() {
    ui.pill.hidden = true;
  }

  // ---------------------------------------------------------------------------
  // Mini-Player State & Rendering
  // ---------------------------------------------------------------------------

  const STATUS_LABELS = {
    idle: 'Idle',
    connecting: 'Connecting...',
    analyzing: 'Analyzing...',
    synthesizing: 'Synthesizing...',
    ready: 'Ready',
    playing: 'Playing',
    paused: 'Paused',
    finished: 'Finished',
    error: 'Error',
  };

  function getCurrentPlaybackRate() {
    return parseFloat(SPEED_STEPS[state.speedIndex]) || 1;
  }

  function applyStoredPlaybackRate(rateValue) {
    const targetRate = Number(rateValue) || 1;
    const foundIndex = SPEED_STEPS.findIndex(
      (label) => Math.abs(parseFloat(label) - targetRate) < 0.01
    );
    state.speedIndex = foundIndex >= 0 ? foundIndex : 1;
    ui.speedBtn.textContent = SPEED_STEPS[state.speedIndex];
  }

  function updateProgressBar() {
    const status = state.playbackStatus;
    const isBusy =
      status === 'connecting' || status === 'analyzing' || status === 'synthesizing';

    ui.progressFill.dataset.status = status;
    ui.progressFill.dataset.indeterminate = String(isBusy);

    if (isBusy) {
      ui.progressFill.style.width = '';
      return;
    }

    const total = state.totalSegments || state.segments.length;
    if (status === 'idle' || total <= 0) {
      ui.progressFill.style.width = '0%';
      return;
    }

    if (status === 'finished') {
      ui.progressFill.style.width = '100%';
      return;
    }

    const clampedIndex = Math.max(0, Math.min(state.currentIndex, total - 1));
    const percent = Math.round(((clampedIndex + 1) / total) * 100);
    ui.progressFill.style.width = `${percent}%`;
  }

  function setPlayerStatus(status, badgeText, isError = false) {
    state.playbackStatus = status;
    ui.statusDot.dataset.status = status;
    ui.statusText.textContent = STATUS_LABELS[status] || status;

    const isPlaying = status === 'playing';
    ui.playPauseBtn.dataset.playing = String(isPlaying);
    ui.playPauseBtn.setAttribute('aria-label', isPlaying ? 'Pause' : 'Play');

    ui.badge.dataset.error = String(Boolean(isError));
    if (typeof badgeText === 'string') {
      ui.badge.textContent = badgeText;
      if (isError) {
        ui.badge.removeAttribute('title');
      }
    }

    updateProgressBar();
  }

  function updateNavigationButtons() {
    const total = state.totalSegments || state.segments.length;
    if (total <= 0) {
      ui.counter.hidden = true;
      ui.prevBtn.disabled = true;
      ui.nextBtn.disabled = true;
      return;
    }

    const clampedIndex = Math.max(0, Math.min(state.currentIndex, total - 1));
    state.currentIndex = clampedIndex;
    ui.counter.hidden = false;
    const suffix = state.hasPendingBatches ? '+' : '';
    ui.counter.textContent = `Line ${clampedIndex + 1} / ${total}${suffix}`;
    ui.prevBtn.disabled = clampedIndex <= 0;
    ui.nextBtn.disabled = clampedIndex >= total - 1 && !state.hasPendingBatches;
  }

  function applyPlayerUpdate(update) {
    if (!update || !update.status) return;
    openMiniPlayer();

    if (typeof update.sceneMood === 'string') {
      state.sceneMood = update.sceneMood;
    }
    if (Array.isArray(update.segments)) {
      state.segments = update.segments;
    }
    if (typeof update.currentIndex === 'number') {
      state.currentIndex = update.currentIndex;
    }
    if (typeof update.totalSegments === 'number') {
      state.totalSegments = update.totalSegments;
    } else if (Array.isArray(update.segments)) {
      state.totalSegments = update.segments.length;
    }
    if (typeof update.hasPendingBatches === 'boolean') {
      state.hasPendingBatches = update.hasPendingBatches;
    }

    if (update.status === 'analyzing') {
      if (typeof update.totalSegments !== 'number' || update.totalSegments === 0) {
        state.segments = [];
        state.currentIndex = 0;
        state.totalSegments = 0;
        state.hasPendingBatches = false;
        state.sceneMood = '';
      }
      updateNavigationButtons();
      setPlayerStatus(
        'analyzing',
        `${update.speaker || 'Director'} • ${update.emotion || 'Analyzing tone...'}`
      );
      return;
    }

    if (update.status === 'error') {
      updateNavigationButtons();
      setPlayerStatus('error', update.error || 'Playback failed.', true);
      return;
    }

    const activeSeg = state.segments[state.currentIndex];
    const speaker = update.speaker || activeSeg?.speaker || 'Narrator';
    const emotion = update.emotion || activeSeg?.emotion || STATUS_LABELS[update.status] || 'Ready';
    const badgeText = `${speaker} • ${emotion}`;

    if (activeSeg) {
      ui.badge.title = [activeSeg.stylePrompt, activeSeg.annotatedText].filter(Boolean).join('\n\n');
    }

    updateNavigationButtons();
    setPlayerStatus(update.status, badgeText, false);
  }

  function openMiniPlayer() {
    state.isPlayerVisible = true;
    ui.player.hidden = false;
  }

  function closeMiniPlayer() {
    state.isPlayerVisible = false;
    state.segments = [];
    state.currentIndex = 0;
    state.totalSegments = 0;
    state.hasPendingBatches = false;
    state.sceneMood = '';
    ui.player.hidden = true;
    ui.badge.removeAttribute('title');
    updateNavigationButtons();
    setPlayerStatus('idle', 'Narrator • Ready');
  }

  function sendPlayerControl(action, extra = {}) {
    chrome.runtime.sendMessage(
      {
        type: 'PLAYER_CONTROL',
        action,
        ...extra,
      },
      (response) => {
        if (chrome.runtime.lastError) {
          if (action !== 'stop') {
            setPlayerStatus('error', 'Connection error — reload page', true);
          }
          return;
        }
        if (response && !response.ok && response.error && action !== 'stop') {
          setPlayerStatus('error', response.error, true);
        }
      }
    );
  }

  function triggerReading(fallbackText = '') {
    const valid = getValidSelection();
    const payload = extractPayload(valid, fallbackText);
    if (!payload.selectedText || payload.selectedText.length < 3) {
      return;
    }

    hidePill();
    openMiniPlayer();
    state.segments = [];
    state.currentIndex = 0;
    state.totalSegments = 0;
    state.hasPendingBatches = false;
    updateNavigationButtons();
    setPlayerStatus('connecting', 'Preparing selection...');

    chrome.runtime.sendMessage(
      {
        type: 'START_READING',
        playbackRate: getCurrentPlaybackRate(),
        ...payload,
      },
      (response) => {
        if (chrome.runtime.lastError) {
          console.error('[EchoCast] Messaging error:', chrome.runtime.lastError.message);
          setPlayerStatus('error', 'Connection error — reload page', true);
          return;
        }

        if (response && response.aborted) {
          return;
        }

        if (!response || !response.ok) {
          const errText = response?.error || 'Failed to prepare script.';
          setPlayerStatus('error', errText, true);
        }
      }
    );
  }

  // ---------------------------------------------------------------------------
  // Event Listeners
  // ---------------------------------------------------------------------------

  function handleSelectionChange(event) {
    if (isEventInsideHost(event)) {
      return;
    }

    const valid = getValidSelection(event);
    if (!valid) {
      state.activeRange = null;
      hidePill();
      return;
    }

    state.activeRange = valid.range;
    if (state.showFloatingButton) {
      showPillForRange(valid.range);
    } else {
      hidePill();
    }
  }

  document.addEventListener('mouseup', (event) => {
    setTimeout(() => handleSelectionChange(event), 0);
  });

  document.addEventListener('keyup', (event) => {
    if (event.shiftKey || event.key === 'Shift' || event.key.startsWith('Arrow')) {
      handleSelectionChange(event);
    }
  });

  document.addEventListener('mousedown', (event) => {
    if (isEventInsideHost(event)) {
      return;
    }
    hidePill();
  });

  window.addEventListener(
    'scroll',
    () => {
      if (!ui.pill.hidden && state.activeRange) {
        showPillForRange(state.activeRange);
      }
    },
    { passive: true }
  );

  window.addEventListener(
    'resize',
    () => {
      if (!ui.pill.hidden && state.activeRange) {
        showPillForRange(state.activeRange);
      }
    },
    { passive: true }
  );

  // Prevent mousedown on the pill from clearing the user's text selection
  ui.pill.addEventListener('mousedown', (event) => {
    event.preventDefault();
    event.stopPropagation();
  });

  ui.pill.addEventListener('click', (event) => {
    event.preventDefault();
    event.stopPropagation();
    triggerReading();
  });

  ui.playPauseBtn.addEventListener('click', () => {
    if (
      state.playbackStatus === 'connecting' ||
      state.playbackStatus === 'analyzing' ||
      state.playbackStatus === 'synthesizing'
    ) {
      return;
    }
    sendPlayerControl('togglePlay');
  });

  ui.speedBtn.addEventListener('click', () => {
    state.speedIndex = (state.speedIndex + 1) % SPEED_STEPS.length;
    ui.speedBtn.textContent = SPEED_STEPS[state.speedIndex];
    const nextRate = getCurrentPlaybackRate();
    chrome.storage.local.set({ [STORAGE_KEY_PLAYBACK_RATE]: nextRate });
    if (state.isPlayerVisible && state.playbackStatus !== 'idle') {
      sendPlayerControl('setRate', { playbackRate: nextRate });
    }
  });

  ui.prevBtn.addEventListener('click', () => {
    if (state.currentIndex > 0) {
      sendPlayerControl('prev');
    }
  });

  ui.nextBtn.addEventListener('click', () => {
    const total = state.totalSegments || state.segments.length;
    if (state.currentIndex < total - 1 || state.hasPendingBatches) {
      sendPlayerControl('next');
    }
  });

  ui.closeBtn.addEventListener('click', () => {
    sendPlayerControl('stop');
    closeMiniPlayer();
  });

  // ---------------------------------------------------------------------------
  // Storage Sync & Background Messages
  // ---------------------------------------------------------------------------

  chrome.storage.local.get(
    { [STORAGE_KEY_FLOATING_BTN]: true, [STORAGE_KEY_PLAYBACK_RATE]: 1 },
    (stored) => {
      if (chrome.runtime.lastError) return;
      state.showFloatingButton = Boolean(stored[STORAGE_KEY_FLOATING_BTN]);
      applyStoredPlaybackRate(stored[STORAGE_KEY_PLAYBACK_RATE]);
    }
  );

  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName !== 'local') {
      return;
    }
    if (changes[STORAGE_KEY_FLOATING_BTN]) {
      state.showFloatingButton = Boolean(changes[STORAGE_KEY_FLOATING_BTN].newValue);
      if (!state.showFloatingButton) {
        hidePill();
      } else if (state.activeRange && getValidSelection()) {
        showPillForRange(state.activeRange);
      }
    }
    if (changes[STORAGE_KEY_PLAYBACK_RATE]) {
      applyStoredPlaybackRate(changes[STORAGE_KEY_PLAYBACK_RATE].newValue);
    }
  });

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (!message) {
      return false;
    }

    if (message.type === 'TRIGGER_FROM_CONTEXT_MENU') {
      triggerReading(message.fallbackText || '');
      sendResponse({ ok: true });
      return false;
    }

    if (message.type === 'PLAYER_UPDATE') {
      applyPlayerUpdate(message);
      sendResponse({ ok: true });
      return false;
    }

    return false;
  });
})();
