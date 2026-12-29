/* FlowCut Studio — Seamless Multi-Clip Preloaded Video Engine, ZIP Extractor & Google Flow Console */
const state = {
  media: [],
  filter: 'all',
  videoTrack: [],
  audioTrack: [],
  textTrack: [],
  selectedVideoId: null,
  selectedAudioId: null,
  aspect: '16:9',
  grade: { preset: 'neutral', brightness: 100, contrast: 100, saturation: 100, vignette: 0, grain: 0 },
  isPlaying: false,
  isLooping: false,
  isMuted: false,
  isRendering: false,
  cancelRenderFlag: false,
  currentTime: 0,
  masterVolume: 1,
  flowShots: [],
};

const ASPECTS = {
  '16:9': { w: 1280, h: 720 },
  '16:9-1080': { w: 1920, h: 1080 },
  '9:16': { w: 720, h: 1280 },
  '9:16-1080': { w: 1080, h: 1920 },
  '1:1': { w: 1080, h: 1080 },
};

const GRADE_PRESETS = {
  neutral: { brightness: 100, contrast: 100, saturation: 100, vignette: 0, grain: 0 },
  noir35: { brightness: 94, contrast: 128, saturation: 35, vignette: 38, grain: 16 },
  tealorange: { brightness: 102, contrast: 114, saturation: 122, vignette: 20, grain: 8 },
  warmfilm: { brightness: 104, contrast: 106, saturation: 112, vignette: 18, grain: 14 },
  highcontrast: { brightness: 98, contrast: 138, saturation: 108, vignette: 25, grain: 6 },
};

const BANNED_FLOW_WORDS = ['cinematic', 'epic', 'movie-quality', 'stunning', 'perfect', '4k', 'hd', 'premium-feel', 'photorealistic'];

// Per-clip preloaded video pool (eliminates src-swap black flashes!)
const videoPool = new Map(); // clip.id -> HTMLVideoElement
const imgCache = new Map();
const audioElements = new Map();
let sharedAudioCtx = null;
let sharedAudioDest = null;
let rafId = null;
let lastTick = 0;
let activePlayingClipId = null;

// Last valid frame buffer (never flash black while seeking)
const lastFrameCanvas = document.createElement('canvas');
lastFrameCanvas.width = 1280;
lastFrameCanvas.height = 720;
const lastFrameCtx = lastFrameCanvas.getContext('2d');
let hasValidLastFrame = false;

const $ = (id) => document.getElementById(id);
const canvas = $('previewCanvas');
const ctx = canvas.getContext('2d');

const SVG_LEFT = '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 18 9 12 15 6"/></svg>';
const SVG_RIGHT = '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 18 15 12 9 6"/></svg>';
const SVG_X = '<svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>';

function uid() { return Math.random().toString(36).slice(2, 10); }
function fmtSize(bytes) {
  if (bytes < 1024) return bytes + ' B';
  if (bytes < 1048576) return (bytes / 1024).toFixed(1) + ' KB';
  return (bytes / 1048576).toFixed(1) + ' MB';
}
function fmtClock(sec) {
  if (!isFinite(sec) || sec < 0) sec = 0;
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}
function showToast(msg) {
  const el = $('toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(showToast._t);
  showToast._t = setTimeout(() => el.classList.remove('show'), 3000);
}
function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function classifyFile(name) {
  const ext = name.split('.').pop().toLowerCase();
  if (['mp4', 'webm', 'mov', 'mkv', 'm4v', 'ogv'].includes(ext)) return 'video';
  if (['mp3', 'wav', 'm4a', 'ogg', 'aac', 'flac'].includes(ext)) return 'audio';
  if (['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp'].includes(ext)) return 'image';
  return 'other';
}
function mimeFromName(name) {
  const ext = name.split('.').pop().toLowerCase();
  const map = {
    mp4: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime', mkv: 'video/x-matroska',
    mp3: 'audio/mpeg', wav: 'audio/wav', m4a: 'audio/mp4', ogg: 'audio/ogg',
    png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp',
    json: 'application/json', txt: 'text/plain', srt: 'text/plain',
  };
  return map[ext] || 'application/octet-stream';
}
function downloadBlob(blob, filename) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

/* ==================== PRELOADED VIDEO POOL ==================== */
function getOrCreateClipVideo(clip) {
  let vid = videoPool.get(clip.id);
  if (vid) return vid;
  const media = state.media.find((m) => m.id === clip.mediaId);
  if (!media || media.type !== 'video') return null;
  vid = document.createElement('video');
  vid.src = media.url;
  vid.preload = 'auto';
  vid.playsInline = true;
  vid.crossOrigin = 'anonymous';
  vid.muted = false;
  vid.addEventListener('loadeddata', () => {
    if (!state.isPlaying && Math.abs(vid.currentTime - clip.trimIn) > 0.05) {
      try { vid.currentTime = clip.trimIn; } catch {}
    }
    if (!state.isPlaying && state.videoTrack[0]?.id === clip.id && state.currentTime < 0.05) {
      renderCurrentFrame(0, false);
    }
  }, { once: true });
  vid.load();
  videoPool.set(clip.id, vid);
  return vid;
}

function disposeUnusedVideos() {
  const validIds = new Set(state.videoTrack.map((c) => c.id));
  for (const [id, vid] of videoPool.entries()) {
    if (!validIds.has(id)) {
      vid.pause();
      vid.removeAttribute('src');
      vid.load();
      videoPool.delete(id);
    }
  }
}

function pauseAllClipVideos(exceptIds = []) {
  const keep = new Set(exceptIds);
  for (const [id, vid] of videoPool.entries()) {
    if (!keep.has(id) && !vid.paused) vid.pause();
  }
}

function prewarmClip(clip) {
  if (!clip || clip.type !== 'video') return;
  const vid = getOrCreateClipVideo(clip);
  if (!vid) return;
  if (vid.readyState < 2) vid.load();
  if (vid.paused && Math.abs(vid.currentTime - clip.trimIn) > 0.15) {
    try { vid.currentTime = clip.trimIn; } catch {}
  }
}

/* ==================== MEDIA PROBING & ZIP EXTRACTION ==================== */
async function probeMediaMeta(type, url) {
  if (type === 'video') {
    return new Promise((resolve) => {
      const v = document.createElement('video');
      v.preload = 'metadata';
      v.muted = true;
      v.onloadedmetadata = () => resolve({ duration: v.duration || 5, width: v.videoWidth || 1280, height: v.videoHeight || 720 });
      v.onerror = () => resolve({ duration: 5, width: 1280, height: 720 });
      v.src = url;
    });
  }
  if (type === 'audio') {
    return new Promise((resolve) => {
      const a = document.createElement('audio');
      a.preload = 'metadata';
      a.onloadedmetadata = () => resolve({ duration: a.duration || 10, width: 0, height: 0 });
      a.onerror = () => resolve({ duration: 10, width: 0, height: 0 });
      a.src = url;
    });
  }
  if (type === 'image') {
    return new Promise((resolve) => {
      const img = new Image();
      img.onload = () => { imgCache.set(url, img); resolve({ duration: 4, width: img.naturalWidth, height: img.naturalHeight }); };
      img.onerror = () => resolve({ duration: 4, width: 1280, height: 720 });
      img.src = url;
    });
  }
  return { duration: 0, width: 0, height: 0 };
}

async function handleFiles(fileList) {
  stopPlayback(true);
  let extractedAny = false;
  for (const file of Array.from(fileList)) {
    if (file.name.toLowerCase().endsWith('.zip')) {
      const count = await extractZipFile(file);
      if (count > 0) extractedAny = true;
    } else {
      await ingestSingleBlob(file.name, file);
      extractedAny = true;
    }
  }
  state.media.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));
  renderMediaBin();
  updateStats();
  if (extractedAny && state.media.some((m) => m.type === 'video' || m.type === 'image' || m.type === 'audio')) {
    await autoBuildTimeline(true);
  }
}

