# Mobile: PWA + TWA

The product on the phone is the **TermTether PWA** (Add to Home Screen / standalone display) and, on
Android, a **TWA** wrapping the same origin. Notifications are **Web Push** from this box.

## PWA

The client is served at `https://sh.<base>/<handle>` (`sh.termtether.io` / `sh.termtether.dev`).
Manifest + service worker live with the mobilebar (`container/mobilebar/manifest.webmanifest`,
`sw.js`); icons in this directory are the PWA/TWA assets.

## Notifications

Primary: **Web Push** via the local proxy (`/__termtether/push`) from [`notify/notify.sh`](../notify/notify.sh).
The tap/deep-link is relative, so it opens on whatever origin the app is installed from.

Optional: **[ntfy](https://ntfy.sh)** if `NTFY_TOPIC` is set in `notify.env`. Not required for the
product path.

## Android TWA

A Trusted Web Activity wrapping `sh.<base>/<handle>` is a separate shell around this PWA. Its packaging
is not part of this repository.
