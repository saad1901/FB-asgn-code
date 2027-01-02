const video = document.querySelector('#player');
const $ = id => document.getElementById(id);
const createSessionId = () => globalThis.crypto?.randomUUID?.() || `session-${Date.now()}-${Math.random().toString(36).slice(2)}`;
let objectUrl = null, timer = null, busy = false, frameNo = 0, sessionId = createSessionId();
let investigationQueue = [], investigating = false, lastInvestigationAt = 0;

$('startInline')?.addEventListener('click', start);

function deriveApiUrls(url) {
  const cleaned = String(url || '').trim().replace(/\/+$/, '');
  if (!cleaned) return { analyze: '', detect: '', prompts: '' };
  const base = cleaned.replace(/\/analyze$/i, '');
  return { analyze: `${base}/analyze`, detect: `${base}/detect`, prompts: `${base}/prompts` };
}

const { analyze: analyzeUrl, detect: detectUrl, prompts: promptsUrl } = deriveApiUrls(
  import.meta.env.VITE_VISION_API_URL || (import.meta.env.DEV ? 'http://localhost:8000/analyze' : '')
);

if ($('interval') && !$('interval').options.length) {
  $('interval').innerHTML = '<option value="2" selected>Every 2 seconds</option><option value="4">Every 4 seconds</option><option value="8">Every 8 seconds</option>';
}

$('interval')?.addEventListener('change', () => {
  if (timer) {
    clearInterval(timer);
    timer = setInterval(inspectFrame, Number($('interval').value) * 1000);
    $('analysisStatus').textContent = `Interval updated · sending frames every ${$('interval').value}s.`;
  }
});

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