async function extractZipFile(zipFile) {
  if (typeof JSZip === 'undefined') { showToast('JSZip library failed to load.'); return 0; }
  const wrap = $('zipProgressWrap'), fill = $('zipProgressFill'), pct = $('zipProgressPct'), txt = $('zipProgressText');
  wrap.classList.remove('hidden');
  txt.textContent = `Reading ${zipFile.name} (${fmtSize(zipFile.size)})…`;
  fill.style.width = '5%'; pct.textContent = '5%';
  try {
    const zip = await JSZip.loadAsync(zipFile);
    const entries = [];
    zip.forEach((relPath, entry) => {
      if (entry.dir) return;
      if (relPath.startsWith('__MACOSX/') || relPath.split('/').pop().startsWith('._')) return;
      entries.push({ relPath, entry });
    });
    entries.sort((a, b) => a.relPath.localeCompare(b.relPath, undefined, { numeric: true, sensitivity: 'base' }));
    let done = 0;
    for (const { relPath, entry } of entries) {
      const cleanName = relPath.split('/').pop();
      txt.textContent = `Extracting ${cleanName} (${done + 1}/${entries.length})…`;
      const rawBlob = await entry.async('blob');
      await ingestSingleBlob(cleanName, new Blob([rawBlob], { type: mimeFromName(cleanName) }));
      done++;
      const p = Math.round((done / Math.max(entries.length, 1)) * 100);
      fill.style.width = `${p}%`; pct.textContent = `${p}%`;
    }
    return entries.length;
  } catch (err) {
    console.error(err);
    showToast(`ZIP extraction failed: ${err.message}`);
    return 0;
  } finally {
    setTimeout(() => wrap.classList.add('hidden'), 900);
  }
}

async function ingestSingleBlob(name, blob) {
  const type = classifyFile(name);
  const url = URL.createObjectURL(blob);
  const meta = await probeMediaMeta(type, url);
  state.media.push({ id: uid(), name, type, blob, url, size: blob.size, duration: meta.duration, width: meta.width, height: meta.height });
}

async function splitIntoSmallZips() {
  if (!state.media.length) return showToast('Import a ZIP or files first.');
  if (typeof JSZip === 'undefined') return showToast('JSZip unavailable.');
  const MAX_CHUNK = 38 * 1024 * 1024;
  const chunks = [[]];
  let currentBytes = 0;
  for (const m of state.media) {
    if (currentBytes + m.size > MAX_CHUNK && chunks[chunks.length - 1].length > 0) {
      chunks.push([]); currentBytes = 0;
    }
    chunks[chunks.length - 1].push(m);
    currentBytes += m.size;
  }
  showToast(`Creating ${chunks.length} split ZIP file(s)…`);
  for (let i = 0; i < chunks.length; i++) {
    const z = new JSZip();
    for (const m of chunks[i]) z.file(m.name, m.blob);
    const out = await z.generateAsync({ type: 'blob', compression: 'STORE' });
    downloadBlob(out, `split_part_${i + 1}_of_${chunks.length}.zip`);
  }
  showToast(`Downloaded ${chunks.length} split ZIP part(s).`);
}

function renderMediaBin() {
  const list = $('mediaList');
  $('mediaCountBadge').textContent = `${state.media.length} files`;
  const filtered = state.media.filter((m) => state.filter === 'all' || m.type === state.filter);
  if (!filtered.length) {
    list.innerHTML = `<div class="empty-state">No ${state.filter === 'all' ? '' : state.filter + ' '}media loaded.</div>`;
    return;
  }
  list.innerHTML = '';
  for (const item of filtered) {
    const div = document.createElement('div');
    div.className = 'media-item';
    const durStr = item.duration ? ` · ${item.duration.toFixed(1)}s` : '';
    div.innerHTML = `
      <div class="media-item-top">
        <div class="media-name">${escapeHtml(item.name)}</div>
        <span class="type-dot ${item.type}">${item.type}</span>
      </div>
      <div class="media-meta">${fmtSize(item.size)}${durStr}</div>
      <div class="media-item-actions">
        ${item.type === 'video' || item.type === 'image' ? '<button class="btn btn-primary btn-xs" data-act="addV">Add to Video</button>' : ''}
        ${item.type === 'audio' ? '<button class="btn btn-accent btn-xs" data-act="addA">Add to Audio</button>' : ''}
        <button class="btn btn-ghost btn-xs" data-act="dl">Save</button>
      </div>
    `;
    div.querySelector('[data-act="addV"]')?.addEventListener('click', () => addMediaToVideoTrack(item));
    div.querySelector('[data-act="addA"]')?.addEventListener('click', () => addMediaToAudioTrack(item));
    div.querySelector('[data-act="dl"]')?.addEventListener('click', () => downloadBlob(item.blob, item.name));
    list.appendChild(div);
  }
}

/* ==================== TIMELINE MANAGEMENT ==================== */
function addMediaToVideoTrack(media, silent = false) {
  const clip = {
    id: uid(), mediaId: media.id, name: media.name, type: media.type,
    trimIn: 0, trimOut: Number((media.duration || 4).toFixed(2)),
    speed: 1, volume: 1, transition: 'cut', fit: 'cover',
  };
  state.videoTrack.push(clip);
  if (clip.type === 'video') getOrCreateClipVideo(clip);
  if (!silent) {
    state.selectedVideoId = clip.id;
    state.selectedAudioId = null;
    updateIdleOverlay();
    renderTimeline(); renderInspector(); renderCurrentFrame(state.currentTime, true);
  }
}

function addMediaToAudioTrack(media, silent = false) {
  const track = { id: uid(), mediaId: media.id, name: media.name, offset: 0, volume: 0.85, duck: true, duration: media.duration || 10 };
  state.audioTrack.push(track);
  if (!silent) {
    state.selectedAudioId = track.id;
    state.selectedVideoId = null;
    updateIdleOverlay();
    renderTimeline(); renderInspector();
  }
}

function updateIdleOverlay() {
  const hasAny = state.videoTrack.length > 0 || state.audioTrack.length > 0;
  $('stageIdleOverlay').classList.toggle('hidden', hasAny);
}

async function autoBuildTimeline(shouldAutoplay = false) {
  const videos = state.media.filter((m) => m.type === 'video');
  const images = state.media.filter((m) => m.type === 'image');
  const audios = state.media.filter((m) => m.type === 'audio');
  if (!videos.length && !images.length && !audios.length) return showToast('No playable media found.');
  stopPlayback(true);
  state.videoTrack = [];
  state.audioTrack = [];
  disposeUnusedVideos();
  hasValidLastFrame = false;

  const visuals = videos.length ? videos : images;
  for (const v of visuals) addMediaToVideoTrack(v, true);
  for (const a of audios) addMediaToAudioTrack(a, true);

  if (visuals.length && visuals[0].height > visuals[0].width && !state.aspect.startsWith('9:16')) {
    $('aspectSelect').value = '9:16';
    setCanvasAspect('9:16');
  }

  state.selectedVideoId = state.videoTrack[0]?.id || null;
  state.currentTime = 0;
  updateIdleOverlay();
  renderTimeline();
  renderInspector();

  // Wait briefly for the first clip's first frame to be decoded before starting playback
  const firstClip = state.videoTrack[0];
  if (firstClip && firstClip.type === 'video') {
    const firstVid = getOrCreateClipVideo(firstClip);
    if (firstVid && firstVid.readyState < 2) {
      await new Promise((res) => {
        const done = () => res();
        firstVid.addEventListener('loadeddata', done, { once: true });
        setTimeout(done, 1500);
      });
    }
  }
  // Prewarm second clip right away so cut 1->2 is instant
  if (state.videoTrack[1]) prewarmClip(state.videoTrack[1]);

  renderCurrentFrame(0, true);
  if (shouldAutoplay) {
    showToast(`Playing complete video (${visuals.length} clips · ${fmtClock(getTotalDuration())})`);
    startPlayback();
  }
}

