
import { homedir } from 'node:os';
import { chainIdOk, dmConv, dmConvChains } from './chat-msg.mjs';
import { verifyChain } from './chain-core.mjs';
import { chatSwitchOn } from './chat-switch.mjs';
import { createChatTrust } from './chat-engine-trust.mjs';
import { readChain, readPeer, socialDir, socialStateDir } from './social-store.mjs';
import { createPeopleStore, peoplePath } from './collab-people.mjs';
import { peersPath } from './collab-peers.mjs';
import { suspendedIdsForBox } from './collab.mjs';
import { githubIdForBox } from './github-identity.mjs';

export function chatLogInputs({ configDir, env = process.env, home = homedir(), deps = {} } = {}) {
  const peerDir = socialStateDir(env, home);
  const switchOn = deps.switchOn || (() => chatSwitchOn({ configDir, env }));
  const ownId = deps.ownId || (() => githubIdForBox({ configDir }));
  const ownChain = deps.ownChain || (() => readChain(socialDir(configDir)));
  const peerChain = deps.peerChain || ((chainId) => readPeer(peerDir, chainId));
  const peopleStore = deps.peopleStore || createPeopleStore({ file: peoplePath(peersPath(configDir)), onChange: null });
  const trust = createChatTrust({ peopleStore, suspendedIds: deps.suspendedIds || suspendedIdsForBox(configDir), ownGithubId: ownId });
  const me = () => { try { const n = ownId(); return Number.isSafeInteger(n) && n >= 1 ? n : null; } catch { return null; } };
  const myChain = () => { try { const v = verifyChain(ownChain()); return v.ok ? v.chain : null; } catch { return null; } };
  const pinOf = (t, id) => { const rec = t.people[String(id)]; return rec && chainIdOk(rec.chain) ? rec.chain : null; };

  function chainFor(author) {
    try {
      if (typeof author === 'string') {
        if (!chainIdOk(author)) return null;
        if (author === myChain()) return ownChain();
        const t = trust.read();
        return t.contacts.some((id) => pinOf(t, id) === author) ? peerChain(author) : null;
      }
      const own = me();
      if (own != null && author === own) return ownChain();
      const t = trust.read();
      if (!t.contacts.includes(author)) return null;
      const pin = pinOf(t, author);
      return pin ? peerChain(pin) : null;
    } catch { return null; }
  }

  function parties(conv) {
    try {
      const own = me();
      const mine = myChain();
      const t = trust.read();
      for (const id of t.contacts) {
        if (own != null && dmConv(own, id) === conv) return [own, id];
        const pin = pinOf(t, id);
        if (mine && pin && dmConvChains(mine, pin) === conv) return [mine, pin];
      }
      return null;
    } catch { return null; }
  }

  function convsFor(id) {
    try {
      const out = [];
      const own = me();
      const v1 = own != null ? dmConv(own, id) : null;
      if (v1) out.push(v1);
      const t = trust.read();
      const mine = myChain();
      const pin = t.contacts.includes(id) ? pinOf(t, id) : null;
      const v2 = mine && pin ? dmConvChains(mine, pin) : null;
      if (v2) out.push(v2);
      return out;
    } catch { return []; }
  }

  const ownIds = () => ({ githubId: me(), chainId: myChain() });

  return { switchOn, chainFor, parties, convsFor, ownIds, suspendedKeys: () => [] };
}