function readHistory() {
  try {
    const parsed = JSON.parse(localStorage.getItem('sentinel-frame-index') || '[]');
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function appendLogs(entries) {
  if (!entries.length) return;
  let existing = [];
  try {
    const parsed = JSON.parse(localStorage.getItem('sentinel-activity-logs') || '[]');
    existing = Array.isArray(parsed) ? parsed : [];
  } catch {
    existing = [];
  }
  const combined = [...entries, ...existing].slice(0, 1000);
  try {
    localStorage.setItem('sentinel-activity-logs', JSON.stringify(combined));
  } catch {
    try { localStorage.setItem('sentinel-activity-logs', JSON.stringify(combined.slice(0, 400))); } catch {}
  }
  window.dispatchEvent(new Event('sentinel:logs-updated'));
}

function saveHistory(history) {
  let trimmed = history.slice(0, 500);
  const tryWrite = list => {
    localStorage.setItem('sentinel-frame-index', JSON.stringify(list));
  };
  try {
    tryWrite(trimmed);
  } catch {
    // Drop thumbnails from oldest records first so frame metadata/alerts remain intact
    const compact = trimmed.map(item => ({ ...item }));
    for (let i = compact.length - 1; i >= 0; i--) {
      if (!compact[i].thumbnail) continue;
      delete compact[i].thumbnail;
      if (i % 10 === 0 || i === 0) {
        try {
          tryWrite(compact);
          window.dispatchEvent(new Event('sentinel:frames-updated'));
          return;
        } catch {}
      }
    }
    try {
      tryWrite(compact.slice(0, 200));
    } catch (error) {
      if ($('analysisStatus')) $('analysisStatus').textContent = `Could not save frame history: ${error.message}`;
    }
  }
  window.dispatchEvent(new Event('sentinel:frames-updated'));
}

function createThumbnail(sourceCanvas, detections) {
  try {
    const maxW = 360;
    const scale = Math.min(maxW / sourceCanvas.width, 1);
    const thumb = document.createElement('canvas');
    thumb.width = Math.max(1, Math.round(sourceCanvas.width * scale));
    thumb.height = Math.max(1, Math.round(sourceCanvas.height * scale));
    const ctx = thumb.getContext('2d');
    if (!ctx) return '';
    ctx.drawImage(sourceCanvas, 0, 0, thumb.width, thumb.height);
    if (Array.isArray(detections) && detections.length) {
      const sx = thumb.width / sourceCanvas.width;
      const sy = thumb.height / sourceCanvas.height;
      ctx.lineWidth = 1.75;
      ctx.font = '600 10px system-ui, -apple-system, sans-serif';
      for (const det of detections) {
        if (!det || !Array.isArray(det.box) || det.box.length !== 4) continue;
        const [x1, y1, x2, y2] = det.box;
        const bx = x1 * sx, by = y1 * sy;
        const bw = Math.max(1, (x2 - x1) * sx);
        const bh = Math.max(1, (y2 - y1) * sy);
        const isPerson = String(det.label || '').toLowerCase() === 'person';
        const color = isPerson ? '#f59e0b' : '#10b981';
        ctx.strokeStyle = color;
        ctx.strokeRect(bx, by, bw, bh);
        const tag = `${det.label || 'object'}${det.track_id != null ? ` #${det.track_id}` : ''}`;
        const tw = ctx.measureText(tag).width + 8;
        const ty = by > 16 ? by - 15 : by + 1;
        ctx.fillStyle = color;
        ctx.fillRect(bx, ty, tw, 14);
        ctx.fillStyle = '#082018';
        ctx.fillText(tag, bx + 4, ty + 10.5);
      }
    }
    return thumb.toDataURL('image/jpeg', 0.58);
  } catch {
    return '';
  }
}

function getOperatorPrompt() {
  const activeFile = window.__sentinelActiveVideoFile;
  if (activeFile) {
    const videoPrompt = (readVideoPrompts()[activeFile] || '').trim();
    if (videoPrompt) return videoPrompt;
  }
  const inputVal = ($('operatorPrompt')?.value || '').trim();
  if (inputVal) return inputVal;
  try {
    const saved = localStorage.getItem('sentinel-operator-prompt');
    if (saved && saved.trim()) return saved.trim();
  } catch {}
  return '';
}

function getWatchTags() {
  const activeFile = window.__sentinelActiveVideoFile;
  if (activeFile) {
    const allTags = readVideoTags();
    if (Array.isArray(allTags[activeFile])) {
      return allTags[activeFile].map(t => String(t).trim().toLowerCase()).filter(Boolean);
    }
  }
  try {
    const raw = localStorage.getItem('sentinel-watch-tags');
    if (raw === null) return ['car', 'person'];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.map(t => String(t).trim().toLowerCase()).filter(Boolean) : ['car', 'person'];
  } catch {
    return ['car', 'person'];
  }
}

async function parseJsonResponse(response) {
  const text = await response.text();
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    return { detail: `Server returned HTTP ${response.status} (non-JSON response).` };
  }
}

function mergeObjects(existing, analyzed) {
  const base = Array.isArray(existing) ? existing.map(o => ({ ...o })) : [];
  if (!Array.isArray(analyzed) || !analyzed.length) return base;
  const used = new Set();
  const merged = base.map(item => {
    const itemLabel = String(item.label || '').toLowerCase();
    const idx = itemLabel
      ? analyzed.findIndex((candidate, i) => !used.has(i) && candidate && typeof candidate === 'object' && String(candidate.label || '').toLowerCase().includes(itemLabel))
      : -1;
    if (idx === -1) return item;
    used.add(idx);
    const enriched = analyzed[idx];
    return {
      ...item,
      color: enriched.color || item.color,
      plate: enriched.plate || item.plate,
      location: enriched.location || item.location,
      count: enriched.count || item.count || 1,
    };
  });
  analyzed.forEach((candidate, i) => {
    if (!used.has(i) && candidate && typeof candidate === 'object') {
      merged.push({ ...candidate });
    }
  });
  return merged;
}

function queueInvestigation(job) {
  investigationQueue.push(job);
  runInvestigationQueue();
}

async function runInvestigationQueue() {
  if (investigating) return;
  investigating = true;
  while (investigationQueue.length) {
    const job = investigationQueue.shift();
    if (job.sessionId !== sessionId) continue;
    const spacing = 30000 - (Date.now() - lastInvestigationAt);
    if (spacing > 0) {
      $('analysisStatus').textContent = `Event saved. Detailed review queued (${Math.ceil(spacing / 1000)}s between model calls).`;
      await wait(spacing);
      if (job.sessionId !== sessionId) continue;
    }
    let completed = false;
    for (let attempt = 0; attempt < 4 && !completed; attempt++) {
      if (job.sessionId !== sessionId) break;
      try {
        const response = await fetch(analyzeUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            image: job.image,
            provider: 'groq',
            timestamp: job.timestamp,
            prompt: getOperatorPrompt(),
            watch_tags: job.matchedTags || getWatchTags(),
            events: job.events,
            telemetry: { source: $('videoTitle')?.textContent?.trim() || 'Camera 01', video_position_seconds: job.videoTime },
          }),
        });
        const data = await parseJsonResponse(response);
        if (response.status === 429) {
          const retryHeader = response.headers.get('Retry-After');
          const cooldown = Math.max(10, Number(retryHeader) || 30);
          $('analysisStatus').textContent = `Groq is rate limited. Event ${job.frameNumber} will retry in ${cooldown}s; detection keeps running.`;
          await wait((cooldown + 1) * 1000);
          continue;
        }
        if (!response.ok) throw Error(data.detail || data.error || `Vision API returned ${response.status}`);
        lastInvestigationAt = Date.now();
        const history = readHistory();
        const frame = history.find(item => (item.id && item.id === job.frameId) || (item.sessionId === job.sessionId && item.number === job.frameNumber));
        if (frame) {
          frame.summary = data.summary || data.activity || frame.summary;
          frame.toolActions = Array.isArray(data.tool_actions) ? data.tool_actions : [];
          frame.objects = mergeObjects(frame.objects, data.objects);
          frame.visionStatus = 'reviewed';
          saveHistory(history);
        }
        const sourceLabel = $('videoTitle')?.textContent?.trim() || 'Camera feed';
        const vlmLogs = [];
        for (const action of (Array.isArray(data.tool_actions) ? data.tool_actions : [])) {
          if (!action || typeof action !== 'object') continue;
          const kind = action.name === 'raise_security_alert' ? 'alert' : action.name === 'log_vehicle_entry' ? 'vehicle' : 'event';
          vlmLogs.push({
            id: `${job.frameId}-${kind}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
            frameId: job.frameId,
            frameNumber: job.frameNumber,
            time: job.timestamp,
            videoTime: job.videoTime,
            source: sourceLabel,
            type: kind,
            severity: action.severity || null,
            message: action.message || action.details || `${action.name} executed`,
            evidence: action.evidence || null,
          });
        }
        vlmLogs.push({
          id: `${job.frameId}-obs-${Date.now()}`,
          frameId: job.frameId,
          frameNumber: job.frameNumber,
          time: job.timestamp,
          videoTime: job.videoTime,
          source: sourceLabel,
          type: 'observation',
          message: data.summary || data.activity || 'Frame reviewed by vision model.',
        });
        appendLogs(vlmLogs);
        $('analysisStatus').textContent = `Frame ${job.frameNumber} event reviewed · ${data.provider || 'vision'} · ${data.tool_actions?.length || 0} tool actions`;
        completed = true;
      } catch (error) {
        if (attempt === 3) $('analysisStatus').textContent = `Frame ${job.frameNumber} indexed; detailed review failed: ${error.message}`;
        else await wait(3000 * (attempt + 1));
      }
    }
  }
  investigating = false;
}

async function inspectFrame() {
  if (busy || !video || video.paused || video.ended) return;
  if (video.readyState < 2) { $('analysisStatus').textContent = 'Camera is playing · waiting for a decoded frame…'; return; }
  if (!detectUrl) { $('analysisStatus').textContent = 'Detector URL is missing. Set VITE_VISION_API_URL and restart Vite.'; return; }
  busy = true;
  const currentSession = sessionId;
  try {
    const srcW = video.videoWidth || 640;
    const srcH = video.videoHeight || 360;
    const scale = Math.min(640 / srcW, 480 / srcH, 1);
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(srcW * scale));
    canvas.height = Math.max(1, Math.round(srcH * scale));
    const context = canvas.getContext('2d');
    if (!context) throw Error('Could not create a frame canvas in this browser.');
    context.drawImage(video, 0, 0, canvas.width, canvas.height);
    const image = canvas.toDataURL('image/jpeg', 0.7);
    const timestamp = new Date().toLocaleTimeString();
    const rawVideoTime = Math.max(0, Number(video.currentTime) || 0);
    const videoTime = Math.round(rawVideoTime);
    const watchTags = getWatchTags();
    $('analysisStatus').textContent = `Sending frame ${frameNo + 1} to detector at ${detectUrl}…`;
    const response = await fetch(detectUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ image, confidence: 0.3, session_id: currentSession, video_time: rawVideoTime, timestamp, watch_tags: watchTags }),
    });
    const data = await parseJsonResponse(response);
    if (!response.ok) throw Error(data.detail || data.error || `Detector API returned ${response.status}`);
    if (currentSession !== sessionId) return;
    const objects = Array.isArray(data.detections) ? data.detections : [];
    const events = Array.isArray(data.events) ? data.events : [];
    const matchedEvents = Array.isArray(data.matched_events) ? data.matched_events : events;
    const matchedTags = Array.isArray(data.matched_tags) ? data.matched_tags : [];
    const shouldForward = data.forward_to_vision !== undefined ? Boolean(data.forward_to_vision) : matchedEvents.length > 0;
    const summary = objects.length ? `Detected ${objects.map(o => `${o.label} #${o.track_id}`).join(', ')}.` : 'No supported objects detected.';
    const thumbnail = createThumbnail(canvas, objects);
    frameNo++;
    const frameId = `${currentSession}-${frameNo}`;
    const visionStatus = shouldForward ? 'queued' : (events.length ? 'skipped' : 'none');
    const frame = { id: frameId, sessionId: currentSession, number: frameNo, time: timestamp, videoTime, summary, objects, events, matchedTags, visionStatus, toolActions: [], ...(thumbnail ? { thumbnail } : {}) };
    const history = readHistory();
    history.unshift(frame);
    saveHistory(history);
    const sourceLabel = $('videoTitle')?.textContent?.trim() || 'Camera feed';
    const eventLogs = events.map((ev, idx) => ({
      id: `${frameId}-ev-${idx}-${Date.now()}`,
      frameId,
      frameNumber: frameNo,
      time: timestamp,
      videoTime,
      source: sourceLabel,
      type: 'event',
      message: `${String(ev.event_type || 'event').replaceAll('_', ' ')} · ${ev.object || 'object'} #${ev.track_id ?? '—'}${ev.duration_seconds ? ` (${ev.duration_seconds}s)` : ''}`,
      matchedTags: Array.isArray(ev.matched_tags) ? ev.matched_tags : [],
    }));
    if (eventLogs.length) appendLogs(eventLogs);
    if (shouldForward) {
      const tagNote = matchedTags.length ? ` · matched [${matchedTags.join(', ')}]` : '';
      $('analysisStatus').textContent = `Frame ${frameNo} indexed · ${objects.length} detections · ${matchedEvents.length} matching event${matchedEvents.length === 1 ? '' : 's'}${tagNote} → sending to VLM`;
      queueInvestigation({ frameId, sessionId: currentSession, frameNumber: frameNo, image, timestamp, videoTime, events: matchedEvents, matchedTags });
    } else if (events.length) {
      $('analysisStatus').textContent = `Frame ${frameNo} indexed · ${objects.length} detections · ${events.length} event${events.length === 1 ? '' : 's'} skipped (no watch tag match)`;
    } else {
      $('analysisStatus').textContent = `Frame ${frameNo} indexed · ${objects.length} detections · 0 new events`;
    }
  } catch (error) {
    $('analysisStatus').textContent = `Cannot reach detector at ${detectUrl}: ${error.message}`;
  } finally {
    busy = false;
  }
}