function getClipEffectiveDuration(clip) { return Math.max(0.1, (clip.trimOut - clip.trimIn) / (clip.speed || 1)); }
function getTotalDuration() {
  const vDur = state.videoTrack.reduce((sum, c) => sum + getClipEffectiveDuration(c), 0);
  const aDur = state.audioTrack.reduce((max, a) => Math.max(max, a.offset + a.duration), 0);
  return Math.max(vDur, aDur, 0);
}
function getClipStartTime(index) {
  let cursor = 0;
  for (let i = 0; i < index; i++) cursor += getClipEffectiveDuration(state.videoTrack[i]);
  return cursor;
}
function getVideoClipAtTime(t) {
  let cursor = 0;
  for (let i = 0; i < state.videoTrack.length; i++) {
    const clip = state.videoTrack[i];
    const dur = getClipEffectiveDuration(clip);
    if (t >= cursor && t < cursor + dur) {
      const localT = t - cursor;
      return { clip, index: i, start: cursor, localT, dur, sourceTime: clip.trimIn + localT * (clip.speed || 1) };
    }
    cursor += dur;
  }
  return null;
}

function renderScrubTicks() {
  const wrap = $('scrubTicks');
  wrap.innerHTML = '';
  const total = getTotalDuration();
  if (total <= 0 || state.videoTrack.length <= 1) return;
  let cursor = 0;
  for (let i = 0; i < state.videoTrack.length - 1; i++) {
    cursor += getClipEffectiveDuration(state.videoTrack[i]);
    const pct = (cursor / total) * 100;
    const tick = document.createElement('div');
    tick.className = 'scrub-tick';
    tick.style.left = `${pct}%`;
    wrap.appendChild(tick);
  }
}

function renderTimeline() {
  const vLane = $('videoTrackLane'), aLane = $('audioTrackLane'), tLane = $('textTrackLane');
  if (!state.videoTrack.length) {
    vLane.innerHTML = '<div class="track-empty-msg">Clips appear here automatically after extraction</div>';
  } else {
    vLane.innerHTML = '';
    state.videoTrack.forEach((clip, idx) => {
      const el = document.createElement('div');
      const isPlayingNow = activePlayingClipId === clip.id && state.isPlaying;
      el.className = `clip-block ${state.selectedVideoId === clip.id ? 'selected' : ''} ${isPlayingNow ? 'playing-now' : ''}`;
      el.dataset.clipId = clip.id;
      el.innerHTML = `
        <div class="clip-block-title" title="${escapeHtml(clip.name)}">${idx + 1}. ${escapeHtml(clip.name)}</div>
        <div class="clip-block-sub">
          <span>${getClipEffectiveDuration(clip).toFixed(1)}s · ${clip.transition}</span>
          <span class="clip-block-btns">
            <button class="clip-mini-btn" data-mv="-1" title="Move Left">${SVG_LEFT}</button>
            <button class="clip-mini-btn" data-mv="1" title="Move Right">${SVG_RIGHT}</button>
            <button class="clip-mini-btn" data-rm="1" title="Remove">${SVG_X}</button>
          </span>
        </div>
      `;
      el.addEventListener('click', (e) => {
        const mvBtn = e.target.closest('[data-mv]');
        if (mvBtn) {
          const targetIdx = idx + Number(mvBtn.dataset.mv);
          if (targetIdx >= 0 && targetIdx < state.videoTrack.length) {
            const [moved] = state.videoTrack.splice(idx, 1);
            state.videoTrack.splice(targetIdx, 0, moved);
            renderTimeline();
          }
          return;
        }
        const rmBtn = e.target.closest('[data-rm]');
        if (rmBtn) {
          state.videoTrack.splice(idx, 1);
          if (state.selectedVideoId === clip.id) state.selectedVideoId = null;
          disposeUnusedVideos();
          updateIdleOverlay();
          renderTimeline(); renderInspector(); return;
        }
        state.selectedVideoId = clip.id; state.selectedAudioId = null;
        renderTimeline(); renderInspector();
        seekTo(getClipStartTime(idx) + 0.02);
      });
      vLane.appendChild(el);
    });
  }
  if (!state.audioTrack.length) {
    aLane.innerHTML = '<div class="track-empty-msg">Audio tracks appear here automatically</div>';
  } else {
    aLane.innerHTML = '';
    state.audioTrack.forEach((tr, idx) => {
      const el = document.createElement('div');
      el.className = `clip-block audio-block ${state.selectedAudioId === tr.id ? 'selected' : ''}`;
      el.innerHTML = `
        <div class="clip-block-title">${escapeHtml(tr.name)}</div>
        <div class="clip-block-sub"><span>@${tr.offset.toFixed(1)}s · ${Math.round(tr.volume * 100)}%</span><button class="clip-mini-btn" data-rm="1">${SVG_X}</button></div>
      `;
      el.addEventListener('click', (e) => {
        if (e.target.closest('[data-rm]')) {
          state.audioTrack.splice(idx, 1);
          if (state.selectedAudioId === tr.id) state.selectedAudioId = null;
          updateIdleOverlay();
          renderTimeline(); renderInspector(); return;
        }
        state.selectedAudioId = tr.id; state.selectedVideoId = null;
        renderTimeline(); renderInspector();
      });
      aLane.appendChild(el);
    });
  }
  if (!state.textTrack.length) {
    tLane.innerHTML = '<div class="track-empty-msg">Post-production captions and titles</div>';
  } else {
    tLane.innerHTML = '';
    state.textTrack.forEach((tx, idx) => {
      const el = document.createElement('div');
      el.className = 'clip-block text-block';
      el.innerHTML = `
        <div class="clip-block-title">${escapeHtml(tx.content)}</div>
        <div class="clip-block-sub"><span>${tx.start}s–${tx.end}s (${tx.pos})</span><button class="clip-mini-btn" data-rm="1">${SVG_X}</button></div>
      `;
      el.querySelector('[data-rm]').addEventListener('click', () => {
        state.textTrack.splice(idx, 1); renderTimeline(); renderTextOverlayList(); renderCurrentFrame(state.currentTime, false);
      });
      tLane.appendChild(el);
    });
  }
  renderScrubTicks();
  updateStats();
}

function updatePlayingHighlight(clip) {
  const pill = $('nowPlayingPill');
  if (clip) {
    pill.classList.remove('hidden');
    pill.textContent = clip.name;
  } else {
    pill.classList.add('hidden');
  }
  document.querySelectorAll('#videoTrackLane .clip-block').forEach((node) => {
    node.classList.toggle('playing-now', Boolean(clip && node.dataset.clipId === clip.id && state.isPlaying));
  });
}

function updateStats() {
  const total = getTotalDuration();
  $('timelineSummaryBadge').textContent = `${state.videoTrack.length} clips · ${total.toFixed(1)}s`;
  $('timeCurrentDisplay').textContent = fmtClock(state.currentTime);
  $('timeTotalDisplay').textContent = fmtClock(total);
  const ratio = total > 0 ? Math.min(1, Math.max(0, state.currentTime / total)) : 0;
  const scrubber = $('timelineScrubber');
  scrubber.value = Math.round(ratio * 1000);
  scrubber.style.background = `linear-gradient(90deg, #0a84ff ${ratio * 100}%, rgba(255,255,255,0.18) ${ratio * 100}%)`;
}

