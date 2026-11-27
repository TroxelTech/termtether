(function (root) {
  if (root.__ttQr) return;
  const _QR_M = {
    1: [10, 1, 16, 0, 0], 2: [16, 1, 28, 0, 0], 3: [26, 1, 44, 0, 0],
    4: [18, 2, 32, 0, 0], 5: [24, 2, 43, 0, 0], 6: [16, 4, 27, 0, 0] };
  const _QR_ALIGN = { 1: 0, 2: 18, 3: 22, 4: 26, 5: 30, 6: 34 };
  const _QR_MASK = [
    (r, c) => (r + c) % 2 === 0, (r, c) => r % 2 === 0, (r, c) => c % 3 === 0, (r, c) => (r + c) % 3 === 0,
    (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0, (r, c) => ((r * c) % 2) + ((r * c) % 3) === 0,
    (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0, (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0];
  const _GF_EXP = new Array(512), _GF_LOG = new Array(256);
  (function () {
    let x = 1;
    for (let i = 0; i < 255; i++) { _GF_EXP[i] = x; _GF_LOG[x] = i; x <<= 1; if (x & 0x100) x ^= 0x11d; }
    for (let i = 255; i < 512; i++) _GF_EXP[i] = _GF_EXP[i - 255];
  })();
  const _gfMul = (a, b) => ((a === 0 || b === 0) ? 0 : _GF_EXP[_GF_LOG[a] + _GF_LOG[b]]);
  function _qrGen(n) {
    let g = [1];
    for (let i = 0; i < n; i++) {
      const ng = new Array(g.length + 1).fill(0);
      for (let j = 0; j < g.length; j++) { ng[j] ^= g[j]; ng[j + 1] ^= _gfMul(g[j], _GF_EXP[i]); }
      g = ng;
    }
    return g;
  }
  function _qrEcc(data, n) {
    const g = _qrGen(n), res = new Array(n).fill(0);
    for (let k = 0; k < data.length; k++) {
      const f = data[k] ^ res[0]; res.shift(); res.push(0);
      if (f) for (let i = 0; i < n; i++) res[i] ^= _gfMul(g[i + 1], f);
    }
    return res;
  }
  function _qrUtf8(s) {
    const out = [];
    for (let i = 0; i < s.length; i++) {
      const c = s.charCodeAt(i);
      if (c < 0x80) out.push(c);
      else if (c < 0x800) out.push(0xc0 | (c >> 6), 0x80 | (c & 63));
      else out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
    }
    return out;
  }
  function _qrFormat(mask) {
    const d = (0 << 3) | mask;
    let v = d << 10;
    for (let i = 4; i >= 0; i--) if (v & (1 << (i + 10))) v ^= 0x537 << i;
    return ((d << 10) | v) ^ 0x5412;
  }
  function _qrPenalty(m) {
    const n = m.length; let p = 0, dark = 0;
    const runs = (get) => {
      for (let a = 0; a < n; a++) {
        let len = 1, prev = get(a, 0);
        for (let b = 1; b < n; b++) {
          const v = get(a, b);
          if (v === prev) len++;
          else { if (len >= 5) p += 3 + (len - 5); prev = v; len = 1; }
        }
        if (len >= 5) p += 3 + (len - 5);
      }
    };
    runs((a, b) => m[a][b]); runs((a, b) => m[b][a]);
    for (let r = 0; r < n - 1; r++) for (let c = 0; c < n - 1; c++) {
      const v = m[r][c];
      if (v === m[r][c + 1] && v === m[r + 1][c] && v === m[r + 1][c + 1]) p += 3;
    }
    const FIND = ['10111010000', '00001011101'];
    for (let a = 0; a < n; a++) {
      let row = '', col = '';
      for (let b = 0; b < n; b++) { row += m[a][b]; col += m[b][a]; }
      for (const pat of FIND) {
        for (let i = row.indexOf(pat); i >= 0; i = row.indexOf(pat, i + 1)) p += 40;
        for (let i = col.indexOf(pat); i >= 0; i = col.indexOf(pat, i + 1)) p += 40;
      }
    }
    for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (m[r][c]) dark++;
    return p + 10 * Math.floor(Math.abs((dark * 100) / (n * n) - 50) / 5);
  }
  function qrMatrix(text) {
    const bytes = _qrUtf8(String(text == null ? '' : text));
    let ver = 0, spec = null, total = 0;
    for (let v = 1; v <= 6; v++) {
      const s = _QR_M[v], cap = s[1] * s[2] + s[3] * s[4];
      if (bytes.length + 2 <= cap) { ver = v; spec = s; total = cap; break; }
    }
    if (!ver) return null;

    const bits = [];
    const push = (val, len) => { for (let i = len - 1; i >= 0; i--) bits.push((val >> i) & 1); };
    push(4, 4); push(bytes.length, 8);
    for (let i = 0; i < bytes.length; i++) push(bytes[i], 8);
    push(0, Math.min(4, total * 8 - bits.length));
    while (bits.length % 8) bits.push(0);
    for (let k = 0; bits.length < total * 8; k++) push(k % 2 ? 0x11 : 0xec, 8);
    const dcw = [];
    for (let i = 0; i < bits.length; i += 8) { let v = 0; for (let j = 0; j < 8; j++) v = (v << 1) | bits[i + j]; dcw.push(v); }

    const blocks = [], eccs = []; let at = 0;
    for (let i = 0; i < spec[1]; i++) { blocks.push(dcw.slice(at, at + spec[2])); at += spec[2]; }
    for (let i = 0; i < spec[3]; i++) { blocks.push(dcw.slice(at, at + spec[4])); at += spec[4]; }
    for (let i = 0; i < blocks.length; i++) eccs.push(_qrEcc(blocks[i], spec[0]));
    const seq = [];
    const widest = Math.max(spec[2], spec[4]);
    for (let i = 0; i < widest; i++) for (const b of blocks) if (i < b.length) seq.push(b[i]);
    for (let i = 0; i < spec[0]; i++) for (const e of eccs) seq.push(e[i]);

    const n = ver * 4 + 17;
    const m = [], fixed = [];
    for (let i = 0; i < n; i++) { m.push(new Array(n).fill(0)); fixed.push(new Array(n).fill(false)); }
    const set = (r, c, v) => { if (r < 0 || c < 0 || r >= n || c >= n) return; m[r][c] = v ? 1 : 0; fixed[r][c] = true; };
    const finder = (r0, c0) => {
      for (let dr = -1; dr <= 7; dr++) for (let dc = -1; dc <= 7; dc++) {
        const on = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6
          && (dr === 0 || dr === 6 || dc === 0 || dc === 6 || (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4));
        set(r0 + dr, c0 + dc, on);
      }
    };
    finder(0, 0); finder(0, n - 7); finder(n - 7, 0);
    for (let i = 8; i < n - 8; i++) { set(6, i, i % 2 === 0); set(i, 6, i % 2 === 0); }
    const align = _QR_ALIGN[ver];
    if (align) for (let dr = -2; dr <= 2; dr++) for (let dc = -2; dc <= 2; dc++) set(align + dr, align + dc, Math.max(Math.abs(dr), Math.abs(dc)) !== 1);
    set(n - 8, 8, 1);
    for (let i = 0; i < 9; i++) { if (!fixed[8][i]) set(8, i, 0); if (!fixed[i][8]) set(i, 8, 0); }
    for (let i = 0; i < 8; i++) { if (!fixed[8][n - 1 - i]) set(8, n - 1 - i, 0); if (!fixed[n - 1 - i][8]) set(n - 1 - i, 8, 0); }

    let bi = 0, up = true;
    for (let col = n - 1; col > 0; col -= 2) {
      if (col === 6) col--;
      for (let k = 0; k < n; k++) {
        const row = up ? n - 1 - k : k;
        for (let d = 0; d < 2; d++) {
          const c = col - d;
          if (fixed[row][c]) continue;
          m[row][c] = bi < seq.length * 8 ? (seq[bi >> 3] >> (7 - (bi & 7))) & 1 : 0;
          bi++;
        }
      }
      up = !up;
    }

    let best = null, bestScore = Infinity;
    for (let msk = 0; msk < 8; msk++) {
      const cand = m.map((row) => row.slice());
      for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (!fixed[r][c] && _QR_MASK[msk](r, c)) cand[r][c] ^= 1;
      const fmt = _qrFormat(msk);
      const bit = (i) => (fmt >> i) & 1;
      for (let i = 0; i <= 5; i++) cand[i][8] = bit(i);
      cand[7][8] = bit(6); cand[8][8] = bit(7); cand[8][7] = bit(8);
      for (let i = 9; i < 15; i++) cand[8][14 - i] = bit(i);
      for (let i = 0; i < 8; i++) cand[8][n - 1 - i] = bit(i);
      for (let i = 8; i < 15; i++) cand[n - 15 + i][8] = bit(i);
      cand[n - 8][8] = 1;
      const score = _qrPenalty(cand);
      if (score < bestScore) { bestScore = score; best = cand; }
    }
    return best;
  }
  function _qrSvgRender(text) {
    const m = qrMatrix(text);
    if (!m) return '';
    const n = m.length, quiet = 4, dim = n + quiet * 2;
    let d = '';
    for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (m[r][c]) d += 'M' + (c + quiet) + ' ' + (r + quiet) + 'h1v1h-1z';
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + dim + ' ' + dim + '" shape-rendering="crispEdges">'
      + '<rect width="' + dim + '" height="' + dim + '" fill="#ffffff"/><path d="' + d + '" fill="#000000"/></svg>';
    return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
  }
  function _qrMemo1(render) {
    let key = null, val = '';
    return (text) => {
      const k = String(text == null ? '' : text);
      if (k !== key) { val = render(k); key = k; }
      return val;
    };
  }
  const qrSvg = _qrMemo1(_qrSvgRender);

  root.__ttQr = Object.freeze({ qrMatrix, qrSvg });
})(typeof window !== 'undefined' ? window : globalThis);
