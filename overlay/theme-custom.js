/*
 * Claude Studio — Theme Studio (custom themes).
 * Open with 🎨 on the mascot panel, Ctrl+Shift+Y, or menu Studio → Theme Studio.
 *
 *   - presets (Sakura, Cyberpunk, Ocean, ...) and a fully editable "custom" theme
 *   - background: gradient colours, your own photo, an animated GIF/WebP/APNG or a looping video
 *     (stored in IndexedDB, never sent anywhere), plus motion effects (Ken Burns, drift, breathe, parallax)
 *   - glass tint / opacity / blur, accent colour, readability veil, particle effects
 *   - free-form custom CSS (applies on top of any theme, Starry Night included)
 *   - export / import as JSON via the clipboard
 *
 * Still photos are decoded with createImageBitmap and painted on a <canvas>. Animated images and videos
 * play from blob: URLs, which claude.ai's CSP allows (img-src / media-src 'blob:').
 */
(() => {
  'use strict';
  const CS = window.ClaudeStudio;
  if (!CS || CS.__themeStudio) return;
  CS.__themeStudio = true;

  const html = document.documentElement;
  const KEY = 'claudeStudio.customTheme';
  const CSS_KEY = 'claudeStudio.customCss';
  const MAX_IMG = 2560; // longest side kept for still background images
  const MAX_VIDEO_MB = 200;
  const MAX_ANIM_MB = 60;
  const PARTICLE_COUNT = 28;

  /* ================================================================ *
   * Presets
   * ================================================================ */
  const PRESETS = {
    sakura: {
      name: 'Sakura', c1: '#2a1230', c2: '#c76b8f', angle: 160,
      tint: '#2a1430', alpha: 0.45, accent: '#ff9ec7', blur: 16, veil: 0.2, fx: 'petals',
    },
    cyber: {
      name: 'Cyberpunk', c1: '#0a0618', c2: '#3b0d5c', angle: 135,
      tint: '#0d0a24', alpha: 0.55, accent: '#00e5ff', blur: 14, veil: 0.15, fx: 'rain',
    },
    ocean: {
      name: 'Đại dương', c1: '#021b2e', c2: '#0b7a8f', angle: 180,
      tint: '#04223a', alpha: 0.45, accent: '#5ee6d0', blur: 18, veil: 0.15, fx: 'bubbles',
    },
    forest: {
      name: 'Rừng đêm', c1: '#07160f', c2: '#2d5a32', angle: 170,
      tint: '#0b1f14', alpha: 0.5, accent: '#9be37a', blur: 16, veil: 0.2, fx: 'fireflies',
    },
    sunset: {
      name: 'Hoàng hôn', c1: '#1b1036', c2: '#e8784a', angle: 180,
      tint: '#1e1030', alpha: 0.45, accent: '#ffb36b', blur: 16, veil: 0.3, fx: 'none',
    },
    winter: {
      name: 'Mùa đông', c1: '#0e1a2b', c2: '#5a7fa8', angle: 180,
      tint: '#13233a', alpha: 0.45, accent: '#cfe8ff', blur: 18, veil: 0.2, fx: 'snow',
    },
    galaxy: {
      name: 'Thiên hà', c1: '#05030f', c2: '#2a1a5e', angle: 210,
      tint: '#0c0820', alpha: 0.5, accent: '#b69cff', blur: 16, veil: 0.1, fx: 'stars',
    },
    mono: {
      name: 'Tối giản', c1: '#111214', c2: '#1d1f24', angle: 180,
      tint: '#1a1b1f', alpha: 0.85, accent: '#d0d0d0', blur: 0, veil: 0, fx: 'none',
    },
  };
  const FX = {
    none: 'Không',
    petals: 'Hoa anh đào rơi',
    snow: 'Tuyết rơi',
    rain: 'Mưa neon',
    bubbles: 'Bong bóng',
    fireflies: 'Đom đóm',
    stars: 'Sao lấp lánh',
  };
  const MOTION = {
    none: 'Đứng yên',
    kenburns: 'Zoom chậm (Ken Burns)',
    drift: 'Trôi ngang',
    breathe: 'Thở (phóng to/thu nhỏ)',
    parallax: 'Lệch theo chuột',
  };
  const DEFAULT = {
    preset: 'sakura', ...PRESETS.sakura,
    hasImage: false, mediaType: 'image', imgDim: 0, motion: 'none', motionSpeed: 1,
  };
  delete DEFAULT.name;

  /* ================================================================ *
   * Storage
   * ================================================================ */
  function load() {
    try {
      const v = JSON.parse(localStorage.getItem(KEY));
      if (v && typeof v === 'object') return { ...DEFAULT, ...v };
    } catch {}
    return { ...DEFAULT };
  }
  let cfg = load();
  let customCss = (() => { try { return localStorage.getItem(CSS_KEY) || ''; } catch { return ''; } })();
  const save = () => { try { localStorage.setItem(KEY, JSON.stringify(cfg)); } catch {} };
  const saveCss = () => { try { localStorage.setItem(CSS_KEY, customCss); } catch {} };

  // Background image lives in IndexedDB (localStorage is small and shared with claude.ai itself).
  const DB = 'claude-studio';
  const STORE = 'assets';
  function idb(mode, fn) {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(DB, 1);
      req.onupgradeneeded = () => req.result.createObjectStore(STORE);
      req.onerror = () => reject(req.error);
      req.onsuccess = () => {
        const tx = req.result.transaction(STORE, mode);
        const r = fn(tx.objectStore(STORE));
        tx.oncomplete = () => { req.result.close(); resolve(r && r.result); };
        tx.onerror = () => { req.result.close(); reject(tx.error); };
      };
    });
  }
  const imgPut = (blob) => idb('readwrite', (s) => s.put(blob, 'bg-image'));
  const imgGet = () => idb('readonly', (s) => s.get('bg-image'));
  const imgDel = () => idb('readwrite', (s) => s.delete('bg-image'));

  /* ================================================================ *
   * Colour helpers
   * ================================================================ */
  function hexRgb(hex) {
    const m = /^#?([0-9a-f]{6})$/i.exec(String(hex || '').trim());
    const n = m ? parseInt(m[1], 16) : 0x888888;
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }
  const rgba = (hex, a) => `rgba(${hexRgb(hex).join(', ')}, ${a})`;
  const clamp = (v, a, b) => Math.min(b, Math.max(a, Number(v)));

  /* ================================================================ *
   * Backdrop: stage (gradient + photo canvas / animated <img> / <video>, with motion) + particles + veil
   * ================================================================ */
  const backdrop = document.createElement('div');
  backdrop.id = 'cs-ct-backdrop';
  const stage = document.createElement('div');
  stage.className = 'cs-ct-stage';
  const canvas = document.createElement('canvas');
  canvas.className = 'cs-ct-img';
  const animImg = document.createElement('img');
  animImg.className = 'cs-ct-anim';
  animImg.alt = '';
  animImg.draggable = false;
  const video = document.createElement('video');
  video.className = 'cs-ct-video';
  video.muted = true;
  video.loop = true;
  video.autoplay = true;
  video.playsInline = true;
  video.setAttribute('muted', '');
  video.setAttribute('playsinline', '');
  stage.append(canvas, animImg, video);
  const fxLayer = document.createElement('div');
  fxLayer.className = 'cs-ct-fx';
  const veil = document.createElement('div');
  veil.className = 'cs-ct-veil';
  backdrop.append(stage, fxLayer, veil);
  canvas.hidden = animImg.hidden = video.hidden = true;

  let bitmap = null;
  let mediaUrl = null;
  let mediaKind = null; // null | 'image' | 'animated' | 'video'

  function paintImage() {
    if (mediaKind !== 'image' || !bitmap) return;
    const ctx = canvas.getContext('2d');
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = Math.round(window.innerWidth * dpr);
    canvas.height = Math.round(window.innerHeight * dpr);
    // object-fit: cover
    const s = Math.max(canvas.width / bitmap.width, canvas.height / bitmap.height);
    const w = bitmap.width * s, h = bitmap.height * s;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(bitmap, (canvas.width - w) / 2, (canvas.height - h) / 2, w, h);
  }
  let resizeT = 0;
  window.addEventListener('resize', () => {
    clearTimeout(resizeT);
    resizeT = setTimeout(paintImage, 200);
  });

  async function setMedia(kind, blob) {
    if (mediaUrl) { URL.revokeObjectURL(mediaUrl); mediaUrl = null; }
    video.pause();
    video.removeAttribute('src');
    animImg.removeAttribute('src');
    bitmap = null;
    mediaKind = blob ? kind : null;
    if (mediaKind === 'image') {
      bitmap = await createImageBitmap(blob);
    } else if (mediaKind === 'animated') {
      mediaUrl = URL.createObjectURL(blob);
      animImg.src = mediaUrl;
    } else if (mediaKind === 'video') {
      mediaUrl = URL.createObjectURL(blob);
      video.src = mediaUrl;
    }
    canvas.hidden = mediaKind !== 'image';
    animImg.hidden = mediaKind !== 'animated';
    video.hidden = mediaKind !== 'video';
    if (mediaKind) backdrop.dataset.media = mediaKind;
    else delete backdrop.dataset.media;
  }
  const clearMedia = () => setMedia(null, null);

  function playVideo() {
    const on = CS.getTheme && CS.getTheme() === 'custom';
    if (mediaKind === 'video' && on && !document.hidden) video.play().catch(() => {});
    else video.pause();
  }
  document.addEventListener('visibilitychange', playVideo);

  async function loadStoredMedia() {
    if (!cfg.hasImage) { await clearMedia(); return; }
    try {
      const blob = await imgGet();
      await setMedia(cfg.mediaType || 'image', blob || null);
    } catch (e) {
      console.info('[ClaudeStudio] theme background unavailable:', e && e.message);
      await clearMedia();
    }
    if (!mediaKind) { cfg.hasImage = false; save(); }
  }

  // GIF / WebP / PNG (APNG) / AVIF can be animated; ImageDecoder tells us without rendering it.
  async function isAnimated(file) {
    if (!/^image\/(gif|webp|png|apng|avif)$/.test(file.type)) return false;
    if ('ImageDecoder' in window) {
      try {
        const dec = new ImageDecoder({ data: await file.arrayBuffer(), type: file.type === 'image/apng' ? 'image/png' : file.type });
        await dec.tracks.ready;
        const t = dec.tracks.selectedTrack;
        const animated = !!(t && t.animated);
        dec.close();
        return animated;
      } catch { /* fall through */ }
    }
    return file.type === 'image/gif';
  }

  // Still photos are shrunk before storing; animated images and videos are stored as-is (size-capped).
  async function importMedia(file) {
    const mb = file.size / 1048576;
    let kind, blob;
    if ((file.type || '').startsWith('video/')) {
      if (mb > MAX_VIDEO_MB) throw new Error('too-big:video');
      kind = 'video'; blob = file;
    } else if (await isAnimated(file)) {
      if (mb > MAX_ANIM_MB) throw new Error('too-big:anim');
      kind = 'animated'; blob = file;
    } else {
      const src = await createImageBitmap(file);
      const s = Math.min(1, MAX_IMG / Math.max(src.width, src.height));
      const w = Math.round(src.width * s), h = Math.round(src.height * s);
      const c = new OffscreenCanvas(w, h);
      c.getContext('2d').drawImage(src, 0, 0, w, h);
      kind = 'image';
      blob = await c.convertToBlob({ type: 'image/jpeg', quality: 0.88 });
    }
    await imgPut(blob);
    await setMedia(kind, blob);
    cfg.hasImage = true;
    cfg.mediaType = kind;
    cfg.imgDim = cfg.imgDim || 0.15;
    save();
    return kind;
  }

  // Parallax: background leans away from the mouse.
  let pxRaf = 0, pxX = 0, pxY = 0;
  window.addEventListener('pointermove', (e) => {
    if (cfg.motion !== 'parallax' || CS.getTheme() !== 'custom') return;
    pxX = (e.clientX / window.innerWidth) * 2 - 1;
    pxY = (e.clientY / window.innerHeight) * 2 - 1;
    if (!pxRaf) pxRaf = requestAnimationFrame(() => {
      pxRaf = 0;
      stage.style.setProperty('--px', pxX.toFixed(3));
      stage.style.setProperty('--py', pxY.toFixed(3));
    });
  }, { passive: true, capture: true });

  function buildParticles(kind) {
    fxLayer.replaceChildren();
    fxLayer.dataset.fx = kind;
    if (!kind || kind === 'none') return;
    for (let i = 0; i < PARTICLE_COUNT; i++) {
      const p = document.createElement('i');
      const r = Math.random;
      p.style.setProperty('--x', (r() * 100).toFixed(2) + 'vw');
      p.style.setProperty('--y', (r() * 100).toFixed(2) + 'vh');
      p.style.setProperty('--s', (0.6 + r() * 0.9).toFixed(2));
      p.style.setProperty('--dur', (kind === 'rain' ? 0.9 + r() * 1.1 : 8 + r() * 12).toFixed(2) + 's');
      p.style.setProperty('--delay', (-r() * 20).toFixed(2) + 's');
      p.style.setProperty('--drift', ((r() - 0.5) * 30).toFixed(1) + 'vw');
      fxLayer.appendChild(p);
    }
  }

  /* ================================================================ *
   * Apply
   * ================================================================ */
  const VARS = ['--ct-tint', '--ct-tint-strong', '--ct-accent', '--ct-accent-rgb', '--ct-blur', '--ct-veil', '--ct-img-dim', '--ct-edge'];

  function writeVars() {
    const a = clamp(cfg.alpha, 0.05, 0.98);
    html.style.setProperty('--ct-tint', rgba(cfg.tint, a));
    html.style.setProperty('--ct-tint-strong', rgba(cfg.tint, Math.min(0.94, a + 0.3)));
    html.style.setProperty('--ct-accent', cfg.accent);
    html.style.setProperty('--ct-accent-rgb', hexRgb(cfg.accent).join(', '));
    html.style.setProperty('--ct-blur', clamp(cfg.blur, 0, 40) + 'px');
    html.style.setProperty('--ct-veil', String(clamp(cfg.veil, 0, 0.9)));
    html.style.setProperty('--ct-img-dim', String(clamp(cfg.imgDim, 0, 0.9)));
    html.style.setProperty('--ct-edge', rgba(cfg.accent, 0.22));
    stage.style.setProperty('--ct-speed', String(clamp(cfg.motionSpeed, 0.25, 4)));
  }
  const clearVars = () => VARS.forEach((v) => html.style.removeProperty(v));

  let fxBuilt = null;
  function render() {
    const on = CS.getTheme && CS.getTheme() === 'custom';
    if (!on) {
      backdrop.remove();
      clearVars();
      playVideo();
      return;
    }
    writeVars();
    stage.style.background = `linear-gradient(${Number(cfg.angle) || 0}deg, ${cfg.c1}, ${cfg.c2})`;
    stage.dataset.motion = MOTION[cfg.motion] ? cfg.motion : 'none';
    if (cfg.motion !== 'parallax') { stage.style.removeProperty('--px'); stage.style.removeProperty('--py'); }
    if (fxBuilt !== cfg.fx) { buildParticles(cfg.fx); fxBuilt = cfg.fx; }
    if (!backdrop.isConnected && document.body) document.body.prepend(backdrop);
    paintImage();
    playVideo();
  }

  /* ================================================================ *
   * Custom CSS (works with every theme)
   * ================================================================ */
  let sheet = null;
  let styleEl = null;
  // A <style> element is used because constructable stylesheets reject @import (e.g. Google Fonts).
  // claude.ai's CSP has no style-src, so it is allowed; fonts load only from hosts in its font-src
  // (fonts.gstatic.com works, other font hosts are blocked by claude.ai itself).
  function applyCss() {
    const text = customCss || '';
    try {
      if (!styleEl) { styleEl = document.createElement('style'); styleEl.id = 'cs-custom-css'; }
      styleEl.textContent = text;
      if (!styleEl.isConnected) (document.head || html).appendChild(styleEl);
      if (sheet) sheet.replaceSync('');
      return true;
    } catch { /* fall back below */ }
    try {
      if (!sheet) {
        sheet = new CSSStyleSheet();
        document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
      }
      sheet.replaceSync(text.replace(/@import[^;]+;/g, ''));
      return true;
    } catch {
      return false;
    }
  }

  /* ================================================================ *
   * Theme Studio panel
   * ================================================================ */
  const panel = document.createElement('div');
  panel.id = 'cs-ts';
  panel.hidden = true;
  panel.setAttribute('role', 'dialog');
  panel.setAttribute('aria-label', 'Theme Studio');

  const el = (tag, props = {}, kids = []) => {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(props)) {
      if (k === 'class') n.className = v;
      else if (k === 'text') n.textContent = v;
      else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
      else n.setAttribute(k, v);
    }
    for (const c of [].concat(kids)) if (c) n.append(c);
    return n;
  };
  const section = (title, ...kids) => el('section', { class: 'cs-ts-sec' }, [el('h4', { text: title }), ...kids]);
  const customSection = (...a) => { const s = section(...a); s.classList.add('cs-ts-customonly'); return s; };

  // Mode chips
  const modeRow = el('div', { class: 'cs-ts-modes' });
  const MODES = [['off', 'Tắt'], ['starry', 'Starry Night'], ['custom', 'Tùy chỉnh']];
  for (const [id, label] of MODES) {
    modeRow.append(el('button', { type: 'button', class: 'cs-ts-chip', 'data-mode': id, text: label, onclick: () => { CS.setTheme(id); sync(); } }));
  }

  // Presets
  const presetGrid = el('div', { class: 'cs-ts-presets' });
  for (const [id, p] of Object.entries(PRESETS)) {
    const sw = el('button', { type: 'button', class: 'cs-ts-preset', 'data-preset': id, title: p.name }, [
      el('span', { class: 'cs-ts-swatch' }),
      el('span', { class: 'cs-ts-pname', text: p.name }),
    ]);
    sw.firstChild.style.background = `linear-gradient(${p.angle}deg, ${p.c1}, ${p.c2})`;
    sw.firstChild.style.boxShadow = `inset 0 0 0 2px ${rgba(p.accent, 0.55)}`;
    sw.addEventListener('click', () => {
      const { name, ...vals } = p;
      // A preset brings its own background, so a previously chosen photo stops covering it.
      Object.assign(cfg, vals, { preset: id, hasImage: false });
      clearMedia();
      imgDel().catch(() => {});
      save();
      CS.setTheme('custom');
      render();
      sync();
    });
    presetGrid.append(sw);
  }

  // Controls
  const controls = {};
  function colorField(key, label) {
    const input = el('input', { type: 'color' });
    input.addEventListener('input', () => { cfg[key] = input.value; cfg.preset = 'custom'; save(); render(); syncPresets(); });
    controls[key] = input;
    return el('label', { class: 'cs-ts-field' }, [el('span', { text: label }), input]);
  }
  function rangeField(key, label, min, max, step, fmt) {
    const input = el('input', { type: 'range', min, max, step });
    const out = el('output');
    const show = () => { out.textContent = fmt(Number(input.value)); };
    input.addEventListener('input', () => { cfg[key] = Number(input.value); cfg.preset = 'custom'; show(); save(); render(); syncPresets(); });
    controls[key] = { input, show };
    return el('label', { class: 'cs-ts-field cs-ts-range' }, [el('span', { text: label }), input, out]);
  }
  const pct = (v) => Math.round(v * 100) + '%';

  const fxSelect = el('select');
  for (const [id, label] of Object.entries(FX)) fxSelect.append(el('option', { value: id, text: label }));
  fxSelect.addEventListener('change', () => { cfg.fx = fxSelect.value; save(); render(); });

  const fileInput = el('input', { type: 'file', accept: 'image/*,video/mp4,video/webm,video/quicktime', hidden: '' });
  const KIND_DONE = { image: 'Đã đặt ảnh nền ✓', animated: 'Đã đặt ảnh động ✓', video: 'Đã đặt video nền ✓' };
  const imgStatus = el('span', { class: 'cs-ts-note' });
  fileInput.addEventListener('change', async () => {
    const f = fileInput.files && fileInput.files[0];
    fileInput.value = '';
    if (!f) return;
    imgStatus.textContent = 'Đang xử lý…';
    try {
      const kind = await importMedia(f);
      cfg.preset = 'custom';
      save();
      CS.setTheme('custom');
      render();
      imgStatus.textContent = KIND_DONE[kind];
    } catch (e) {
      const m = String(e && e.message);
      imgStatus.textContent = m === 'too-big:video' ? `Video quá lớn (tối đa ${MAX_VIDEO_MB} MB)`
        : m === 'too-big:anim' ? `Ảnh động quá lớn (tối đa ${MAX_ANIM_MB} MB)`
        : 'Không đọc được file này';
      console.info('[ClaudeStudio] theme background import failed:', m);
    }
    sync();
  });
  const pickBtn = el('button', { type: 'button', class: 'cs-ts-btn', text: '🖼 Ảnh / ảnh động / video…', title: 'JPG, PNG, GIF, WebP, APNG, MP4, WebM', onclick: () => fileInput.click() });
  const clearImgBtn = el('button', {
    type: 'button', class: 'cs-ts-btn', text: 'Bỏ ảnh',
    onclick: async () => {
      try { await imgDel(); } catch {}
      await clearMedia(); cfg.hasImage = false; save(); render(); imgStatus.textContent = ''; sync();
    },
  });
  const imgDimField = rangeField('imgDim', 'Làm tối nền', 0, 0.9, 0.05, pct);

  const motionSelect = el('select');
  for (const [id, label] of Object.entries(MOTION)) motionSelect.append(el('option', { value: id, text: label }));
  motionSelect.addEventListener('change', () => { cfg.motion = motionSelect.value; save(); render(); sync(); });
  const speedField = rangeField('motionSpeed', 'Tốc độ', 0.25, 3, 0.25, (v) => v + '×');

  const cssArea = el('textarea', { class: 'cs-ts-css', spellcheck: 'false', rows: '6', placeholder: "/* CSS của bạn, ví dụ đổi font: */\n@import url('https://fonts.googleapis.com/css2?family=Nunito&display=swap');\n.font-claude-response, [data-testid=\"user-message\"] { font-family: 'Nunito', sans-serif !important; }" });
  const cssNote = el('span', { class: 'cs-ts-note' });
  const cssApply = el('button', {
    type: 'button', class: 'cs-ts-btn cs-ts-primary', text: 'Áp dụng CSS',
    onclick: () => {
      customCss = cssArea.value;
      saveCss();
      const ok = applyCss();
      const foreignFont = /@import\s+(url\()?\s*['"]?https?:\/\/(?!fonts\.googleapis\.com)/i.test(customCss);
      cssNote.textContent = !ok ? 'Không áp dụng được CSS'
        : foreignFont ? 'Đã áp dụng. Lưu ý: claude.ai chỉ cho tải font từ Google Fonts'
        : 'Đã áp dụng ✓';
      setTimeout(() => { cssNote.textContent = ''; }, 2000);
    },
  });

  const ioNote = el('span', { class: 'cs-ts-note' });
  const flash = (t) => { ioNote.textContent = t; setTimeout(() => { ioNote.textContent = ''; }, 2500); };
  const exportBtn = el('button', {
    type: 'button', class: 'cs-ts-btn', text: 'Xuất',
    title: 'Chép theme (không kèm ảnh) vào clipboard dạng JSON',
    onclick: async () => {
      const { hasImage, ...rest } = cfg;
      const json = JSON.stringify({ claudeStudioTheme: 1, ...rest, css: customCss }, null, 2);
      try { await navigator.clipboard.writeText(json); flash('Đã chép JSON vào clipboard ✓'); }
      catch { flash('Không chép được vào clipboard'); }
    },
  });
  const importBtn = el('button', {
    type: 'button', class: 'cs-ts-btn', text: 'Nhập',
    title: 'Dán theme JSON từ clipboard',
    onclick: async () => {
      try {
        const data = JSON.parse(await navigator.clipboard.readText());
        if (!data || data.claudeStudioTheme !== 1) throw new Error('not a theme');
        const { claudeStudioTheme, css, hasImage, ...vals } = data;
        for (const k of Object.keys(DEFAULT)) if (k in vals && k !== 'hasImage') cfg[k] = vals[k];
        if (typeof css === 'string') { customCss = css; saveCss(); applyCss(); }
        save();
        CS.setTheme('custom');
        render();
        sync();
        flash('Đã nhập theme ✓');
      } catch {
        flash('Clipboard không chứa theme JSON hợp lệ');
      }
    },
  });
  const resetBtn = el('button', {
    type: 'button', class: 'cs-ts-btn', text: 'Đặt lại',
    onclick: async () => {
      try { await imgDel(); } catch {}
      await clearMedia();
      cfg = { ...DEFAULT };
      customCss = '';
      save(); saveCss(); applyCss(); render(); sync();
      flash('Đã đặt lại');
    },
  });

  const closeBtn = el('button', { type: 'button', class: 'cs-ts-close', title: 'Đóng (Esc)', text: '×', onclick: () => hide() });
  const darkNote = el('p', { class: 'cs-ts-warn', text: 'Theme chỉ hiện khi claude.ai ở chế độ Dark (Settings → Appearance).' });

  const body = el('div', { class: 'cs-ts-body' }, [
    darkNote,
    section('Chế độ', modeRow),
    section('Mẫu có sẵn', presetGrid),
    customSection('Nền',
      el('div', { class: 'cs-ts-row' }, [colorField('c1', 'Màu 1'), colorField('c2', 'Màu 2')]),
      rangeField('angle', 'Hướng', 0, 360, 5, (v) => v + '°'),
      el('div', { class: 'cs-ts-row' }, [pickBtn, clearImgBtn, fileInput]),
      imgStatus,
      imgDimField),
    customSection('Kính & màu',
      el('div', { class: 'cs-ts-row' }, [colorField('tint', 'Màu kính'), colorField('accent', 'Màu nhấn')]),
      rangeField('alpha', 'Độ đặc kính', 0.05, 0.95, 0.05, pct),
      rangeField('blur', 'Độ mờ kính', 0, 40, 1, (v) => v + 'px'),
      rangeField('veil', 'Lớp tối phủ nền', 0, 0.8, 0.05, pct)),
    customSection('Chuyển động nền',
      el('label', { class: 'cs-ts-field' }, [el('span', { text: 'Kiểu' }), motionSelect]),
      speedField),
    customSection('Hiệu ứng', el('label', { class: 'cs-ts-field' }, [el('span', { text: 'Hạt bay' }), fxSelect])),
    section('CSS tùy chỉnh', cssArea, el('div', { class: 'cs-ts-row' }, [cssApply, cssNote])),
    section('Chia sẻ', el('div', { class: 'cs-ts-row' }, [exportBtn, importBtn, resetBtn]), ioNote),
  ]);
  panel.append(
    el('header', { class: 'cs-ts-head' }, [el('strong', { text: '🎨 Theme Studio' }), closeBtn]),
    body,
  );
  // Keep claude.ai's global shortcuts away from our inputs.
  for (const t of ['keydown', 'keyup', 'keypress', 'beforeinput', 'input', 'paste']) {
    panel.addEventListener(t, (e) => {
      if (t === 'keydown' && e.key === 'Escape') hide();
      e.stopPropagation();
    });
  }

  function syncPresets() {
    for (const b of presetGrid.children) b.setAttribute('aria-pressed', String(b.dataset.preset === cfg.preset));
  }
  function sync() {
    const mode = CS.getTheme ? CS.getTheme() : 'off';
    for (const b of modeRow.children) b.setAttribute('aria-pressed', String(b.dataset.mode === mode));
    body.classList.toggle('cs-ts-dim', mode !== 'custom');
    for (const k of ['c1', 'c2', 'tint', 'accent']) controls[k].value = cfg[k];
    for (const k of ['angle', 'alpha', 'blur', 'veil', 'imgDim', 'motionSpeed']) { controls[k].input.value = cfg[k]; controls[k].show(); }
    motionSelect.value = MOTION[cfg.motion] ? cfg.motion : 'none';
    speedField.hidden = cfg.motion === 'none' || cfg.motion === 'parallax';
    fxSelect.value = FX[cfg.fx] ? cfg.fx : 'none';
    clearImgBtn.disabled = !cfg.hasImage;
    imgDimField.hidden = !cfg.hasImage;
    cssArea.value = customCss;
    darkNote.hidden = html.getAttribute('data-mode') !== 'light';
    syncPresets();
  }

  function show() {
    sync();
    if (!panel.isConnected) document.body.appendChild(panel);
    panel.hidden = false;
  }
  function hide() { panel.hidden = true; }
  const toggle = () => (panel.hidden ? show() : hide());

  // 🎨 button on the mascot panel
  const mascotPanel = CS.root.querySelector('.cs-panel');
  if (mascotPanel) {
    const btn = el('button', { type: 'button', class: 'cs-icon cs-studio', title: 'Theme Studio (Ctrl+Shift+Y)', text: '🎨', onclick: toggle });
    const themeBtn = mascotPanel.querySelector('.cs-theme');
    mascotPanel.insertBefore(btn, themeBtn ? themeBtn.nextSibling : null);
    if (themeBtn) themeBtn.title = 'Bật/tắt theme (Ctrl+Shift+T)';
  }

  /* ================================================================ *
   * Wiring
   * ================================================================ */
  CS.toggleThemeStudio = toggle;
  CS.__onTheme = () => { render(); if (!panel.hidden) sync(); };

  applyCss();
  loadStoredMedia().then(render);
  render();

  // claude.ai may re-render <html>/<body>; keep our layers and variables attached.
  setInterval(() => {
    if (sheet && !document.adoptedStyleSheets.includes(sheet)) {
      try { document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet]; } catch {}
    }
    if (styleEl && !styleEl.isConnected) (document.head || html).appendChild(styleEl);
    if (CS.getTheme() !== 'custom') return;
    if (!backdrop.isConnected && document.body) document.body.prepend(backdrop);
    if (!html.style.getPropertyValue('--ct-tint')) writeVars();
  }, 1500);
})();
