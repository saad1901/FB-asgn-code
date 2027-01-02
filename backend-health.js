const rawApiUrl = (import.meta.env.VITE_VISION_API_URL || (import.meta.env.DEV ? 'http://localhost:8000/analyze' : '')).trim();
export const apiBaseUrl = rawApiUrl ? rawApiUrl.replace(/\/+$/, '').replace(/\/analyze$/i, '') : '';
export const healthUrl = apiBaseUrl ? `${apiBaseUrl}/health` : '';

const WAKE_TIMEOUT_MS = 15000;
const HEALTHY_POLL_MS = 30000;
const RETRY_BASE_MS = 2500;
const RETRY_MAX_MS = 5000;
const READY_HIDE_MS = 2200;
const INITIAL_BANNER_DELAY_MS = 350;

let pollTimer = null;
let elapsedTimer = null;
let hideTimer = null;
let showDelayTimer = null;
let wakingSince = null;
let retryCount = 0;
let isChecking = false;
let bannerShownForCurrentWake = false;
let currentState = 'idle'; // idle | waking | ready | no-key | missing-url
let bannerEl = null;

function ensureBanner() {
  if (bannerEl) return bannerEl;
  const el = document.createElement('div');
  el.id = 'backendWakeBanner';
  el.className = 'backend-wake-banner';
  el.setAttribute('role', 'status');
  el.setAttribute('aria-live', 'polite');
  el.hidden = true;
  el.innerHTML = `
    <span class="backend-wake-icon" aria-hidden="true">
      <span class="backend-wake-spinner"></span>
    </span>
    <div class="backend-wake-copy">
      <strong class="backend-wake-title">Backend is waking up…</strong>
      <span class="backend-wake-sub">Our server sleeps when idle — warming it up for you right now.</span>
    </div>
    <span class="backend-wake-elapsed" id="backendWakeElapsed" aria-hidden="true"></span>
  `;
  document.body.append(el);
  bannerEl = el;
  return el;
}

function updateBadge(state) {
  const el = document.getElementById('connectionStatus');
  if (!el) return;
  if (state === 'ready') {
    el.className = 'connection';
    el.innerHTML = '<i></i> SYSTEM READY';
  } else if (state === 'no-key') {
    el.className = 'connection checking';
    el.innerHTML = '<i></i> NO API KEY';
  } else if (state === 'waking') {
    el.className = 'connection checking is-waking';
    el.innerHTML = '<i></i> WAKING UP';
  } else {
    el.className = 'connection offline';
    el.innerHTML = '<i></i> API URL MISSING';
  }
}

function startElapsedTicker() {
  if (elapsedTimer) return;
  if (!wakingSince) wakingSince = Date.now();
  const renderElapsed = () => {
    const el = document.getElementById('backendWakeElapsed');
    const sub = bannerEl?.querySelector('.backend-wake-sub');
    if (!wakingSince) return;
    const secs = Math.max(0, Math.floor((Date.now() - wakingSince) / 1000));
    if (el) el.textContent = secs > 0 ? `${secs}s` : '';
    if (sub && currentState === 'waking') {
      if (secs >= 20) {
        sub.textContent = 'Still starting up — thank you for your patience, almost there!';
      } else if (secs >= 8) {
        sub.textContent = 'Cold-starting the FastAPI server — just a few more seconds.';
      } else {
        sub.textContent = 'Our server sleeps when idle — warming it up for you right now.';
      }
    }
  };
  renderElapsed();
  elapsedTimer = setInterval(renderElapsed, 1000);
}

function stopElapsedTicker() {
  if (elapsedTimer) {
    clearInterval(elapsedTimer);
    elapsedTimer = null;
  }
  wakingSince = null;
}

function showBanner(state, title, subtitle) {
  const el = ensureBanner();
  clearTimeout(hideTimer);
  el.classList.remove('is-ready', 'is-warning', 'is-hiding');
  if (state === 'ready') el.classList.add('is-ready');
  if (state === 'no-key') el.classList.add('is-warning');
  const titleEl = el.querySelector('.backend-wake-title');
  const subEl = el.querySelector('.backend-wake-sub');
  const elapsedEl = el.querySelector('.backend-wake-elapsed');
  if (titleEl) titleEl.textContent = title;
  if (subEl) subEl.textContent = subtitle;
  if (elapsedEl && state !== 'waking') elapsedEl.textContent = '';
  el.hidden = false;
  requestAnimationFrame(() => el.classList.add('is-visible'));
}