async function start() {
  const startButton = $('startInline');
  startButton.disabled = true;
  $('analysisStatus').textContent = 'Starting surveillance…';
  if (!video || (!video.getAttribute('src') && !video.src)) {
    $('analysisStatus').textContent = 'No video is loaded. Choose a video first.';
    startButton.disabled = false;
    return;
  }
  try {
    if (video.readyState === 0) video.load();
    await video.play();
    $('stopInline').disabled = false;
    $('liveBadge').textContent = 'LIVE';
    $('liveBadge').classList.add('active');
    clearInterval(timer);
    $('analysisStatus').textContent = `Camera live · sending frames to ${detectUrl} every ${$('interval').value}s.`;
    inspectFrame();
    timer = setInterval(inspectFrame, Number($('interval').value) * 1000);
  } catch (error) {
    startButton.disabled = false;
    $('analysisStatus').textContent = `Could not start video: ${error.message || 'check that the video file is available.'}`;
  }
}

function stop() {
  video?.pause();
  clearInterval(timer);
  timer = null;
  if ($('startInline')) $('startInline').disabled = false;
  if ($('stopInline')) $('stopInline').disabled = true;
  if ($('liveBadge')) {
    $('liveBadge').textContent = 'PAUSED';
    $('liveBadge').classList.remove('active');
  }
}

