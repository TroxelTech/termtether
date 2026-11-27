# Vendored font

## `JetBrainsMonoNerdFont-Regular.woff2`

JetBrains Mono Regular with the Nerd Fonts icon glyphs, used by the terminal so `eza`, starship and
similar tools draw their icons. The box serves it at `/__termtether/fonts/` and the web build copies it
to `/assets/fonts/`.

- **Upstream font:** JetBrains Mono **2.304**, https://github.com/JetBrains/JetBrainsMono
- **Patch:** Nerd Fonts **v3.4.0** (`fa7b859`), https://github.com/ryanoasis/nerd-fonts. The source file
  is `patched-fonts/JetBrainsMono/Ligatures/Regular/JetBrainsMonoNerdFontMono-Regular.ttf` (the "Nerd
  Font Mono" variant, family `JetBrainsMono NFM`).
- **Conversion:** that TTF compressed to WOFF2 with no other change. Every glyph outline and every table
  except `head`/`glyf`/`loca` are byte-identical to the TTF. Those three differ only because WOFF2
  re-encodes them, and `head.flags` gets the "converted" bit. The file name drops the "Mono" suffix.
- **SHA-256 (this file):** `9a9579b8988a1209afb089803a65f747fac876e620b7fd6e8c868a96a37ba097`
- **SHA-256 (upstream TTF):** `f01031f40e48dc29e1112e6b0b0450a2c6cd097f3f35cfff05c55cb311f8034c`

## Licences

- [`LICENSE-OFL.txt`](LICENSE-OFL.txt): the JetBrains Mono copyright notice and the SIL Open Font License
  1.1. It is byte-identical to the `OFL.txt` Nerd Fonts ships beside the patched font and to JetBrains
  Mono's own `OFL.txt` at v2.304. JetBrains Mono declares no Reserved Font Name. The patched font as a
  whole is distributed under this licence.
- [`LICENSE-NerdFonts.txt`](LICENSE-NerdFonts.txt): Nerd Fonts' own licence, plus the licence of every
  glyph set the patch adds. Those are Codicons (CC BY 4.0), Devicons (MIT), Font Awesome (CC BY 4.0
  icons, OFL 1.1 font), Font Awesome Extension (MIT), Font Logos (Unlicense), IEC Power Symbols (MIT),
  Material Design Icons (Apache-2.0), Octicons (MIT), Seti-UI (MIT), Pomicons (OFL 1.1), Powerline Extra
  Symbols (MIT), Powerline Symbols (MIT) and Weather Icons (OFL 1.1).

OFL 1.1 §2 requires the copyright notice and licence to travel with every copy. Both licence files sit
beside the font, so they ship wherever this directory goes: the agent tarball (`source.tgz`), the box's
proxy directory, and the web build's `/assets/fonts/`.

## Updating

Take the new TTF from the Nerd Fonts release you trust, convert it to WOFF2, and replace the file. Then
update both hashes and the versions above, and refresh both licence files from the same tag.
