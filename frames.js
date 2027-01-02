import { startBackendHealthMonitor } from './backend-health.js';

const $ = id => document.getElementById(id);
const escapeHTML = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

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

function swatchFor(color) {
  const key = String(color || '').trim().toLowerCase();
  const hex = Object.entries(COLOR_MAP).find(([name]) => key.includes(name))?.[1];
  return hex ? `<span class="color-swatch" style="background:${hex}"></span>` : '';
}

function safeImageSrc(src) {
  const value = String(src || '');
  return value.startsWith('data:image/') ? value : '';
}

function records() {
  try {
    const parsed = JSON.parse(localStorage.getItem('sentinel-frame-index') || '[]');
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

let currentRows = [];

function openLightbox(index) {
  const frame = currentRows[index];
  if (!frame) return;
  const imgSrc = safeImageSrc(frame.thumbnail);
  if (!imgSrc) return;
  $('lightboxTitle').textContent = `FRAME ${String(frame.number || 0).padStart(3, '0')}`;
  $('lightboxImg').src = imgSrc;
  $('lightboxCaption').innerHTML = `${escapeHTML(frame.summary || 'Frame captured.')}<small>${escapeHTML(frame.time || '')} · video ${escapeHTML(frame.videoTime ?? 0)}s</small>`;
  $('lightbox').classList.add('open');
}

function closeLightbox() {
  $('lightbox')?.classList.remove('open');
}

function render() {
  const q = ($('frameSearch')?.value || '').trim().toLowerCase();
  const filter = ($('objectFilter')?.value || '').toLowerCase();
  const all = records();

  const totalAlerts = all.reduce((sum, f) => sum + (Array.isArray(f.toolActions) ? f.toolActions.filter(a => a && a.name === 'raise_security_alert').length : 0), 0);
  const totalEvents = all.reduce((sum, f) => sum + (Array.isArray(f.events) ? f.events.length : 0), 0);
  if ($('statFrames')) $('statFrames').textContent = all.length;
  if ($('statAlerts')) $('statAlerts').textContent = totalAlerts;
  if ($('statEvents')) $('statEvents').textContent = totalEvents;
  if ($('clearHistory')) $('clearHistory').disabled = all.length === 0;

  currentRows = all.filter(f => {
    const objects = Array.isArray(f.objects) ? f.objects.filter(o => o && typeof o === 'object') : [];
    const actions = Array.isArray(f.toolActions) ? f.toolActions.filter(a => a && typeof a === 'object') : [];
    const matchedTags = Array.isArray(f.matchedTags) ? f.matchedTags : [];
    const text = [
      f.summary,
      f.time,
      matchedTags.join(' '),
      objects.map(o => `${o.label || ''} ${o.color || ''} ${o.plate || ''} ${o.track_id ?? ''}`).join(' '),
      actions.map(a => `${a.vehicle_type || ''} ${a.vehicle_color || ''} ${a.plate_number || ''} ${a.message || ''} ${a.details || ''} ${a.evidence || ''} ${a.severity || ''}`).join(' '),
    ].join(' ').toLowerCase();
    const matchesFilter = !filter
      || objects.some(o => String(o.label || '').toLowerCase().includes(filter))
      || actions.some(a => String(a.vehicle_type || '').toLowerCase().includes(filter));
    return (!q || text.includes(q)) && matchesFilter;
  });

  $('resultCount').textContent = `${currentRows.length} frame${currentRows.length === 1 ? '' : 's'}`;
  $('frameResults').innerHTML = currentRows.length ? currentRows.map((f, idx) => {
    const objects = Array.isArray(f.objects) ? f.objects.filter(o => o && typeof o === 'object') : [];
    const events = Array.isArray(f.events) ? f.events.filter(e => e && typeof e === 'object') : [];
    const actions = Array.isArray(f.toolActions) ? f.toolActions.filter(a => a && typeof a === 'object') : [];
    const hasAlert = actions.some(a => a.name === 'raise_security_alert');
    const imgSrc = safeImageSrc(f.thumbnail);
    const frameLabel = `FRAME ${String(f.number || 0).padStart(3, '0')}`;

    const media = imgSrc
      ? `<button type="button" class="thumb-wrap" data-preview-index="${idx}" aria-label="Enlarge ${frameLabel}">
          <img src="${imgSrc}" alt="${escapeHTML(frameLabel)} — ${escapeHTML(f.summary || 'Captured frame')}" loading="lazy">
          <span class="thumb-badge-tl">${frameLabel}</span>
          ${hasAlert ? '<span class="thumb-badge-tr">ALERT</span>' : ''}
          <span class="thumb-badge-br">${escapeHTML(f.videoTime ?? 0)}s</span>
        </button>`
      : `<div class="thumb-wrap thumb-placeholder">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <rect x="3" y="5" width="18" height="14" rx="2"></rect>
            <circle cx="8.5" cy="10" r="1.5"></circle>
            <path d="M21 15l-5-5L5 19"></path>
          </svg>
          <span>NO PREVIEW</span>
          <span class="thumb-badge-tl">${frameLabel}</span>
          ${hasAlert ? '<span class="thumb-badge-tr">ALERT</span>' : ''}
          <span class="thumb-badge-br">${escapeHTML(f.videoTime ?? 0)}s</span>
        </div>`;

    return `<article class="history-card${hasAlert ? ' has-alert' : ''}">
      ${media}
      <div class="history-body">
        <div class="history-meta">
          <b>${frameLabel}</b>
          <span>${escapeHTML(f.time || '')} · video ${escapeHTML(f.videoTime ?? 0)}s</span>
        </div>
        <h2>${escapeHTML(f.summary || 'Frame analyzed.')}</h2>
        ${(Array.isArray(f.matchedTags) && f.matchedTags.length) || f.visionStatus === 'skipped' ? `<div class="tag-meta-row">
          ${Array.isArray(f.matchedTags) && f.matchedTags.length ? `<span class="tag-match-badge">MATCHED TAGS: ${escapeHTML(f.matchedTags.join(', '))}</span>` : ''}
          ${f.visionStatus === 'skipped' ? '<span class="tag-skip-badge">SKIPPED VLM · no tag match</span>' : ''}
        </div>` : ''}
        <div class="history-objects">
          ${objects.map(o => `<span class="object-pill">${swatchFor(o.color)}${escapeHTML(o.count || 1)} × ${escapeHTML([o.color, o.label].filter(Boolean).join(' '))}${o.track_id != null ? ` · ID ${escapeHTML(o.track_id)}` : ''}${o.duration_seconds != null ? ` · ${escapeHTML(o.duration_seconds)}s` : ''}${Number.isFinite(o.confidence) ? ` · ${Math.round(o.confidence * 100)}%` : ''}${o.plate ? ` · plate ${escapeHTML(o.plate)}` : ''}</span>`).join('') || '<span class="quiet">No objects identified</span>'}
        </div>
        ${(events.length || actions.length) ? `<div class="tool-events">
          ${events.map(e => `<div class="tool-event"><b>${escapeHTML(String(e.event_type || 'event').replaceAll('_', ' ').toUpperCase())}</b>Track ${escapeHTML(e.track_id ?? '—')} · ${escapeHTML(e.duration_seconds ?? 0)}s duration</div>`).join('')}
          ${actions.map(a => {
            const sev = a.name === 'raise_security_alert' && ['low', 'medium', 'high'].includes(String(a.severity || '').toLowerCase()) ? String(a.severity).toLowerCase() : '';
            const sevHtml = sev ? `<span class="severity-pill severity-${sev}">${sev}</span>` : '';
            const evidenceHtml = a.evidence ? `<span class="alert-evidence">Evidence: ${escapeHTML(a.evidence)}</span>` : '';
            return `<div class="tool-event ${a.name === 'raise_security_alert' ? 'tool-alert' : ''}"><b>${a.name === 'raise_security_alert' ? 'ALERT RAISED' : a.name === 'log_vehicle_entry' ? 'VEHICLE LOGGED' : 'EVENT LOGGED'}${sevHtml}</b>${escapeHTML(a.message || a.details || [a.vehicle_color, a.plate_number].filter(Boolean).join(' · ') || 'Security event')}${evidenceHtml}</div>`;
          }).join('')}
        </div>` : ''}
      </div>
    </article>`;
  }).join('') : '<div class="history-empty">No matching frames found. Start surveillance on the monitor page to capture frame images.</div>';
}

$('frameResults')?.addEventListener('click', event => {
  const trigger = event.target.closest('[data-preview-index]');
  if (trigger) openLightbox(Number(trigger.dataset.previewIndex));
});

$('lightboxClose')?.addEventListener('click', closeLightbox);
$('lightbox')?.addEventListener('click', event => {
  if (event.target === $('lightbox')) closeLightbox();
});
window.addEventListener('keydown', event => {
  if (event.key === 'Escape') closeLightbox();
});

$('clearHistory')?.addEventListener('click', () => {
  if (!records().length) return;
  try { localStorage.removeItem('sentinel-frame-index'); } catch {}
  render();
});

$('frameSearch').oninput = render;
$('objectFilter').onchange = render;
window.addEventListener('storage', e => { if (e.key === 'sentinel-frame-index') render(); });
render();
startBackendHealthMonitor();