$('stopInline')?.addEventListener('click', stop);
window.__sentinelAnalysisModuleReady = true;

if (video) {
  video.loop = false;
  video.onloadedmetadata = () => {
    if (!timer) $('analysisStatus').textContent = `Video ready · ${Math.round(video.duration || 0)} seconds.`;
  };
  video.onended = () => {
    stop();
    if ($('liveBadge')) {
      $('liveBadge').textContent = 'ENDED';
      $('liveBadge').classList.remove('active');
    }
    if ($('analysisStatus')) {
      $('analysisStatus').textContent = 'Video ended. Surveillance stopped.';
    }
  };
  video.onerror = () => {
    const code = video.error?.code;
    $('analysisStatus').textContent = `Video failed to load${code ? ` (media error ${code})` : ''}. Reload the page or choose another video.`;
  };
}

const heading = document.querySelector('.video-card .card-heading');
if (heading) {
  const fullscreen = document.createElement('button');
  fullscreen.className = 'fullscreen-control';
  fullscreen.textContent = '⛶ Full screen';
  fullscreen.onclick = async () => {
    try {
      if (!document.fullscreenElement) await document.querySelector('.video-card').requestFullscreen();
      else await document.exitFullscreen();
    } catch {}
  };
  heading.append(fullscreen);
}

