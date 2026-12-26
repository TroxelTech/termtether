import { confirmOwnerChain, listOwnerGists } from './social-owner.mjs';
import { verifyGist } from './gist-verify.mjs';

export const PROOF_MS = 10_000;
const GIST_RE = /^[0-9a-f]{1,64}$/i;

export function chainProof({
  base, list = listOwnerGists, verify = verifyGist, deadlineMs = PROOF_MS,
  setTimer = setTimeout, clearTimer = clearTimeout,
} = {}) {
  const verifyGistAt = (args) => verify({ ...args, base });
  const run = async ({ lines, active, githubId, hello }) => {
    const named = hello && typeof hello.gist === 'string' && GIST_RE.test(hello.gist) ? hello.gist : '';
    if (named) {
      const first = await confirmOwnerChain({
        lines, result: { active }, githubId,
        listGists: async () => ({ ok: true, ids: [{ id: named, ownerId: null }] }),
        verifyGist: verifyGistAt,
      });
      if (first.ok === true) return first;
    }
    return confirmOwnerChain({
      lines, result: { active }, githubId,
      listGists: (id) => list(id, { base }),
      verifyGist: verifyGistAt,
    });
  };
  return (args = {}) => new Promise((resolve) => {
    let done = false;
    let t = null;
    const end = (r) => { if (!done) { done = true; if (t !== null) clearTimer(t); resolve(r); } };
    t = setTimer(() => end({ ok: false, reason: 'github-wait' }), deadlineMs);
    run(args).then(end, () => end({ ok: false, reason: 'github-wait' }));
  });
}
