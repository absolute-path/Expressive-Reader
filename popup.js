/**
 * EchoCast — Settings Popup Controller
 * Loads and persists user preferences in chrome.storage.local.
 */

const DEFAULT_SETTINGS = {
  ttsProvider: 'gemini',
  geminiApiKey: '',
  elevenlabsApiKey: '',
  defaultVoice: 'Kore',
  expressiveness: 'natural',
  showFloatingButton: true,
};

let savedTimerId = null;

function syncProviderVisibility(providerSelect, elevenlabsGroup) {
  const isElevenLabs = providerSelect.value === 'elevenlabs';
  elevenlabsGroup.classList.toggle('is-hidden', !isElevenLabs);
}

function toggleKeyVisibility(button) {
  const targetId = button.dataset.toggleFor;
  const input = document.getElementById(targetId);
  if (!input) return;

  const isRevealed = input.type === 'text';
  input.type = isRevealed ? 'password' : 'text';
  button.setAttribute('aria-pressed', String(!isRevealed));
}

function showSavedFeedback(statusEl) {
  if (savedTimerId) {
    clearTimeout(savedTimerId);
  }
  statusEl.classList.add('is-visible');
  savedTimerId = setTimeout(() => {
    statusEl.classList.remove('is-visible');
    savedTimerId = null;
  }, 2000);
}

function populateForm(settings, elements) {
  elements.ttsProvider.value = settings.ttsProvider;
  elements.geminiApiKey.value = settings.geminiApiKey;
  elements.elevenlabsApiKey.value = settings.elevenlabsApiKey;
  elements.defaultVoice.value = settings.defaultVoice;
  elements.showFloatingButton.checked = Boolean(settings.showFloatingButton);

  const radio = elements.form.querySelector(
    `input[name="expressiveness"][value="${settings.expressiveness}"]`
  );
  if (radio) {
    radio.checked = true;
  }

  syncProviderVisibility(elements.ttsProvider, elements.elevenlabsGroup);
}

function readForm(elements) {
  const checkedExpressiveness = elements.form.querySelector(
    'input[name="expressiveness"]:checked'
  );

  return {
    ttsProvider: elements.ttsProvider.value,
    geminiApiKey: elements.geminiApiKey.value.trim(),
    elevenlabsApiKey: elements.elevenlabsApiKey.value.trim(),
    defaultVoice: elements.defaultVoice.value,
    expressiveness: checkedExpressiveness
      ? checkedExpressiveness.value
      : DEFAULT_SETTINGS.expressiveness,
    showFloatingButton: elements.showFloatingButton.checked,
  };
}

document.addEventListener('DOMContentLoaded', () => {
  const elements = {
    form: document.getElementById('settingsForm'),
    ttsProvider: document.getElementById('ttsProvider'),
    geminiApiKey: document.getElementById('geminiApiKey'),
    elevenlabsApiKey: document.getElementById('elevenlabsApiKey'),
    elevenlabsGroup: document.getElementById('elevenlabsGroup'),
    defaultVoice: document.getElementById('defaultVoice'),
    showFloatingButton: document.getElementById('showFloatingButton'),
    saveStatus: document.getElementById('saveStatus'),
  };

  chrome.storage.local.get(DEFAULT_SETTINGS, (stored) => {
    populateForm(stored, elements);
  });

  elements.ttsProvider.addEventListener('change', () => {
    syncProviderVisibility(elements.ttsProvider, elements.elevenlabsGroup);
  });

  document.querySelectorAll('[data-toggle-for]').forEach((button) => {
    button.addEventListener('click', () => toggleKeyVisibility(button));
  });

  elements.form.addEventListener('submit', (event) => {
    event.preventDefault();
    const nextSettings = readForm(elements);
    chrome.storage.local.set(nextSettings, () => {
      if (chrome.runtime.lastError) {
        console.error('[EchoCast] Failed to save settings:', chrome.runtime.lastError);
        return;
      }
      showSavedFeedback(elements.saveStatus);
    });
  });
});
