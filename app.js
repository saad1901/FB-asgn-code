const $ = id => document.getElementById(id);
const defaultPrompt = 'Monitor this camera feed for anything relevant to the watch tags and these instructions. Describe what is clearly visible—objects, colors, counts, actions, and any readable text. Log notable events using the available tools. Raise a security alert only when a clear concern or rule in these instructions is visibly satisfied, including the frame time and visual evidence. Do not guess details that are not visible.';
const defaultWatchTags = ['car', 'person'];
const TAG_ALIAS_HINTS = {
  bike: '→ bicycle/motorcycle',
  vehicle: '→ car/truck/bus/bike',
  weapon: '→ knife/scissors/bat',
  bag: '→ backpack/handbag/suitcase',
  package: '→ backpack/handbag/suitcase',
  human: '→ person',
  people: '→ person',
  sedan: '→ car',
  suv: '→ car',
  van: '→ car/truck',
};

const COLOR_MAP = {
  black: '#1f2937',
  white: '#f8fafc',
  silver: '#cbd5e1',
  gray: '#94a3b8',
  grey: '#94a3b8',
  red: '#dc2626',
  blue: '#2563eb',
  green: '#16a34a',
  yellow: '#eab308',
  orange: '#ea580c',
  brown: '#78350f',
};

function readWatchTags() {
  try {
    const raw = localStorage.getItem('sentinel-watch-tags');
    if (raw === null) return [...defaultWatchTags];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.map(t => String(t).trim().toLowerCase()).filter(Boolean) : [...defaultWatchTags];
  } catch {
    return [...defaultWatchTags];
  }
}

function saveWatchTags(tags) {
  const unique = [...new Set(tags.map(t => String(t).trim().toLowerCase().replace(/\s+/g, ' ')).filter(Boolean))].slice(0, 30);
  try { localStorage.setItem('sentinel-watch-tags', JSON.stringify(unique)); } catch {}
  const activeFile = window.__sentinelActiveVideoFile || null;
  if (activeFile) {
    try {
      const all = JSON.parse(localStorage.getItem('sentinel-video-tags') || '{}');
      const map = all && typeof all === 'object' && !Array.isArray(all) ? all : {};
      map[activeFile] = unique;
      localStorage.setItem('sentinel-video-tags', JSON.stringify(map));
    } catch {}
  }
  if (promptsUrl) {
    const payload = activeFile
      ? { filename: activeFile, tags: unique }
      : { default_tags: unique };
    fetch(promptsUrl, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }).catch(() => {});
  }
  window.dispatchEvent(new Event('sentinel:prompts-synced'));
  return unique;
}

const prompt = $('operatorPrompt');
if (prompt) {
  let savedPrompt = '';
  try { savedPrompt = localStorage.getItem('sentinel-operator-prompt') || ''; } catch {}
  if (!savedPrompt.trim()) {
    savedPrompt = defaultPrompt;
    try { localStorage.setItem('sentinel-operator-prompt', savedPrompt); } catch {}
  }
  prompt.value = savedPrompt;

  // Ensure default watch tags exist on first visit
  try {
    if (localStorage.getItem('sentinel-watch-tags') === null) {
      localStorage.setItem('sentinel-watch-tags', JSON.stringify(defaultWatchTags));
    }
  } catch {}

  const markSaved = isSaved => {
    const badge = $('promptSaved');
    if (!badge) return;
    badge.textContent = isSaved ? 'SAVED' : 'UNSAVED';
    badge.classList.toggle('unsaved', !isSaved);
  };

  $('savePrompt')?.addEventListener('click', async () => {
    const next = prompt.value.trim() || defaultPrompt;
    const activeFile = window.__sentinelActiveVideoFile || null;
    try { localStorage.setItem('sentinel-operator-prompt', next); } catch {}
    if (activeFile) {
      try {
        const all = JSON.parse(localStorage.getItem('sentinel-video-prompts') || '{}');
        const map = all && typeof all === 'object' && !Array.isArray(all) ? all : {};
        map[activeFile] = next;
        localStorage.setItem('sentinel-video-prompts', JSON.stringify(map));
      } catch {}
    }
    prompt.value = next;
    if ($('watchTagInput')?.value.trim()) {
      addTagsFromText($('watchTagInput').value);
      $('watchTagInput').value = '';
    }
    if (promptsUrl) {
      try {
        const currentTags = readWatchTags();
        const payload = activeFile
          ? { filename: activeFile, prompt: next, tags: currentTags }
          : { default_prompt: next, default_tags: currentTags };
        await fetch(promptsUrl, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        });
      } catch {}
    }
    window.dispatchEvent(new Event('sentinel:prompts-synced'));
    markSaved(true);
  });
  prompt.oninput = () => markSaved(false);
}

