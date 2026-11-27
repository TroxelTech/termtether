export function serialGate() {
  let busy = false;
  let next = null;
  return {
    tryEnter() {
      if (busy) return false;
      busy = true;
      return true;
    },
    queue(rerun) {
      if (!next) {
        let resolve;
        const promise = new Promise((r) => { resolve = r; });
        next = { promise, resolve, rerun };
      }
      return next.promise;
    },
    leave() {
      busy = false;
      const n = next;
      next = null;
      if (!n) return;
      try { n.resolve(n.rerun()); } catch (e) { n.resolve(Promise.reject(e)); }
    },
    busy: () => busy,
  };
}