function scheduleHideBanner(delayMs = READY_HIDE_MS) {
  clearTimeout(hideTimer);
  hideTimer = setTimeout(() => {
    if (!bannerEl) return;
    bannerEl.classList.remove('is-visible');
    bannerEl.classList.add('is-hiding');
    setTimeout(() => {
      if (bannerEl && bannerEl.classList.contains('is-hiding')) {
        bannerEl.hidden = true;
      }
    }, 320);
  }, delayMs);
}

function setBackendState(nextState, data = null, { immediateBanner = false } = {}) {
  currentState = nextState;
  updateBadge(nextState);

  if (nextState === 'waking') {
    if (!wakingSince) wakingSince = Date.now();
    if (immediateBanner || bannerShownForCurrentWake) {
      clearTimeout(showDelayTimer);
      bannerShownForCurrentWake = true;
      startElapsedTicker();
      showBanner(
        'waking',
        'Backend is waking up…',
        'Our server sleeps when idle — warming it up for you right now.'
      );
    } else if (!showDelayTimer) {
      showDelayTimer = setTimeout(() => {
        showDelayTimer = null;
        if (currentState !== 'waking') return;
        bannerShownForCurrentWake = true;
        startElapsedTicker();
        showBanner(
          'waking',
          'Backend is waking up…',
          'Our server sleeps when idle — warming it up for you right now.'
        );
      }, INITIAL_BANNER_DELAY_MS);
    }
  } else if (nextState === 'ready') {
    clearTimeout(showDelayTimer);
    showDelayTimer = null;
    const wasBannerShown = bannerShownForCurrentWake;
    bannerShownForCurrentWake = false;
    stopElapsedTicker();
    if (wasBannerShown) {
      showBanner('ready', 'Backend is awake and ready!', 'All set — you can start monitoring.');
      scheduleHideBanner(READY_HIDE_MS);
    }
  } else if (nextState === 'no-key') {
    clearTimeout(showDelayTimer);
    showDelayTimer = null;
    const wasBannerShown = bannerShownForCurrentWake;
    bannerShownForCurrentWake = false;
    stopElapsedTicker();
    if (wasBannerShown) {
      showBanner('no-key', 'Backend is awake', 'Add a Groq or OpenRouter API key on the server to analyze frames.');
      scheduleHideBanner(4500);
    }
  } else if (nextState === 'missing-url') {
    clearTimeout(showDelayTimer);
    showDelayTimer = null;
    bannerShownForCurrentWake = false;
    stopElapsedTicker();
  }

  window.dispatchEvent(new CustomEvent('sentinel:backend-status', {
    detail: { status: nextState, data },
  }));
}

function scheduleNextCheck(delayMs) {
  clearTimeout(pollTimer);
  pollTimer = setTimeout(pingHealth, delayMs);
}

async function pingHealth() {
  if (isChecking) return;
  if (!healthUrl) {
    setBackendState('missing-url');
    return;
  }

  isChecking = true;
  if (currentState === 'idle') {
    setBackendState('waking');
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), WAKE_TIMEOUT_MS);

  try {
    const response = await fetch(healthUrl, {
      method: 'GET',
      cache: 'no-store',
      signal: controller.signal,
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const data = await response.json();

    // Matches fastapi/main.py GET /health: { ok: true, providers: { groq: bool, openrouter: bool } }
    const providers = data && typeof data.providers === 'object' && data.providers !== null ? data.providers : null;
    if (data?.ok !== true || !providers) {
      throw new Error('Unexpected /health payload');
    }

    retryCount = 0;
    const hasProvider = Boolean(providers.groq || providers.openrouter);
    setBackendState(hasProvider ? 'ready' : 'no-key', data);
    scheduleNextCheck(HEALTHY_POLL_MS);
  } catch {
    retryCount += 1;
    setBackendState('waking', null, { immediateBanner: true });
    const delay = Math.min(RETRY_BASE_MS + (retryCount - 1) * 500, RETRY_MAX_MS);
    scheduleNextCheck(delay);
  } finally {
    clearTimeout(timeout);
    isChecking = false;
  }
}

let initialized = false;

export function startBackendHealthMonitor() {
  if (initialized) return;
  initialized = true;
  pingHealth();
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && !isChecking) {
      pingHealth();
    }
  });
}
