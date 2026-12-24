# Vendored third-party code (lazy toolbar assets)

## `html-to-image.js`

The browser build of **html-to-image 1.11.13** (MIT, https://github.com/bubkoo/html-to-image). It renders a DOM
subtree to a canvas through an SVG `foreignObject`. It is the first part of the lazy `feedback-capture.js` asset
(`../toolbar-parts.mjs` `LAZY_ASSETS`). That asset is fetched only when someone ticks "Attach a screenshot" in
Send feedback, and it is SHA-256-checked against the served toolbar like the other lazy assets. Nothing loads it
at boot.

- **SHA-256:** `a90b42909d80964269ef6d5f3d1e4a5a7e2a4c263a5d2a76a9e7151901343262`
- **Provenance:** `package/dist/html-to-image.js` from the npm tarball `html-to-image-1.11.13.tgz`, byte-identical.
  - The tarball's registry integrity is
    `sha512-cuOPoI7WApyhBElTTb9oqsawRvZ0rHhaHwghRLlTuffoD1B2aDemlCruLeZrUIIdvG7gs9xeELEPm6PhuASqrg==`.
  - The tarball's SHA-256 is `7c18169e02bb9160e9b6fdf3b8399f8b7f588ccb46be67f6c0c23028f91973d9`.
- **Licence:** MIT. The text is `LICENSE-html-to-image.txt`, copied from the same tarball.
- **How it is used:** the UMD wrapper publishes `window.htmlToImage`. `../shot-capture.js`, the next part
  of the asset, takes it and deletes the global. The capture skips web fonts (`skipFonts`), so the library
  fetches nothing.
- **Updating:**
  1. Re-vendor from the npm tarball.
  2. Update the hashes above.
  3. Check that `sha256sum html-to-image.js` prints the SHA-256 above.