const safe = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function renderWatchTags() {
  const list = $('watchTagList');
  if (!list) return;
  const tags = readWatchTags();
  list.innerHTML = tags.map(tag => {
    const hint = TAG_ALIAS_HINTS[tag] || '';
    return `<span class="tag-chip${hint ? ' is-alias' : ''}" title="${safe(hint ? `Matches YOLO ${hint}` : `Matches YOLO class: ${tag}`)}">${safe(tag)}${hint ? ` <small>${safe(hint)}</small>` : ''}<button type="button" data-remove-tag="${safe(tag)}" aria-label="Remove ${safe(tag)} tag">×</button></span>`;
  }).join('');
  document.querySelectorAll('#tagSuggestions [data-tag]').forEach(btn => {
    btn.classList.toggle('selected', tags.includes(btn.dataset.tag));
  });
}

function addTagsFromText(text) {
  const additions = String(text || '')
    .split(',')
    .map(t => t.trim().toLowerCase().replace(/\s+/g, ' '))
    .filter(Boolean);
  if (!additions.length) return;
  saveWatchTags([...readWatchTags(), ...additions]);
  renderWatchTags();
}

$('watchTagList')?.addEventListener('click', event => {
  const btn = event.target.closest('[data-remove-tag]');
  if (!btn) return;
  const target = btn.dataset.removeTag;
  saveWatchTags(readWatchTags().filter(t => t !== target));
  renderWatchTags();
});

$('addWatchTag')?.addEventListener('click', () => {
  const input = $('watchTagInput');
  if (!input) return;
  addTagsFromText(input.value);
  input.value = '';
  input.focus();
});

$('watchTagInput')?.addEventListener('keydown', event => {
  if (event.key === 'Enter' || event.key === ',') {
    event.preventDefault();
    addTagsFromText(event.target.value);
    event.target.value = '';
  } else if (event.key === 'Backspace' && !event.target.value) {
    const tags = readWatchTags();
    if (tags.length) {
      tags.pop();
      saveWatchTags(tags);
      renderWatchTags();
    }
  }
});

$('tagSuggestions')?.addEventListener('click', event => {
  const btn = event.target.closest('[data-tag]');
  if (!btn) return;
  const tag = btn.dataset.tag;
  const tags = readWatchTags();
  if (tags.includes(tag)) saveWatchTags(tags.filter(t => t !== tag));
  else saveWatchTags([...tags, tag]);
  renderWatchTags();
});

renderWatchTags();
window.addEventListener('sentinel:tags-updated', renderWatchTags);

function swatchFor(color) {
  const key = String(color || '').trim().toLowerCase();
  const hex = Object.entries(COLOR_MAP).find(([name]) => key.includes(name))?.[1];
  return hex ? `<span class="color-swatch" style="background:${hex}"></span>` : '';
}

