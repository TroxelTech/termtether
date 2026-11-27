(function () {
  'use strict';
  if (typeof window === 'undefined' || window.__ttFpView) return;

  const handle = () => { try { const k = window.__ttKeys; return (k && k.handle && k.handle()) || ''; } catch (e) { return ''; } };
  function pin() {
    try { const k = window.__ttKeys, h = handle(); return (h && k && k.boxKey && localStorage.getItem(k.boxKey(h))) || ''; } catch (e) { return ''; }
  }
  async function fpOf(jwk) {
    let pub;
    try { pub = JSON.parse(jwk); } catch (e) { return ''; }
    if (!pub || pub.kty !== 'EC' || pub.crv !== 'P-256' || typeof pub.x !== 'string' || typeof pub.y !== 'string') return '';
    try {
      const S = crypto.subtle;
      const key = await S.importKey('jwk', { kty: 'EC', crv: 'P-256', x: pub.x, y: pub.y }, { name: 'ECDSA', namedCurve: 'P-256' }, true, ['verify']);
      const dig = new Uint8Array(await S.digest('SHA-256', await S.exportKey('spki', key)));
      return 'SHA256:' + btoa(String.fromCharCode.apply(null, dig)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    } catch (e) { return ''; }
  }
  async function key() {
    const fp = await fpOf(pin());
    if (!fp) return null;
    let words = [];
    try { words = window.__ttFpWords.fpWords(fp) || []; } catch (e) { words = []; }
    return words.length === 6 ? { fp, words } : null;
  }
  function qr(fp) { try { return window.__ttQr.qrSvg(fp) || ''; } catch (e) { return ''; } }

  async function open(opener) {
    const T = window.__ttInfoTip;
    if (!T) return null;
    const k = await key(), h = handle() || 'this box';
    if (!k) {
      return T.open('Box key fingerprint', 'This browser has no pinned key for ' + h + ', so there is nothing verified to show. It pins one when you trust the box.', opener);
    }
    const src = qr(k.fp);
    return T.open('Box key fingerprint', [
      'The key this browser pinned for ' + h + '. Compare it with ', { b: 'termtether fingerprint' }, ' on the box.',
      { pre: 'words        ' + k.words.join(' ') + '\nfingerprint  ' + k.fp },
    ].concat(src ? [{ img: src, alt: 'QR code of the fingerprint ' + k.fp }] : []), opener);
  }

  window.__ttFpView = Object.freeze({ key, open });
})();