function renderInspector() {
  const empty = $('clipInspectorEmpty'), vForm = $('videoInspectorForm'), aForm = $('audioInspectorForm');
  empty.classList.add('hidden'); vForm.classList.add('hidden'); aForm.classList.add('hidden');
  if (state.selectedVideoId) {
    const clip = state.videoTrack.find((c) => c.id === state.selectedVideoId);
    if (!clip) return empty.classList.remove('hidden');
    vForm.classList.remove('hidden');
    $('inspClipName').textContent = clip.name;
    $('inspTrimIn').value = clip.trimIn; $('inspTrimOut').value = clip.trimOut;
    $('inspSpeed').value = String(clip.speed); $('inspFit').value = clip.fit;
    $('inspVolume').value = clip.volume; $('inspVolLabel').textContent = `${Math.round(clip.volume * 100)}%`;
    $('inspTransition').value = clip.transition;
  } else if (state.selectedAudioId) {
    const tr = state.audioTrack.find((a) => a.id === state.selectedAudioId);
    if (!tr) return empty.classList.remove('hidden');
    aForm.classList.remove('hidden');
    $('inspAudioName').textContent = tr.name;
    $('inspAudioOffset').value = tr.offset; $('inspAudioVol').value = tr.volume;
    $('inspAudioVolLabel').textContent = `${Math.round(tr.volume * 100)}%`;
    $('inspAudioDuck').checked = tr.duck;
  } else {
    empty.classList.remove('hidden');
  }
}

function renderTextOverlayList() {
  const list = $('textOverlayList');
  list.innerHTML = '';
  state.textTrack.forEach((tx, idx) => {
    const row = document.createElement('div');
    row.className = 'text-item';
    row.innerHTML = `<span><strong>${escapeHtml(tx.content)}</strong> (${tx.start}s–${tx.end}s)</span><button class="btn btn-danger btn-xs">${SVG_X}</button>`;
    row.querySelector('button').addEventListener('click', () => {
      state.textTrack.splice(idx, 1); renderTextOverlayList(); renderTimeline(); renderCurrentFrame(state.currentTime, false);
    });
    list.appendChild(row);
  });
}

/* ==================== SEAMLESS ZERO-BLACK-FLASH RENDER ENGINE ==================== */
function setCanvasAspect(key) {
  const dim = ASPECTS[key] || ASPECTS['16:9'];
  state.aspect = key;
  canvas.width = dim.w; canvas.height = dim.h;
  lastFrameCanvas.width = dim.w; lastFrameCanvas.height = dim.h;
  hasValidLastFrame = false;
  renderCurrentFrame(state.currentTime, false);
}

function buildFilterString() {
  const g = state.grade;
  let extra = '';
  if (g.preset === 'tealorange') extra = ' sepia(12%) hue-rotate(-8deg)';
  if (g.preset === 'warmfilm') extra = ' sepia(18%)';
  if (g.preset === 'noir35') extra = ' sepia(10%)';
  return `brightness(${g.brightness}%) contrast(${g.contrast}%) saturate(${g.saturation}%)${extra}`;
}

function drawSourceTo(targetCtx, w, h, source, sw, sh, fit, alpha = 1) {
  const scale = fit === 'contain' ? Math.min(w / sw, h / sh) : Math.max(w / sw, h / sh);
  const dw = sw * scale, dh = sh * scale;
  targetCtx.save();
  targetCtx.globalAlpha = alpha;
  targetCtx.filter = buildFilterString();
  targetCtx.drawImage(source, (w - dw) / 2, (h - dh) / 2, dw, dh);
  targetCtx.restore();
}

function drawPostEffects(t) {
  const cw = canvas.width, ch = canvas.height;
  if (state.grade.vignette > 0) {
    const grad = ctx.createRadialGradient(cw / 2, ch / 2, Math.min(cw, ch) * 0.25, cw / 2, ch / 2, Math.max(cw, ch) * 0.72);
    grad.addColorStop(0, 'rgba(0,0,0,0)'); grad.addColorStop(1, `rgba(0,0,0,${state.grade.vignette / 100})`);
    ctx.fillStyle = grad; ctx.fillRect(0, 0, cw, ch);
  }
  if (state.grade.grain > 0) {
    ctx.save(); ctx.globalAlpha = state.grade.grain / 280;
    for (let i = 0; i < 45; i++) {
      ctx.fillStyle = i % 2 === 0 ? '#fff' : '#000';
      ctx.fillRect(Math.random() * cw, Math.random() * ch, 2, 2);
    }
    ctx.restore();
  }
  for (const tx of state.textTrack) {
    if (t >= tx.start && t <= tx.end) {
      ctx.save();
      const fontSize = Math.round(tx.size * (cw / 1280));
      ctx.font = `700 ${fontSize}px -apple-system, BlinkMacSystemFont, Inter, sans-serif`;
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      const y = tx.pos === 'top' ? ch * 0.12 : tx.pos === 'center' ? ch * 0.5 : ch * 0.87;
      const m = ctx.measureText(tx.content);
      if (tx.bg) {
        ctx.fillStyle = 'rgba(10, 12, 18, 0.72)';
        const bw = m.width + fontSize * 1.1, bh = fontSize * 1.7;
        ctx.beginPath(); ctx.roundRect(cw / 2 - bw / 2, y - bh / 2, bw, bh, 14); ctx.fill();
      }
      ctx.fillStyle = tx.color; ctx.fillText(tx.content, cw / 2, y);
      ctx.restore();
    }
  }
}

function getEffectiveVolume(clipVol) {
  return state.isMuted ? 0 : Math.min(1, clipVol * state.masterVolume);
}