const escapeAttr = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const libraryModules = import.meta.glob('./video/*.{mp4,webm,mov,m4v,ogg}', { eager: true, query: '?url', import: 'default' });
const videoLibrary = Object.entries(libraryModules)
  .map(([path, url]) => {
    const filename = path.split('/').pop() || path;
    const ext = (filename.includes('.') ? filename.split('.').pop() : 'video').toUpperCase();
    const stem = filename.replace(/\.[^.]+$/, '');
    const title = stem
      .replace(/^stock-footage-/i, '')
      .replace(/[-_]+/g, ' ')
      .replace(/\b\w/g, c => c.toUpperCase())
      .trim();
    return { path, filename, ext, title: title || filename, url: String(url) };
  })
  .sort((a, b) => a.filename.localeCompare(b.filename));

let activeVideoUrl = video?.getAttribute('src') || '';
const VIDEO_PROMPTS_KEY = 'sentinel-video-prompts';
const VIDEO_TAGS_KEY = 'sentinel-video-tags';

function normalizeTagList(tags) {
  const raw = Array.isArray(tags) ? tags : String(tags || '').split(',');
  return [...new Set(raw.map(t => String(t || '').trim().toLowerCase().replace(/\s+/g, ' ')).filter(Boolean))].slice(0, 30);
}