function readFrames() {
  try {
    const parsed = JSON.parse(localStorage.getItem('sentinel-frame-index') || '[]');
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

const rawApiUrl = (import.meta.env.VITE_VISION_API_URL || (import.meta.env.DEV ? 'http://localhost:8000/analyze' : '')).trim();
const apiBaseUrl = rawApiUrl ? rawApiUrl.replace(/\/+$/, '').replace(/\/analyze$/i, '') : '';
const healthUrl = apiBaseUrl ? `${apiBaseUrl}/health` : '';
const summarizeUrl = apiBaseUrl ? `${apiBaseUrl}/summarize` : '';
const promptsUrl = apiBaseUrl ? `${apiBaseUrl}/prompts` : '';

let activeLogFilter = 'all';
let aiSummaryState = null;

function readLogs() {
  try {
    const parsed = JSON.parse(localStorage.getItem('sentinel-activity-logs') || '[]');
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function buildAutoFootageSummary(frames, logs) {
  if (!frames.length && !logs.length) {
    return {
      text: 'Start surveillance to build a live summary of everything seen across the footage.',
      meta: 'Auto-updates from recorded logs · click "Summarize footage" for an AI overview',
    };
  }
  const classCounts = new Map();
  const trackSet = new Set();
  for (const frame of frames) {
    for (const obj of (Array.isArray(frame.objects) ? frame.objects : [])) {
      if (!obj || typeof obj !== 'object') continue;
      const label = String(obj.label || '').trim().toLowerCase();
      if (!label) continue;
      const trackKey = obj.track_id != null ? `${frame.sessionId || 's'}:${obj.track_id}:${label}` : null;
      if (trackKey) {
        if (!trackSet.has(trackKey)) {
          trackSet.add(trackKey);
          classCounts.set(label, (classCounts.get(label) || 0) + 1);
        }
      } else {
        classCounts.set(label, (classCounts.get(label) || 0) + (Number(obj.count) || 1));
      }
    }
  }
  const topObjects = [...classCounts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5)
    .map(([label, count]) => `${count} ${label}${count === 1 ? '' : 's'}`);
  const alertCount = logs.filter(l => l && l.type === 'alert').length;
  const vlmObs = logs.filter(l => l && l.type === 'observation').length;
  const parts = [];
  if (topObjects.length) parts.push(`Observed ${topObjects.join(', ')} across ${frames.length} analyzed frame${frames.length === 1 ? '' : 's'}`);
  else parts.push(`Analyzed ${frames.length} frame${frames.length === 1 ? '' : 's'} with no tracked objects yet`);
  if (vlmObs) parts.push(`${vlmObs} vision-model review${vlmObs === 1 ? '' : 's'}`);
  if (alertCount) parts.push(`${alertCount} alert${alertCount === 1 ? '' : 's'} raised`);
  const text = `${parts.join(' · ')}.`;
  return {
    text,
    meta: `Live roll-up from ${logs.length} stored log${logs.length === 1 ? '' : 's'} · click "Summarize footage" for an AI overview`,
  };
}

function renderFootageLogsAndSummary(frames) {
  const logs = readLogs();
  const trackKeys = new Set();
  for (const frame of frames) {
    for (const obj of (Array.isArray(frame.objects) ? frame.objects : [])) {
      if (obj && obj.track_id != null) trackKeys.add(`${frame.sessionId || 's'}:${obj.track_id}:${obj.label || ''}`);
    }
  }
  const alertLogsCount = logs.filter(l => l && l.type === 'alert').length;
  if ($('footageFrames')) $('footageFrames').textContent = frames.length;
  if ($('footageTracks')) $('footageTracks').textContent = trackKeys.size;
  if ($('footageLogCount')) $('footageLogCount').textContent = logs.length;
  if ($('footageAlerts')) $('footageAlerts').textContent = alertLogsCount;

  const summaryBtn = $('generateFootageSummary');
  if (summaryBtn && !summaryBtn.dataset.loading) summaryBtn.disabled = logs.length === 0;

  const hasLogs = logs.length > 0;
  if ($('exportLogsJson')) $('exportLogsJson').disabled = !hasLogs;
  if ($('exportLogsCsv')) $('exportLogsCsv').disabled = !hasLogs;
  if ($('clearLogs')) $('clearLogs').disabled = !hasLogs;

  const auto = buildAutoFootageSummary(frames, logs);
  if (aiSummaryState && hasLogs) {
    $('footageSummaryText').textContent = aiSummaryState.summary;
    const bullets = [];
    for (const h of aiSummaryState.highlights || []) bullets.push(`<span class="highlight-pill">${safe(h)}</span>`);
    for (const r of aiSummaryState.recommendations || []) bullets.push(`<span class="highlight-pill is-rec">Next: ${safe(r)}</span>`);
    if ($('footageHighlights')) $('footageHighlights').innerHTML = bullets.join('');
    if ($('footageSummaryMeta')) $('footageSummaryMeta').textContent = `AI summary (${aiSummaryState.provider || 'llm'}) · generated from ${aiSummaryState.log_count} stored log${aiSummaryState.log_count === 1 ? '' : 's'} at ${aiSummaryState.at}`;
  } else {
    if ($('footageSummaryText')) $('footageSummaryText').textContent = auto.text;
    if ($('footageHighlights')) $('footageHighlights').innerHTML = '';
    if ($('footageSummaryMeta')) $('footageSummaryMeta').textContent = auto.meta;
  }

  const listEl = $('activityLogList');
  if (!listEl) return;
  const filtered = activeLogFilter === 'all' ? logs : logs.filter(l => l && l.type === activeLogFilter);
  if (!filtered.length) {
    listEl.innerHTML = `<div class="quiet">${logs.length ? 'No logs match this filter.' : 'No footage logs recorded yet.'}</div>`;
    return;
  }
  const typeLabel = {
    alert: 'ALERT',
    vehicle: 'VEHICLE',
    observation: 'VLM',
    event: 'EVENT',
  };
  listEl.innerHTML = filtered.slice(0, 120).map(entry => {
    const t = String(entry.type || 'event').toLowerCase();
    const sev = t === 'alert' && ['low', 'medium', 'high'].includes(String(entry.severity || '').toLowerCase()) ? String(entry.severity).toLowerCase() : '';
    const sevHtml = sev ? `<span class="severity-pill severity-${sev}">${sev}</span>` : '';
    return `<div class="log-entry log-${safe(t)}">
      <div class="log-entry-head">
        <span class="log-type-badge log-badge-${safe(t)}">${safe(typeLabel[t] || t.toUpperCase())}${sevHtml}</span>
        <span class="log-entry-time">${safe(entry.time || '')} · ${safe(entry.videoTime ?? 0)}s</span>
      </div>
      <div class="log-entry-msg">${safe(entry.message || '')}</div>
    </div>`;
  }).join('');
}

function downloadFile(filename, content, mimeType) {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

$('logFilters')?.addEventListener('click', event => {
  const btn = event.target.closest('[data-log-filter]');
  if (!btn) return;
  activeLogFilter = btn.dataset.logFilter || 'all';
  document.querySelectorAll('#logFilters .log-filter').forEach(el => {
    el.classList.toggle('active', el === btn);
  });
  renderFootageLogsAndSummary(readFrames());
});

$('exportLogsJson')?.addEventListener('click', () => {
  const logs = readLogs();
  if (!logs.length) return;
  downloadFile(`sentinel-footage-logs-${Date.now()}.json`, JSON.stringify(logs, null, 2), 'application/json');
});

$('exportLogsCsv')?.addEventListener('click', () => {
  const logs = readLogs();
  if (!logs.length) return;
  const esc = v => `"${String(v ?? '').replaceAll('"', '""')}"`;
  const rows = [
    ['time', 'video_time_s', 'source', 'type', 'severity', 'message'].join(','),
    ...logs.map(l => [l.time, l.videoTime, l.source, l.type, l.severity || '', l.message].map(esc).join(',')),
  ];
  downloadFile(`sentinel-footage-logs-${Date.now()}.csv`, rows.join('\n'), 'text/csv;charset=utf-8');
});

$('clearLogs')?.addEventListener('click', () => {
  try { localStorage.removeItem('sentinel-activity-logs'); } catch {}
  aiSummaryState = null;
  renderFootageLogsAndSummary(readFrames());
});

$('generateFootageSummary')?.addEventListener('click', async () => {
  const logs = readLogs();
  const btn = $('generateFootageSummary');
  if (!logs.length || !summarizeUrl || !btn) return;
  btn.dataset.loading = '1';
  btn.disabled = true;
  const originalLabel = btn.textContent;
  btn.textContent = 'Summarizing…';
  try {
    const response = await fetch(summarizeUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        source: $('videoTitle')?.textContent?.trim() || 'Camera feed',
        prompt: $('operatorPrompt')?.value?.trim() || '',
        logs: logs.slice(0, 150),
      }),
    });
    const data = await response.json();
    if (!response.ok) throw Error(data.detail || `Summary API returned ${response.status}`);
    aiSummaryState = { ...data, at: new Date().toLocaleTimeString() };
    renderFootageLogsAndSummary(readFrames());
  } catch (error) {
    if ($('footageSummaryMeta')) $('footageSummaryMeta').textContent = `Could not generate AI summary: ${error.message}`;
  } finally {
    delete btn.dataset.loading;
    btn.textContent = originalLabel;
    btn.disabled = readLogs().length === 0;
  }
});

async function checkBackend() {
  const el = $('connectionStatus');
  if (!el) return;
  if (!healthUrl) {
    el.className = 'connection offline';
    el.innerHTML = '<i></i> API URL MISSING';
    return;
  }
  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 4000);
    const response = await fetch(healthUrl, { signal: controller.signal });
    clearTimeout(timeout);
    if (!response.ok) throw Error(`HTTP ${response.status}`);
    const data = await response.json();
    const hasProvider = Boolean(data?.providers?.groq || data?.providers?.openrouter);
    if (data?.ok && hasProvider) {
      el.className = 'connection';
      el.innerHTML = '<i></i> SYSTEM READY';
    } else if (data?.ok) {
      el.className = 'connection checking';
      el.innerHTML = '<i></i> NO API KEY';
    } else {
      throw Error('Unhealthy response');
    }
  } catch {
    el.className = 'connection offline';
    el.innerHTML = '<i></i> BACKEND OFFLINE';
  }
}