function renderCurrentFrame(t, forceSeek = false) {
  const hit = getVideoClipAtTime(t);
  if (!hit) {
    pauseAllClipVideos([]);
    if (!hasValidLastFrame) {
      ctx.fillStyle = '#050609';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
    }
    updatePlayingHighlight(null);
    updateStats();
    return;
  }

  const { clip, index, localT, dur, sourceTime } = hit;
  const media = state.media.find((m) => m.id === clip.mediaId);
  const nextClip = state.videoTrack[index + 1] || null;
  const remain = dur - localT;
  const isCrossfading = clip.transition === 'crossfade' && nextClip && remain <= 0.5;
  const isFadingOut = clip.transition === 'fade' && remain <= 0.5;

  // Keep next clip warm when within 2s of cut
  if (nextClip && remain < 2.0) prewarmClip(nextClip);

  // Pause any videos not currently active (or crossfading)
  const keepActive = [clip.id];
  if (isCrossfading && nextClip) keepActive.push(nextClip.id);
  pauseAllClipVideos(keepActive);

  if (activePlayingClipId !== clip.id) {
    activePlayingClipId = clip.id;
    updatePlayingHighlight(clip);
    // Fresh clip entry: seek cleanly to exact sourceTime once
    if (clip.type === 'video') {
      const v = getOrCreateClipVideo(clip);
      if (v && Math.abs(v.currentTime - sourceTime) > 0.12) {
        try { v.currentTime = Math.min(sourceTime, Math.max(0, (media?.duration || 1) - 0.04)); } catch {}
      }
    }
  }

  let drewFresh = false;
  const drawClipVisual = (c, m, sTime, alpha, shouldPlay) => {
    if (!m) return false;
    if (m.type === 'image') {
      const img = imgCache.get(m.url);
      if (img) {
        drawSourceTo(ctx, canvas.width, canvas.height, img, img.naturalWidth, img.naturalHeight, c.fit, alpha);
        return true;
      }
      return false;
    }
    if (m.type === 'video') {
      const v = getOrCreateClipVideo(c);
      if (!v) return false;
      v.playbackRate = c.speed || 1;
      v.volume = getEffectiveVolume(c.volume);
      if (forceSeek || (!state.isPlaying && Math.abs(v.currentTime - sTime) > 0.06)) {
        try { v.currentTime = Math.min(sTime, Math.max(0, (m.duration || 1) - 0.04)); } catch {}
      } else if (shouldPlay) {
        if (Math.abs(v.currentTime - sTime) > 0.65) {
          try { v.currentTime = Math.min(sTime, Math.max(0, (m.duration || 1) - 0.04)); } catch {}
        }
        if (v.paused) {
          v.play().catch(() => {
            v.muted = true;
            v.play().catch(() => {});
          });
        }
      }
      if (v.readyState >= 2 && v.videoWidth > 0) {
        drawSourceTo(ctx, canvas.width, canvas.height, v, v.videoWidth, v.videoHeight, c.fit, alpha);
        return true;
      }
    }
    return false;
  };

  // Paint onto canvas WITHOUT flashing black if frame is still decoding
  if (isFadingOut) {
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    const alpha = Math.max(0, remain / 0.5);
    drewFresh = drawClipVisual(clip, media, sourceTime, alpha, state.isPlaying);
  } else if (isCrossfading && nextClip) {
    const blend = Math.min(1, Math.max(0, (0.5 - remain) / 0.5));
    const nextMedia = state.media.find((m) => m.id === nextClip.mediaId);
    const nextSourceTime = nextClip.trimIn + (0.5 - remain) * (nextClip.speed || 1);
    const okA = drawClipVisual(clip, media, sourceTime, 1, state.isPlaying);
    const okB = drawClipVisual(nextClip, nextMedia, nextSourceTime, blend, state.isPlaying);
    drewFresh = okA || okB;
  } else {
    // Only clear canvas if we know we have a ready frame, otherwise hold previous frame!
    const vReady = media?.type === 'image' || (media?.type === 'video' && (getOrCreateClipVideo(clip)?.readyState || 0) >= 2);
    if (vReady) {
      ctx.fillStyle = '#000';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      drewFresh = drawClipVisual(clip, media, sourceTime, 1, state.isPlaying);
    } else {
      // Trigger play/seek while preserving last valid frame on screen (ZERO BLACK FLASH!)
      drawClipVisual(clip, media, sourceTime, 1, state.isPlaying);
      if (hasValidLastFrame) ctx.drawImage(lastFrameCanvas, 0, 0);
    }
  }

  if (drewFresh) {
    lastFrameCtx.drawImage(canvas, 0, 0);
    hasValidLastFrame = true;
  }

  drawPostEffects(t);
  updateStats();
}

function syncAudioPlayback(t, playing) {
  const activeVideo = getVideoClipAtTime(t);
  const videoHasSound = activeVideo && activeVideo.clip.type === 'video' && activeVideo.clip.volume > 0.05;
  for (const tr of state.audioTrack) {
    const media = state.media.find((m) => m.id === tr.mediaId);
    if (!media) continue;
    let el = audioElements.get(tr.id);
    if (!el) { el = new Audio(media.url); el.crossOrigin = 'anonymous'; audioElements.set(tr.id, el); }
    const localT = t - tr.offset;
    el.volume = getEffectiveVolume(tr.volume * (tr.duck && videoHasSound ? 0.4 : 1.0));
    if (playing && localT >= 0 && localT < tr.duration) {
      if (Math.abs(el.currentTime - localT) > 0.45) {
        try { el.currentTime = localT; } catch {}
      }
      if (el.paused) el.play().catch(() => {});
    } else if (!el.paused) {
      el.pause();
    }
  }
}

function updatePlayIcons() {
  $('iconPlay').classList.toggle('hidden', state.isPlaying);
  $('iconPause').classList.toggle('hidden', !state.isPlaying);
}

function startPlayback() {
  if (!state.videoTrack.length && !state.audioTrack.length) return showToast('Import a ZIP or video clips first.');
  const total = getTotalDuration();
  if (state.currentTime >= total - 0.05) state.currentTime = 0;
  for (const vid of videoPool.values()) vid.muted = false;
  state.isPlaying = true;
  updatePlayIcons();
  lastTick = performance.now();
  const loop = (now) => {
    if (!state.isPlaying) return;
    const dt = Math.min((now - lastTick) / 1000, 0.08);
    lastTick = now;
    state.currentTime += dt;
    const tot = getTotalDuration();
    if (state.currentTime >= tot) {
      if (state.isLooping && !state.isRendering) {
        state.currentTime = 0;
        activePlayingClipId = null;
      } else {
        state.currentTime = tot;
        stopPlayback(false);
        renderCurrentFrame(state.currentTime, false);
        return;
      }
    }
    syncAudioPlayback(state.currentTime, true);
    renderCurrentFrame(state.currentTime, false);
    rafId = requestAnimationFrame(loop);
  };
  rafId = requestAnimationFrame(loop);
}

function stopPlayback(reset = false) {
  state.isPlaying = false;
  cancelAnimationFrame(rafId);
  updatePlayIcons();
  pauseAllClipVideos([]);
  for (const el of audioElements.values()) el.pause();
  if (reset) {
    state.currentTime = 0;
    activePlayingClipId = null;
    renderCurrentFrame(0, true);
  } else {
    updatePlayingHighlight(getVideoClipAtTime(state.currentTime)?.clip || null);
  }
}

function seekTo(targetSec) {
  const total = getTotalDuration();
  state.currentTime = Math.max(0, Math.min(total, targetSec));
  activePlayingClipId = null;
  renderCurrentFrame(state.currentTime, true);
  if (state.isPlaying) syncAudioPlayback(state.currentTime, true);
}

function jumpClip(delta) {
  if (!state.videoTrack.length) return;
  const hit = getVideoClipAtTime(state.currentTime);
  const currentIdx = hit ? hit.index : 0;
  const nextIdx = Math.max(0, Math.min(state.videoTrack.length - 1, currentIdx + delta));
  seekTo(getClipStartTime(nextIdx) + 0.02);
}

/* ==================== FINAL VIDEO EXPORTER ==================== */
function ensureAudioMixGraph() {
  if (!sharedAudioCtx) {
    sharedAudioCtx = new (window.AudioContext || window.webkitAudioContext)();
    sharedAudioDest = sharedAudioCtx.createMediaStreamDestination();
  }
  for (const clip of state.videoTrack) {
    if (clip.type !== 'video') continue;
    const vid = getOrCreateClipVideo(clip);
    if (!vid) continue;
    try {
      if (!vid._mediaSourceNode) {
        vid._mediaSourceNode = sharedAudioCtx.createMediaElementSource(vid);
        vid._mediaSourceNode.connect(sharedAudioDest);
        vid._mediaSourceNode.connect(sharedAudioCtx.destination);
      }
    } catch (e) { console.warn('Video audio connect fallback:', e); }
  }
  for (const tr of state.audioTrack) {
    const media = state.media.find((m) => m.id === tr.mediaId);
    if (!media) continue;
    let el = audioElements.get(tr.id);
    if (!el) { el = new Audio(media.url); el.crossOrigin = 'anonymous'; audioElements.set(tr.id, el); }
    try {
      if (!el._mediaSourceNode) {
        el._mediaSourceNode = sharedAudioCtx.createMediaElementSource(el);
        el._mediaSourceNode.connect(sharedAudioDest);
        el._mediaSourceNode.connect(sharedAudioCtx.destination);
      }
    } catch (e) { console.warn('Audio track connect fallback:', e); }
  }
}

