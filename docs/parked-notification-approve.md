# Parked: the notification Approve action

**Status:** parked on 2026-11-25. It may come back later. Until then, no notification can answer an
agent's permission prompt. Every push and ntfy notification keeps **Open** (and **▶ Play** on Web Push).

## What Approve did

A Claude Code permission prompt sent a high-urgency push with an **Approve** action. Tapping it opened the
window and had the box press Enter there. The box minted a one-time nonce into each such push, bound to the
window and the key, valid for ten minutes. The page passed it to `POST /__termtether/approve`, and the box
pressed the key only after it consumed a matching nonce.

## What was removed

| Where | Change |
| --- | --- |
| `container/mobilebar/sw.js` | No `approve` action; `_ttClickUrl` never adds `&k=` or `&n=`; the notification keeps no key or nonce. Pinned file: re-pinned in the same change. |
| `container/mobilebar/notif.mjs` | Same as `_ttClickUrl` (the tested twin). |
| `container/mobilebar/approve-nonce.mjs` | Deleted: the nonce store (`createApproveNonces`), `APPROVE_KEYS` and the press handler (`makeApproveHandler`). Nothing else used it. |
| `container/mobilebar/approve-parked.mjs` | New. `POST /__termtether/approve` answers **410 Gone** for every caller and reads nothing. The route stays in `routes.mjs` and `route-policy.mjs` (box-wide, POST-only), so an old notification's Approve link fails closed. |
| `container/mobilebar/proxy.mjs` | `broadcastPush` mints no nonce and sends no `key` or `n`; a caller's `key` is ignored. |
| `container/mobilebar/push-sub.mjs` | `pushSubMayApprove` (owner, not a notify-origin entry) removed. The `via: 'notify'` marker is kept. |
| `container/mobilebar/toolbar.js` | `deepLinkSelect` never asks the box to press a key. A link that still carries `k` or `n` opens the window and says "nothing was sent". |
| `notify/notify.sh` | The 6th argument (approve key) is accepted and ignored. No nonce is read back from the push, and ntfy gets no Approve action. |
| `notify/claude-notify.sh` | A permission prompt no longer passes `enter`. |

The infra side (Android Auto's Approve on the car screen, the notifications-origin service worker, and the
docs there) was removed in its own change.

## How to restore it

Revert the commit that added this file, then re-pin:

```sh
git revert "$(git log --diff-filter=A --format=%H -- docs/parked-notification-approve.md)"
node web/gen-pin.mjs --base termtether.io --dist web/dist --also-live https://sh.termtether.io
```

The revert brings back `approve-nonce.mjs`, its tests and the `sw.js` action. Because `sw.js` is pinned,
re-pin both tiers and ship it as a pin rotation. Then revert the infra change too.
