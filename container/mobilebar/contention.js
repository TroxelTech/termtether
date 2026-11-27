(function () {
  'use strict';
  if (typeof window === 'undefined') return;
  if (window.__ttContention) return;

  function createContention() {
    let revoked = false;
    return {
      up() {}, live() {}, gone() {},
      lost() { return false; },
      isHeld: () => false,
      onRelease() {},
      release: () => false,
      revoked: () => { revoked = true; },
      isRevoked: () => revoked,
    };
  }

  const core = createContention();
  window.__ttContention = {
    up: core.up,
    lost: core.lost,
    isHeld: core.isHeld,
    revoked: core.revoked,
    onRelease: core.onRelease,
    release: core.release,
  };
  window.__ttContentionCore = { createContention };
})();