async function renderFinalVideo() {
  const total = getTotalDuration();
  if (total <= 0) return showToast('Import a ZIP or clips before exporting.');
  stopPlayback(true);
  state.isRendering = true; state.cancelRenderFlag = false;
  const overlay = $('renderOverlay'), fill = $('renderProgressFill'), pct = $('renderPctText'), status = $('renderStatusText');
  overlay.classList.remove('hidden');

  // Prewarm all clips at trimIn
  for (const c of state.videoTrack) prewarmClip(c);
  ensureAudioMixGraph();
  if (sharedAudioCtx.state === 'suspended') await sharedAudioCtx.resume();

  const canvasStream = canvas.captureStream(30);
  const combinedStream = new MediaStream([...canvasStream.getVideoTracks(), ...sharedAudioDest.stream.getAudioTracks()]);
  const mimeCandidates = ['video/mp4;codecs=avc1.42E01E,mp4a.40.2', 'video/mp4', 'video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm'];
  const chosenMime = mimeCandidates.find((m) => MediaRecorder.isTypeSupported(m)) || 'video/webm';
  const ext = chosenMime.includes('mp4') ? 'mp4' : 'webm';
  status.textContent = `Exporting ${canvas.width}×${canvas.height} (${ext.toUpperCase()}) · ${fmtClock(total)}…`;

  const chunks = [];
  const recorder = new MediaRecorder(combinedStream, { mimeType: chosenMime, videoBitsPerSecond: 6_500_000 });
  recorder.ondataavailable = (e) => { if (e.data && e.data.size > 0) chunks.push(e.data); };
  const donePromise = new Promise((resolve) => { recorder.onstop = () => resolve(); });

  recorder.start(250);
  state.currentTime = 0; activePlayingClipId = null; state.isPlaying = true;
  let prev = performance.now();
  await new Promise((resolve) => {
    const step = (now) => {
      if (state.cancelRenderFlag) return resolve();
      const dt = Math.min((now - prev) / 1000, 0.06); prev = now;
      state.currentTime += dt;
      const p = Math.min(100, Math.round((state.currentTime / total) * 100));
      fill.style.width = `${p}%`; pct.textContent = `${p}%`;
      if (state.currentTime >= total) return resolve();
      syncAudioPlayback(state.currentTime, true);
      renderCurrentFrame(state.currentTime, false);
      requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  });

  stopPlayback(false); recorder.stop(); await donePromise;
  overlay.classList.add('hidden'); state.isRendering = false;
  if (!state.cancelRenderFlag && chunks.length) {
    const outBlob = new Blob(chunks, { type: chosenMime });
    const titleSlug = ($('flowTitle').value || 'FINAL_VIDEO').replace(/[^a-z0-9_-]/gi, '_');
    downloadBlob(outBlob, `${titleSlug}_FINAL.${ext}`);
    showToast(`Exported complete video (${fmtSize(outBlob.size)})!`);
  } else {
    showToast('Export canceled.');
  }
}

function exportFFmpegScript() {
  if (!state.videoTrack.length) return showToast('Import a ZIP or clips first.');
  const lines = ['#!/usr/bin/env bash', '# FlowCut Studio — Lossless FFmpeg Assembly & -14 LUFS Master Script', 'set -euo pipefail', '', 'cat > concat_list.txt << "EOF"'];
  state.videoTrack.forEach((c) => lines.push(`file '${c.name.replace(/'/g, "'\\''")}'`));
  lines.push('EOF', '');
  const cVal = (state.grade.contrast / 100).toFixed(2), sVal = (state.grade.saturation / 100).toFixed(2);
  lines.push(`ffmpeg -y -f concat -safe 0 -i concat_list.txt -vf "eq=contrast=${cVal}:saturation=${sVal}" -c:v libx264 -crf 18 -pix_fmt yuv420p -c:a aac -b:a 192k stitched_graded.mp4`);
  if (state.audioTrack.length) {
    const aName = state.audioTrack[0].name;
    lines.push(`ffmpeg -y -i stitched_graded.mp4 -i "${aName}" -filter_complex "[0:a]aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo,asplit=2[sc][vox];[1:a]aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo,apad[music];[music][sc]sidechaincompress=threshold=0.03:ratio=8:attack=20:release=500:makeup=1[duck];[duck][vox]amix=inputs=2:normalize=0:duration=first[mixed];[mixed]loudnorm=I=-14:TP=-1.5:LRA=11[a]" -map 0:v -map "[a]" -c:v copy -c:a aac -b:a 192k -shortest FINAL_MASTER.mp4`);
  } else {
    lines.push('ffmpeg -y -i stitched_graded.mp4 -af "loudnorm=I=-14:TP=-1.5:LRA=11" -c:v copy -c:a aac -b:a 192k FINAL_MASTER.mp4');
  }
  downloadBlob(new Blob([lines.join('\n')], { type: 'text/x-shellscript' }), 'master_render.sh');
  showToast('Downloaded FFmpeg master_render.sh script.');
}

function grabCurrentFramePng(label = 'flow_frame') {
  canvas.toBlob((blob) => {
    if (!blob) return showToast('Canvas is empty.');
    downloadBlob(blob, `${label}_${Math.round(state.currentTime * 100)}.png`);
    showToast('Saved PNG frame for Google Flow.');
  }, 'image/png');
}

/* ==================== GOOGLE FLOW STUDIO CONSOLE ==================== */
function compileFlowPrompt() {
  const cam = $('flowCameraPreset').value, anchor = $('flowAnchor').value.trim(), theme = $('flowTheme').value.trim();
  const size = $('shotSize').value, move = $('shotCamera').value, action = $('shotAction').value.trim();
  const dialogue = $('shotDialogue').value.trim(), sfx = $('shotSfx').value.trim(), dur = Number($('shotDuration').value);
  const words = dialogue ? dialogue.split(/\s+/).filter(Boolean).length : 0;
  const maxWords = dur <= 6 ? 14 : 22;
  const meter = $('dialogueMeter');
  meter.textContent = `${words} / ${maxWords} words`;
  meter.classList.toggle('warn', words > maxWords);
  const compiled = [
    `${size}. ${cam}.`, anchor, action, theme + '.', move,
    dialogue ? `${dialogue} (no subtitles).` : '', sfx,
    'Sound: No score. Production audio only. No background music; only room tone and ambient sound.',
    'Faces clear and undistorted, two properly formed hands per person. No mirror reflections, no on-screen text, no subtitles, no logos, no watermarks.',
  ].filter(Boolean).join(' ');
  $('compiledPrompt').value = compiled;
  const foundBanned = BANNED_FLOW_WORDS.filter((w) => new RegExp(`\\b${w}\\b`, 'i').test(compiled.toLowerCase()));
  const linter = $('promptLinter');
  if (foundBanned.length) {
    linter.classList.remove('hidden');
    linter.textContent = `Flow Guardrail Warning: Remove vague buzzwords (${foundBanned.join(', ')}) — rely on camera/lens and physical textures.`;
  } else { linter.classList.add('hidden'); }
  updateFlowCredits();
}

function updateFlowCredits() {
  const model = $('flowModel').value, shots = state.flowShots;
  const totalSec = shots.reduce((s, x) => s + x.duration, 0);
  let passCredits = 0;
  if (model === 'omni-360') passCredits = totalSec * 1;
  else if (model === 'omni-720') passCredits = totalSec * 3;
  else if (model === 'veo-lite') passCredits = shots.length * 10;
  else if (model === 'veo-ultra') passCredits = shots.length * 5;
  $('flowCreditStats').textContent = `${shots.length} shots · ${totalSec}s total · ${passCredits} cr (1 pass) · ~${Math.round(passCredits * 2.5)} cr (2.5× takes)`;
}

function renderFlowShotList() {
  const list = $('flowShotList');
  if (!state.flowShots.length) {
    list.innerHTML = '<div class="empty-state">No shots added yet. Configure a shot above and click "Add Shot".</div>';
    updateFlowCredits(); return;
  }
  list.innerHTML = '';
  state.flowShots.forEach((shot, i) => {
    const card = document.createElement('div');
    card.className = 'shot-card';
    card.innerHTML = `
      <div class="shot-card-top">
        <span class="shot-card-title">SHOT ${String(i + 1).padStart(2, '0')} · ${shot.size} · ${shot.duration}s · ${shot.mode}</span>
        <div class="timeline-actions"><button class="btn btn-secondary btn-xs" data-copy="1">Copy</button><button class="btn btn-danger btn-xs" data-del="1">${SVG_X}</button></div>
      </div>
      <div class="shot-card-prompt">${escapeHtml(shot.prompt)}</div>
    `;
    card.querySelector('[data-copy]').addEventListener('click', () => { navigator.clipboard.writeText(shot.prompt); showToast(`Copied Shot ${i + 1}.`); });
    card.querySelector('[data-del]').addEventListener('click', () => { state.flowShots.splice(i, 1); renderFlowShotList(); });
    list.appendChild(card);
  });
  updateFlowCredits();
}

async function aiPolishShotPrompt() {
  const key = $('geminiApiKey').value.trim();
  if (!key) return showToast('Enter your Gemini API key first.');
  localStorage.setItem('flowcut_gemini_key', key);
  showToast('Polishing prompt with Gemini…');
  try {
    const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${encodeURIComponent(key)}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ contents: [{ parts: [{ text: `Rewrite this Google Flow video prompt into one tight 55-80 word paragraph following strict film grammar (Shot size + Real Camera/Lens + @Handles + Locked Anchor + 2 physical imperfections + 1 action + 1 camera move + exact dialogue/SFX + no banned buzzwords). Return ONLY the polished prompt:\n\n${$('compiledPrompt').value}` }] }] })
    });
    const data = await res.json();
    const out = data?.candidates?.[0]?.content?.parts?.[0]?.text?.trim();
    if (out) { $('compiledPrompt').value = out; showToast('Prompt polished.'); }
    else showToast('Gemini returned an empty response.');
  } catch (err) { showToast(`Gemini error: ${err.message}`); }
}

