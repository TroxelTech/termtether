
export function createSocialRuntime({ start, stop }) {
  let running = false;
  let chain = Promise.resolve();
  return {
    running: () => running,
    apply(state) {
      const want = state === 'on';
      const run = chain.then(async () => {
        if (want && !running) {
          running = true;
          try { await start(); }
          catch (e) { running = false; throw e; }
        } else if (!want && running) {
          try { await stop(); }
          finally { running = false; }
        }
      });
      chain = run.catch(() => {});
      return run;
    },
  };
}