function refresh() {
  const frames = readFrames();
  if ($('clock')) {
    $('clock').textContent = new Date().toLocaleString(undefined, { weekday: 'short', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  }
  if ($('navFrameCount')) $('navFrameCount').textContent = frames.length;
  if ($('indexedCountLabel')) $('indexedCountLabel').textContent = `${frames.length} frame${frames.length === 1 ? '' : 's'} captured`;

  const latest = frames[0];
  if (latest) {
    $('latestSummary').textContent = latest.summary || 'Frame analyzed.';
    $('latestMeta').textContent = `Frame ${latest.number ?? '—'} · ${latest.time || ''} · video ${latest.videoTime ?? 0}s`;
    const objects = Array.isArray(latest.objects)
      ? latest.objects.filter(o => o && typeof o === 'object').map(o => ({ label: o.label, color: o.color, plate: o.plate, count: o.count }))
      : [];
    const logged = (Array.isArray(latest.toolActions) ? latest.toolActions : []).filter(a => a && a.name === 'log_vehicle_entry');
    const seenKeys = new Set(objects.filter(o => o.color || o.plate).map(o => `${String(o.color || '').toLowerCase()}|${String(o.label || '').toLowerCase()}|${String(o.plate || '').toLowerCase()}`));
    for (const a of logged) {
      const key = `${String(a.vehicle_color || '').toLowerCase()}|${String(a.vehicle_type || '').toLowerCase()}|${String(a.plate_number || '').toLowerCase()}`;
      if (!seenKeys.has(key)) {
        seenKeys.add(key);
        objects.push({ label: a.vehicle_type || 'vehicle', color: a.vehicle_color, plate: a.plate_number, count: 1 });
      }
    }
    $('latestObjects').innerHTML = objects.length
      ? objects.map(o => `<span class="object-chip">${swatchFor(o.color)}${safe(o.count || 1)} × ${safe([o.color, o.label].filter(Boolean).join(' '))}${o.plate ? ` · ${safe(o.plate)}` : ''}</span>`).join('')
      : '<span class="quiet">No objects returned</span>';
  } else {
    $('latestSummary').textContent = 'Start surveillance to see frame summaries here.';
    $('latestMeta').textContent = 'No frames analyzed yet';
    $('latestObjects').innerHTML = '<span class="quiet">Waiting for detections</span>';
  }

  const alerts = frames.flatMap((f, frameIndex) =>
    (Array.isArray(f.toolActions) ? f.toolActions : [])
      .map((a, actionIndex) => ({ f, a, frameIndex, actionIndex }))
      .filter(({ a }) => a && a.name === 'raise_security_alert')
  );
  const alertBadge = $('alertCount');
  if (alertBadge) {
    alertBadge.textContent = alerts.length;
    alertBadge.classList.toggle('has-alerts', alerts.length > 0);
  }
  const clearAllBtn = $('clearAllAlerts');
  if (clearAllBtn) clearAllBtn.disabled = alerts.length === 0;
  $('alertList').innerHTML = alerts.slice(0, 5).map(({ f, a, frameIndex, actionIndex }) => {
    const sev = ['low', 'medium', 'high'].includes(String(a.severity || '').toLowerCase()) ? String(a.severity).toLowerCase() : '';
    const sevHtml = sev ? `<span class="severity-pill severity-${sev}">${sev}</span>` : '';
    const evidenceHtml = a.evidence ? `<span class="alert-evidence">Evidence: ${safe(a.evidence)}</span>` : '';
    return `<div class="alert-row"><strong>Security alert · ${safe(f.time)}${sevHtml}</strong>${safe(a.message || 'Alert raised by monitoring prompt.')}${evidenceHtml}<button type="button" class="alert-dismiss" data-frame-index="${frameIndex}" data-action-index="${actionIndex}" aria-label="Dismiss alert" title="Dismiss alert">×</button></div>`;
  }).join('') || '<div class="quiet">No alerts raised.</div>';
  renderFootageLogsAndSummary(frames);
}

function saveFrames(frames) {
  try { localStorage.setItem('sentinel-frame-index', JSON.stringify(frames)); } catch {}
  window.dispatchEvent(new Event('sentinel:frames-updated'));
}

$('clearAllAlerts')?.addEventListener('click', () => {
  const frames = readFrames();
  let changed = false;
  for (const frame of frames) {
    if (!Array.isArray(frame.toolActions)) continue;
    const filtered = frame.toolActions.filter(a => !(a && a.name === 'raise_security_alert'));
    if (filtered.length !== frame.toolActions.length) {
      frame.toolActions = filtered;
      changed = true;
    }
  }
  if (changed) saveFrames(frames);
});

$('alertList')?.addEventListener('click', event => {
  const btn = event.target.closest('.alert-dismiss');
  if (!btn) return;
  const frameIndex = Number(btn.dataset.frameIndex);
  const actionIndex = Number(btn.dataset.actionIndex);
  if (!Number.isInteger(frameIndex) || !Number.isInteger(actionIndex)) return;
  const frames = readFrames();
  const frame = frames[frameIndex];
  if (!frame || !Array.isArray(frame.toolActions) || !frame.toolActions[actionIndex]) return;
  frame.toolActions.splice(actionIndex, 1);
  saveFrames(frames);
});

document.querySelectorAll('[data-intel-tab]').forEach(btn => {
  btn.addEventListener('click', () => {
    const target = btn.dataset.intelTab;
    document.querySelectorAll('[data-intel-tab]').forEach(t => {
      const active = t === btn;
      t.classList.toggle('active', active);
      t.setAttribute('aria-selected', String(active));
    });
    document.querySelectorAll('[data-intel-panel]').forEach(panel => {
      panel.classList.toggle('active', panel.dataset.intelPanel === target);
    });
  });
});

window.addEventListener('storage', e => {
  if (e.key === 'sentinel-frame-index' || e.key === 'sentinel-activity-logs') refresh();
});
window.addEventListener('sentinel:frames-updated', refresh);
window.addEventListener('sentinel:logs-updated', refresh);
setInterval(refresh, 1500);
setInterval(checkBackend, 30000);
refresh();
checkBackend();
