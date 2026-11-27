(function () {
  'use strict';
  if (typeof window === 'undefined') return;
  if (window.__ttShotCapture) return;
  const lib = window.htmlToImage;
  try { delete window.htmlToImage; } catch (e) { window.htmlToImage = undefined; }

  const MAX_BYTES = 2 * 1024 * 1024;
  const MAX_EDGE = 2560;
  const MAX_DPR = 2;
  const PIXEL = 'data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==';

  function termEl() {
    const t = window.term;
    return (t && t.element) || document.querySelector('.xterm');
  }
  function rectOf(el) {
    try { const r = el.getBoundingClientRect(); return r && r.width > 0 && r.height > 0 ? r : null; } catch (e) { return null; }
  }
  function themeOf() {
    const t = window.term;
    const th = (t && t.options && t.options.theme) || {};
    const colours = { bg: th.background || '#000000', fg: th.foreground || '#cccccc' };
    return colours;
  }
  function crossOriginFrames() {
    const out = [];
    const frames = document.querySelectorAll('iframe');
    for (let i = 0; i < frames.length; i++) {
      const f = frames[i];
      let readable = false;
      try { readable = !!(f.contentDocument && f.contentDocument.body); } catch (e) { readable = false; }
      if (!readable) { const r = rectOf(f); if (r) out.push(r); }
    }
    return out;
  }
  function flat(ctx, r, s) {
    try {
      const x = Math.max(0, Math.floor(r.left * s)), y = Math.max(0, Math.floor(r.top * s));
      const w = Math.max(1, Math.floor(r.width * s)), h = Math.max(1, Math.floor(r.height * s));
      const d = ctx.getImageData(x, y, w, h).data;
      const step = Math.max(4, Math.floor(d.length / 4 / 4096) * 4);
      for (let i = step; i < d.length; i += step) {
        if (d[i] !== d[0] || d[i + 1] !== d[1] || d[i + 2] !== d[2]) return false;
      }
      return true;
    } catch (e) { return false; }
  }
  function label(ctx, r, s, text, bg, fg) {
    ctx.fillStyle = bg;
    ctx.fillRect(r.left * s, r.top * s, r.width * s, r.height * s);
    ctx.fillStyle = fg;
    ctx.font = Math.round(13 * s) + 'px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, (r.left + r.width / 2) * s, (r.top + r.height / 2) * s);
  }
  function bufferText(ctx, r, s) {
    const t = window.term;
    const buf = t && t.buffer && t.buffer.active;
    if (!buf || !t.rows) return false;
    const th = themeOf();
    ctx.fillStyle = th.bg;
    ctx.fillRect(r.left * s, r.top * s, r.width * s, r.height * s);
    const lh = r.height / t.rows;
    ctx.fillStyle = th.fg;
    ctx.font = Math.max(6, Math.floor(lh * 0.8 * s)) + 'px monospace';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    for (let i = 0; i < t.rows; i++) {
      const line = buf.getLine(buf.viewportY + i);
      if (line) ctx.fillText(line.translateToString(true), r.left * s, (r.top + i * lh) * s);
    }
    return true;
  }
  function toBlob(canvas, type, q) {
    return new Promise((ok) => { try { canvas.toBlob((b) => ok(b), type, q); } catch (e) { ok(null); } });
  }
  function b64Of(blob) {
    return new Promise((ok, no) => {
      const fr = new FileReader();
      fr.onload = () => ok(String(fr.result).split(',')[1] || '');
      fr.onerror = () => no(new Error('read'));
      fr.readAsDataURL(blob);
    });
  }
  async function encode(canvas) {
    const tries = [['image/webp', 0.85], ['image/webp', 0.6]];
    for (const [type, q] of tries) {
      const b = await toBlob(canvas, type, q);
      if (b && b.type === type && b.size <= MAX_BYTES) return b;
      if (b && b.type !== type) break;
    }
    const png = await toBlob(canvas, 'image/png');
    if (png && png.size <= MAX_BYTES) return png;
    throw new Error('too large');
  }

  async function capture(opts) {
    if (!lib || typeof lib.toCanvas !== 'function') throw new Error('unavailable');
    const exclude = (opts && opts.exclude) || null;
    const w = window.innerWidth, h = window.innerHeight;
    const s = Math.min(window.devicePixelRatio || 1, MAX_DPR, MAX_EDGE / Math.max(w, h, 1));
    const frames = crossOriginFrames();
    const te = termEl();
    const tr = te ? rectOf(te) : null;
    const base = await lib.toCanvas(document.documentElement, {
      width: w, height: h, canvasWidth: w, canvasHeight: h, pixelRatio: s, skipFonts: true, cacheBust: false,
      imagePlaceholder: PIXEL, backgroundColor: themeOf().bg,
      style: { transform: 'translate(' + (-window.scrollX) + 'px,' + (-window.scrollY) + 'px)' },
      filter: (n) => !(n === exclude || (n.dataset && n.dataset.ttnoshot != null)),
    });
    const ctx = base.getContext('2d');
    for (const r of frames) label(ctx, r, s, 'embedded page not captured', '#555555', '#eeeeee');
    if (tr && flat(ctx, tr, s)) bufferText(ctx, tr, s);
    async function render(o) {
      let c = base;
      if (o && o.hideTerm && tr) {
        c = document.createElement('canvas');
        c.width = base.width; c.height = base.height;
        const x = c.getContext('2d');
        x.drawImage(base, 0, 0);
        const th = themeOf();
        label(x, tr, s, 'terminal hidden', th.bg, th.fg);
      }
      const blob = await encode(c);
      return { blob: blob, type: blob.type, w: c.width, h: c.height, b64: await b64Of(blob) };
    }
    const shot = { render: render, hasTerm: !!tr };
    return shot;
  }

  window.__ttShotCapture = Object.freeze({ capture: capture });
})();