/* ==================== INIT & EVENTS ==================== */
function init() {
  const savedKey = localStorage.getItem('flowcut_gemini_key');
  if (savedKey) $('geminiApiKey').value = savedKey;

  document.querySelectorAll('.tab-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.tab-btn').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      $('tab-editor').classList.toggle('hidden', btn.dataset.tab !== 'editor');
      $('tab-flow').classList.toggle('hidden', btn.dataset.tab !== 'flow');
    });
  });

  document.querySelectorAll('.subtab').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.subtab').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      ['clip', 'grade', 'text'].forEach((k) => $(`subtab-${k}`).classList.toggle('hidden', k !== btn.dataset.subtab));
    });
  });

  const dz = $('dropzone'), fi = $('fileInput');
  $('btnBrowseFiles').addEventListener('click', (e) => { e.stopPropagation(); fi.click(); });
  $('btnStageImport').addEventListener('click', (e) => { e.stopPropagation(); fi.click(); });
  dz.addEventListener('click', () => fi.click());
  dz.addEventListener('dragover', (e) => { e.preventDefault(); dz.classList.add('dragover'); });
  dz.addEventListener('dragleave', () => dz.classList.remove('dragover'));
  dz.addEventListener('drop', (e) => { e.preventDefault(); dz.classList.remove('dragover'); if (e.dataTransfer.files.length) handleFiles(e.dataTransfer.files); });
  fi.addEventListener('change', (e) => { if (e.target.files.length) handleFiles(e.target.files); fi.value = ''; });

  // Also allow dropping ZIP directly onto the cinema monitor!
  const stage = $('canvasStage');
  stage.addEventListener('dragover', (e) => e.preventDefault());
  stage.addEventListener('drop', (e) => { e.preventDefault(); if (e.dataTransfer.files.length) handleFiles(e.dataTransfer.files); });
  canvas.addEventListener('click', () => {
    if (state.videoTrack.length) state.isPlaying ? stopPlayback(false) : startPlayback();
  });

  document.querySelectorAll('#mediaFilters .pill').forEach((pill) => {
    pill.addEventListener('click', () => {
      document.querySelectorAll('#mediaFilters .pill').forEach((p) => p.classList.remove('active'));
      pill.classList.add('active'); state.filter = pill.dataset.filter; renderMediaBin();
    });
  });

  $('btnAutoBuild').addEventListener('click', () => autoBuildTimeline(true));
  $('btnSplitZip').addEventListener('click', splitIntoSmallZips);
  $('btnClearTimeline').addEventListener('click', () => {
    stopPlayback(true); state.videoTrack = []; state.audioTrack = []; state.textTrack = [];
    state.selectedVideoId = null; state.selectedAudioId = null;
    disposeUnusedVideos(); hasValidLastFrame = false; updateIdleOverlay();
    renderTimeline(); renderInspector(); renderTextOverlayList(); renderCurrentFrame(0, false);
  });

  // Apple Media Player HUD controls
  $('aspectSelect').addEventListener('change', (e) => setCanvasAspect(e.target.value));
  $('btnPlayPause').addEventListener('click', () => (state.isPlaying ? stopPlayback(false) : startPlayback()));
  $('btnPrevClip').addEventListener('click', () => jumpClip(-1));
  $('btnNextClip').addEventListener('click', () => jumpClip(1));
  $('btnSkipBack').addEventListener('click', () => seekTo(state.currentTime - 5));
  $('btnSkipFwd').addEventListener('click', () => seekTo(state.currentTime + 5));
  $('btnLoop').addEventListener('click', () => {
    state.isLooping = !state.isLooping;
    $('btnLoop').classList.toggle('active', state.isLooping);
    showToast(state.isLooping ? 'Loop enabled' : 'Loop disabled');
  });
  $('btnMute').addEventListener('click', () => {
    state.isMuted = !state.isMuted;
    $('iconVolOn').classList.toggle('hidden', state.isMuted);
    $('iconVolOff').classList.toggle('hidden', !state.isMuted);
  });
  $('masterVolume').addEventListener('input', (e) => {
    state.masterVolume = Number(e.target.value);
    if (state.masterVolume > 0 && state.isMuted) {
      state.isMuted = false;
      $('iconVolOn').classList.remove('hidden');
      $('iconVolOff').classList.add('hidden');
    }
  });
  $('btnFullscreen').addEventListener('click', () => {
    const el = $('monitorContainer');
    if (!document.fullscreenElement) el.requestFullscreen?.().catch(() => {});
    else document.exitFullscreen?.();
  });
  $('timelineScrubber').addEventListener('input', (e) => {
    seekTo((Number(e.target.value) / 1000) * getTotalDuration());
  });

  $('btnGrabFrame').addEventListener('click', () => grabCurrentFramePng('flow_frame'));
  $('btnRenderFinal').addEventListener('click', renderFinalVideo);
  $('btnCancelRender').addEventListener('click', () => { state.cancelRenderFlag = true; });
  $('btnExportFFmpeg').addEventListener('click', exportFFmpegScript);

  window.addEventListener('keydown', (e) => {
    if (['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement.tagName)) return;
    if (e.code === 'Space') { e.preventDefault(); state.isPlaying ? stopPlayback(false) : startPlayback(); }
    if (e.code === 'ArrowLeft') { e.preventDefault(); seekTo(state.currentTime - 5); }
    if (e.code === 'ArrowRight') { e.preventDefault(); seekTo(state.currentTime + 5); }
  });

  // Inspector bindings
  const updateSelectedVideo = () => {
    const c = state.videoTrack.find((x) => x.id === state.selectedVideoId);
    if (!c) return;
    c.trimIn = Math.max(0, Number($('inspTrimIn').value) || 0);
    c.trimOut = Math.max(c.trimIn + 0.1, Number($('inspTrimOut').value) || c.trimIn + 1);
    c.speed = Number($('inspSpeed').value) || 1; c.fit = $('inspFit').value;
    c.volume = Number($('inspVolume').value); $('inspVolLabel').textContent = `${Math.round(c.volume * 100)}%`;
    c.transition = $('inspTransition').value;
    renderTimeline(); renderCurrentFrame(state.currentTime, false);
  };
  ['inspTrimIn', 'inspTrimOut', 'inspSpeed', 'inspFit', 'inspVolume', 'inspTransition'].forEach((id) => $(id).addEventListener('input', updateSelectedVideo));
  $('btnDeleteSelectedClip').addEventListener('click', () => {
    state.videoTrack = state.videoTrack.filter((c) => c.id !== state.selectedVideoId);
    state.selectedVideoId = null; disposeUnusedVideos(); updateIdleOverlay();
    renderTimeline(); renderInspector(); renderCurrentFrame(state.currentTime, false);
  });
  $('btnGrabClipLastFrame').addEventListener('click', () => {
    const idx = state.videoTrack.findIndex((c) => c.id === state.selectedVideoId);
    if (idx < 0) return;
    const dur = getClipEffectiveDuration(state.videoTrack[idx]);
    seekTo(getClipStartTime(idx) + Math.max(0, dur - 0.08));
    setTimeout(() => grabCurrentFramePng('flow_last_frame'), 250);
  });

  const updateSelectedAudio = () => {
    const tr = state.audioTrack.find((x) => x.id === state.selectedAudioId);
    if (!tr) return;
    tr.offset = Math.max(0, Number($('inspAudioOffset').value) || 0);
    tr.volume = Number($('inspAudioVol').value); $('inspAudioVolLabel').textContent = `${Math.round(tr.volume * 100)}%`;
    tr.duck = $('inspAudioDuck').checked; renderTimeline();
  };
  ['inspAudioOffset', 'inspAudioVol', 'inspAudioDuck'].forEach((id) => $(id).addEventListener('input', updateSelectedAudio));
  $('btnDeleteSelectedAudio').addEventListener('click', () => {
    state.audioTrack = state.audioTrack.filter((a) => a.id !== state.selectedAudioId);
    state.selectedAudioId = null; updateIdleOverlay(); renderTimeline(); renderInspector();
  });

  const syncGradeUI = () => {
    $('gradeBrightness').value = state.grade.brightness; $('valBrightness').textContent = `${state.grade.brightness}%`;
    $('gradeContrast').value = state.grade.contrast; $('valContrast').textContent = `${state.grade.contrast}%`;
    $('gradeSaturation').value = state.grade.saturation; $('valSaturation').textContent = `${state.grade.saturation}%`;
    $('gradeVignette').value = state.grade.vignette; $('valVignette').textContent = `${state.grade.vignette}%`;
    $('gradeGrain').value = state.grade.grain; $('valGrain').textContent = `${state.grade.grain}%`;
    renderCurrentFrame(state.currentTime, false);
  };
  $('gradePreset').addEventListener('change', (e) => { state.grade = { preset: e.target.value, ...(GRADE_PRESETS[e.target.value] || GRADE_PRESETS.neutral) }; syncGradeUI(); });
  ['Brightness', 'Contrast', 'Saturation', 'Vignette', 'Grain'].forEach((k) => $(`grade${k}`).addEventListener('input', (e) => { state.grade[k.toLowerCase()] = Number(e.target.value); syncGradeUI(); }));
  $('btnResetGrade').addEventListener('click', () => { $('gradePreset').value = 'neutral'; state.grade = { preset: 'neutral', ...GRADE_PRESETS.neutral }; syncGradeUI(); });

  $('btnAddTitle').addEventListener('click', () => {
    document.querySelector('[data-subtab="text"]').click();
    $('textInputStart').value = Number(state.currentTime.toFixed(1));
    $('textInputEnd').value = Number((state.currentTime + 4).toFixed(1));
    $('textInputContent').focus();
  });
  $('btnSaveTextOverlay').addEventListener('click', () => {
    const content = $('textInputContent').value.trim();
    if (!content) return showToast('Enter text for the overlay.');
    state.textTrack.push({
      id: uid(), content, start: Number($('textInputStart').value) || 0, end: Number($('textInputEnd').value) || 4,
      pos: $('textInputPos').value, size: Number($('textInputSize').value) || 42, color: $('textInputColor').value, bg: $('textInputBg').checked,
    });
    $('textInputContent').value = ''; renderTimeline(); renderTextOverlayList(); renderCurrentFrame(state.currentTime, false);
  });

  ['flowTitle', 'flowModel', 'flowCameraPreset', 'flowHandles', 'flowAnchor', 'flowTheme', 'shotSize', 'shotDuration', 'shotMode', 'shotCamera', 'shotAction', 'shotDialogue', 'shotSfx']
    .forEach((id) => $(id).addEventListener('input', compileFlowPrompt));
  $('btnCopyPrompt').addEventListener('click', () => { navigator.clipboard.writeText($('compiledPrompt').value); showToast('Copied Google Flow prompt.'); });
  $('btnAiPolishPrompt').addEventListener('click', aiPolishShotPrompt);
  $('btnAddShotToList').addEventListener('click', () => {
    state.flowShots.push({ id: uid(), size: $('shotSize').value, duration: Number($('shotDuration').value), mode: $('shotMode').value, prompt: $('compiledPrompt').value });
    renderFlowShotList(); showToast(`Added Shot ${state.flowShots.length}.`);
  });
  $('btnExportFlowJson').addEventListener('click', () => {
    const payload = { title: $('flowTitle').value, model: $('flowModel').value, cameraPreset: $('flowCameraPreset').value, handles: $('flowHandles').value, anchor: $('flowAnchor').value, theme: $('flowTheme').value, shots: state.flowShots };
    downloadBlob(new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' }), `${$('flowTitle').value || 'flow_project'}.json`);
  });
  $('btnImportFlowJson').addEventListener('click', () => $('flowJsonInput').click());
  $('flowJsonInput').addEventListener('change', async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    try {
      const data = JSON.parse(await file.text());
      if (data.title) $('flowTitle').value = data.title;
      if (data.model) $('flowModel').value = data.model;
      if (data.handles) $('flowHandles').value = data.handles;
      if (data.anchor) $('flowAnchor').value = data.anchor;
      if (data.theme) $('flowTheme').value = data.theme;
      if (Array.isArray(data.shots)) state.flowShots = data.shots;
      compileFlowPrompt(); renderFlowShotList(); showToast('Imported Google Flow project JSON.');
    } catch { showToast('Invalid JSON file.'); }
  });

  compileFlowPrompt(); renderFlowShotList(); renderCurrentFrame(0, false);
}
init();