function readVideoPrompts() {
  try {
    const parsed = JSON.parse(localStorage.getItem(VIDEO_PROMPTS_KEY) || '{}');
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function readVideoTags() {
  try {
    const parsed = JSON.parse(localStorage.getItem(VIDEO_TAGS_KEY) || '{}');
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function saveVideoConfig(filename, { promptText, tags } = {}) {
  if (!filename) return;
  const payload = { filename };
  if (promptText !== undefined) {
    const allPrompts = readVideoPrompts();
    const trimmed = String(promptText || '').trim();
    if (trimmed) allPrompts[filename] = trimmed;
    else delete allPrompts[filename];
    try { localStorage.setItem(VIDEO_PROMPTS_KEY, JSON.stringify(allPrompts)); } catch {}
    payload.prompt = trimmed;
  }
  if (tags !== undefined) {
    const allTags = readVideoTags();
    const cleaned = normalizeTagList(tags);
    allTags[filename] = cleaned;
    try { localStorage.setItem(VIDEO_TAGS_KEY, JSON.stringify(allTags)); } catch {}
    payload.tags = cleaned;
  }
  if (promptsUrl) {
    fetch(promptsUrl, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }).catch(() => {});
  }
  window.dispatchEvent(new Event('sentinel:prompts-synced'));
}

function applyTagsToMonitor(tags) {
  const cleaned = normalizeTagList(tags);
  try { localStorage.setItem('sentinel-watch-tags', JSON.stringify(cleaned)); } catch {}
  window.dispatchEvent(new CustomEvent('sentinel:tags-updated', { detail: { tags: cleaned } }));
}

async function syncPromptsFromServer() {
  if (!promptsUrl) return;
  try {
    const response = await fetch(promptsUrl);
    if (!response.ok) return;
    const data = await response.json();
    if (data && typeof data === 'object') {
      const serverDefaultPrompt = String(data.default_prompt || '').trim();
      const serverDefaultTags = Array.isArray(data.default_tags) ? normalizeTagList(data.default_tags) : null;
      const rawVideos = data.videos && typeof data.videos === 'object' && !Array.isArray(data.videos)
        ? data.videos
        : {};
      const nextPrompts = {};
      const nextTags = {};
      for (const [fname, entry] of Object.entries(rawVideos)) {
        if (entry && typeof entry === 'object' && !Array.isArray(entry)) {
          if (typeof entry.prompt === 'string' && entry.prompt.trim()) nextPrompts[fname] = entry.prompt.trim();
          if (Array.isArray(entry.tags)) nextTags[fname] = normalizeTagList(entry.tags);
        } else if (typeof entry === 'string' && entry.trim()) {
          nextPrompts[fname] = entry.trim();
        }
      }
      try { localStorage.setItem(VIDEO_PROMPTS_KEY, JSON.stringify(nextPrompts)); } catch {}
      try { localStorage.setItem(VIDEO_TAGS_KEY, JSON.stringify(nextTags)); } catch {}
      if (serverDefaultPrompt) {
        try { localStorage.setItem('sentinel-operator-prompt', serverDefaultPrompt); } catch {}
      }
      if (serverDefaultTags && !window.__sentinelActiveVideoFile) {
        try { localStorage.setItem('sentinel-watch-tags', JSON.stringify(serverDefaultTags)); } catch {}
        window.dispatchEvent(new CustomEvent('sentinel:tags-updated', { detail: { tags: serverDefaultTags } }));
      }
      const input = $('operatorPrompt');
      const savedBadge = $('promptSaved');
      const isEditing = document.activeElement === input || savedBadge?.classList.contains('unsaved');
      const activeFile = window.__sentinelActiveVideoFile;
      if (input && !isEditing) {
        const activePrompt = activeFile ? (nextPrompts[activeFile] || '').trim() : '';
        if (activePrompt) input.value = activePrompt;
        else if (serverDefaultPrompt) input.value = serverDefaultPrompt;
      }
      if (activeFile && Array.isArray(nextTags[activeFile])) {
        applyTagsToMonitor(nextTags[activeFile]);
      }
      renderInlineVideoPicker();
      if ($('videoModal')?.classList.contains('open')) renderVideoLibrary();
    }
  } catch {}
}

function findActiveLibraryItem() {
  return videoLibrary.find(item => isLibraryItemActive(item)) || null;
}

function syncActiveVideoFile() {
  const active = findActiveLibraryItem();
  window.__sentinelActiveVideoFile = active ? active.filename : null;
}

function applyPromptToMonitor(promptText) {
  const text = String(promptText || '').trim();
  if (!text) return;
  try { localStorage.setItem('sentinel-operator-prompt', text); } catch {}
  const input = $('operatorPrompt');
  if (input) input.value = text;
  const saved = $('promptSaved');
  if (saved) {
    saved.textContent = 'SAVED';
    saved.classList.remove('unsaved');
  }
  window.dispatchEvent(new CustomEvent('sentinel:prompt-updated', { detail: { prompt: text } }));
}

function switchVideo(nextUrl, nextTitle, isBlob = false, filename = null, autoStart = true) {
  stop();
  if (objectUrl) {
    URL.revokeObjectURL(objectUrl);
    objectUrl = null;
  }
  if (isBlob) objectUrl = nextUrl;
  activeVideoUrl = nextUrl;
  video.loop = false;
  video.src = nextUrl;
  video.currentTime = 0;
  video.load();
  $('videoCard')?.classList.remove('no-video');
  if ($('startInline')) $('startInline').disabled = false;
  if ($('videoTitle')) $('videoTitle').textContent = nextTitle;
  if ($('liveBadge')) {
    $('liveBadge').textContent = 'READY';
    $('liveBadge').classList.remove('active');
  }
  window.__sentinelActiveVideoFile = filename || (isBlob ? null : findActiveLibraryItem()?.filename || null);
  let loadedPrompt = false;
  let loadedTags = false;
  if (filename) {
    const savedPrompt = (readVideoPrompts()[filename] || '').trim();
    if (savedPrompt) {
      applyPromptToMonitor(savedPrompt);
      loadedPrompt = true;
    }
    const allTags = readVideoTags();
    if (Array.isArray(allTags[filename])) {
      applyTagsToMonitor(allTags[filename]);
      loadedTags = true;
    }
  }
  if ($('analysisStatus')) {
    const notes = [];
    if (loadedPrompt) notes.push('prompt');
    if (loadedTags) notes.push('tags');
    $('analysisStatus').textContent = notes.length
      ? `Loading ${nextTitle}… (applied saved ${notes.join(' & ')})`
      : `Loading ${nextTitle}…`;
  }
  sessionId = createSessionId();
  frameNo = 0;
  investigationQueue = [];
  if (autoStart) start();
}

function isLibraryItemActive(item) {
  if (!activeVideoUrl) return false;
  if (activeVideoUrl === item.url) return true;
  try {
    const currentPath = new URL(activeVideoUrl, window.location.href).pathname;
    const itemPath = new URL(item.url, window.location.href).pathname;
    return currentPath === itemPath || currentPath.endsWith(`/${item.filename}`);
  } catch {
    return activeVideoUrl.includes(item.filename);
  }
}

syncActiveVideoFile();

function renderInlineVideoPicker() {
  const grid = $('inlineVideoGrid');
  const count = $('inlinePickerCount');
  if (count) {
    count.textContent = `${videoLibrary.length} video${videoLibrary.length === 1 ? '' : 's'} available · click one to load`;
  }
  if (!grid) return;
  if (!videoLibrary.length) {
    grid.innerHTML = '<div class="inline-picker-empty">No videos found in the <code>video/</code> folder. Upload one from your device.</div>';
    return;
  }
  const savedPrompts = readVideoPrompts();
  const savedTagsMap = readVideoTags();
  let fallbackPrompt = ($('operatorPrompt')?.value || '').trim();
  if (!fallbackPrompt) {
    try { fallbackPrompt = (localStorage.getItem('sentinel-operator-prompt') || '').trim(); } catch {}
  }
  grid.innerHTML = videoLibrary.map((item, idx) => {
    const savedPrompt = (savedPrompts[item.filename] || '').trim();
    const displayPrompt = savedPrompt || fallbackPrompt || 'Default monitoring prompt will be used.';
    const hasCustom = Boolean(savedPrompt);
    const itemTags = Array.isArray(savedTagsMap[item.filename]) ? savedTagsMap[item.filename] : [];
    const tagsHtml = itemTags.length
      ? itemTags.map(t => `<span class="picker-tag">${escapeAttr(t)}</span>`).join('')
      : '<span class="picker-tag is-all">all objects</span>';
    return `<button type="button" class="picker-card" data-inline-select="${idx}" aria-label="Open ${escapeAttr(item.title)}">
      <div class="picker-thumb">
        <video src="${escapeAttr(item.url)}#t=0.5" muted playsinline preload="metadata"></video>
        <span class="picker-ext">${escapeAttr(item.ext)}</span>
      </div>
      <div class="picker-body">
        <div class="picker-title-row">
          <strong class="picker-title" title="${escapeAttr(item.title)}">${escapeAttr(item.title)}</strong>
          <span class="picker-badge${hasCustom ? ' is-custom' : ''}">${hasCustom ? 'PROMPT' : 'DEFAULT'}</span>
        </div>
        <div class="picker-tags">${tagsHtml}</div>
        <p class="picker-prompt">${escapeAttr(displayPrompt)}</p>
        <span class="picker-cta">Open feed →</span>
      </div>
    </button>`;
  }).join('');
}

$('inlineVideoGrid')?.addEventListener('click', event => {
  const card = event.target.closest('[data-inline-select]');
  if (!card) return;
  const idx = Number(card.dataset.inlineSelect);
  const item = videoLibrary[idx];
  if (!item) return;
  switchVideo(item.url, item.title, false, item.filename);
});

$('inlineUploadBtn')?.addEventListener('click', () => {
  videoFile?.click();
});

renderInlineVideoPicker();
window.addEventListener('sentinel:prompts-synced', renderInlineVideoPicker);
syncPromptsFromServer();

function renderVideoLibrary() {
  const grid = $('videoLibraryGrid');
  const count = $('videoLibraryCount');
  if (count) count.textContent = `${videoLibrary.length} video${videoLibrary.length === 1 ? '' : 's'} in video folder`;
  if (!grid) return;
  if (!videoLibrary.length) {
    grid.innerHTML = '<div class="video-grid-empty">No videos found in the <code>video/</code> folder. Upload one from your device below.</div>';
    return;
  }
  const savedPrompts = readVideoPrompts();
  const savedTagsMap = readVideoTags();
  grid.innerHTML = videoLibrary.map((item, idx) => {
    const active = isLibraryItemActive(item);
    const savedPrompt = savedPrompts[item.filename] || '';
    const hasSaved = Boolean(savedPrompt.trim());
    const savedTags = Array.isArray(savedTagsMap[item.filename]) ? savedTagsMap[item.filename] : ['car', 'person'];
    const tagsCsv = savedTags.join(', ');
    return `<article class="video-option${active ? ' active' : ''}" data-video-card="${idx}">
      <button type="button" class="video-option-preview" data-select-video="${idx}" aria-label="Select ${escapeAttr(item.title)}">
        <video src="${escapeAttr(item.url)}#t=0.5" muted playsinline preload="metadata"></video>
        ${active ? '<span class="video-option-active">ACTIVE</span>' : ''}
        <span class="video-option-ext">${escapeAttr(item.ext)}</span>
      </button>
      <div class="video-option-content">
        <div class="video-option-head">
          <div class="video-option-meta">
            <span class="video-option-title">${escapeAttr(item.title)}</span>
            <span class="video-option-file" title="${escapeAttr(item.filename)}">${escapeAttr(item.filename)}</span>
          </div>
          <button type="button" class="button ${active ? 'button-muted' : 'button-primary'} video-select-btn" data-select-video="${idx}">${active ? 'Use again' : 'Select video'}</button>
        </div>
        <div class="video-prompt-editor">
          <div class="video-prompt-label-row">
            <label for="videoTags-${idx}">WATCH TAGS FOR THIS VIDEO (COMMA-SEPARATED)</label>
          </div>
          <input type="text" id="videoTags-${idx}" class="video-tags-input" data-tags-input="${idx}" value="${escapeAttr(tagsCsv)}" placeholder="car, person, bike (leave empty for all)">
          <div class="video-prompt-label-row">
            <label for="videoPrompt-${idx}">MONITORING PROMPT FOR THIS VIDEO</label>
            <span class="video-prompt-state${hasSaved ? ' is-saved' : ''}" data-prompt-state="${idx}">${hasSaved ? 'SAVED' : 'NO PROMPT'}</span>
          </div>
          <textarea id="videoPrompt-${idx}" rows="2" data-prompt-input="${idx}" placeholder="Write a custom prompt for this video (auto-loaded when selected)…">${escapeAttr(savedPrompt)}</textarea>
          <div class="video-prompt-actions">
            <span class="video-prompt-hint">Saves both prompt &amp; tags to server for all users</span>
            <button type="button" class="button button-muted video-save-btn" data-save-prompt="${idx}">Save prompt &amp; tags</button>
          </div>
        </div>
      </div>
    </article>`;
  }).join('');
}

function openVideoModal() {
  const modal = $('videoModal');
  if (!modal) return;
  renderVideoLibrary();
  modal.classList.add('open');
}

function closeVideoModal() {
  $('videoModal')?.classList.remove('open');
}

$('openVideoModal')?.addEventListener('click', openVideoModal);
$('videoModalClose')?.addEventListener('click', closeVideoModal);
$('videoModal')?.addEventListener('click', event => {
  if (event.target === $('videoModal')) closeVideoModal();
});
window.addEventListener('keydown', event => {
  if (event.key === 'Escape' && $('videoModal')?.classList.contains('open')) closeVideoModal();
});

$('videoLibraryGrid')?.addEventListener('input', event => {
  const field = event.target.closest('[data-prompt-input], [data-tags-input]');
  if (!field) return;
  const idx = field.dataset.promptInput ?? field.dataset.tagsInput;
  const stateEl = $('videoLibraryGrid')?.querySelector(`[data-prompt-state="${idx}"]`);
  if (stateEl) {
    stateEl.textContent = 'UNSAVED';
    stateEl.classList.remove('is-saved');
    stateEl.classList.add('is-unsaved');
  }
});

$('videoLibraryGrid')?.addEventListener('click', event => {
  const saveBtn = event.target.closest('[data-save-prompt]');
  if (saveBtn) {
    const idx = Number(saveBtn.dataset.savePrompt);
    const item = videoLibrary[idx];
    const textarea = $('videoLibraryGrid')?.querySelector(`[data-prompt-input="${idx}"]`);
    const tagsInput = $('videoLibraryGrid')?.querySelector(`[data-tags-input="${idx}"]`);
    if (!item || !textarea) return;
    const text = textarea.value.trim();
    const tags = tagsInput ? normalizeTagList(tagsInput.value) : undefined;
    saveVideoConfig(item.filename, { promptText: text, tags });
    const stateEl = $('videoLibraryGrid')?.querySelector(`[data-prompt-state="${idx}"]`);
    if (stateEl) {
      stateEl.textContent = 'SAVED';
      stateEl.classList.remove('is-unsaved');
      stateEl.classList.add('is-saved');
    }
    if (isLibraryItemActive(item)) {
      if (text) applyPromptToMonitor(text);
      if (tags !== undefined) applyTagsToMonitor(tags);
    }
    return;
  }

  const selectBtn = event.target.closest('[data-select-video]');
  if (!selectBtn) return;
  const idx = Number(selectBtn.dataset.selectVideo);
  const item = videoLibrary[idx];
  if (!item) return;
  // Save any edited prompt/tags for this video before switching
  const textarea = $('videoLibraryGrid')?.querySelector(`[data-prompt-input="${idx}"]`);
  const tagsInput = $('videoLibraryGrid')?.querySelector(`[data-tags-input="${idx}"]`);
  const updates = {};
  if (textarea) {
    const draft = textarea.value.trim();
    const existing = (readVideoPrompts()[item.filename] || '').trim();
    if (draft !== existing) updates.promptText = draft;
  }
  if (tagsInput) {
    const draftTags = normalizeTagList(tagsInput.value);
    const existingTags = normalizeTagList(readVideoTags()[item.filename] || []);
    if (draftTags.join(',') !== existingTags.join(',')) updates.tags = draftTags;
  }
  if (updates.promptText !== undefined || updates.tags !== undefined) {
    saveVideoConfig(item.filename, updates);
  }
  switchVideo(item.url, item.title, false, item.filename);
  closeVideoModal();
});

const videoFile = document.querySelector('#videoFile');
$('uploadFromDevice')?.addEventListener('click', () => {
  videoFile?.click();
});

if (videoFile) {
  videoFile.onchange = event => {
    const file = event.target.files?.[0];
    if (!file) return;
    const blobUrl = URL.createObjectURL(file);
    switchVideo(blobUrl, file.name, true);
    videoFile.value = '';
    closeVideoModal();
  };
}
