# ExpandAnimations vendored source

Upstream: https://github.com/monperrus/ExpandAnimations

Pinned revision: `77fb4c592676ef6435a05ddeef726bb5abf4ee47` (2026-06-27).
Source: `src/ExpandAnimations.bas`, LGPL-3.0-or-later; see LICENSE.
Original source SHA-256: `02d28fc23d5eabede64812ef1b23464e1930950249c5c5393a3501e5c61da720`.

MyClass changes (2026-09-21):

- `MyClass.bas` supplies a headless entry point with document macros/updates
  disabled, genuine ODP intermediate conversion, state limit and completion report.
  The report includes each state’s original slide number, retaining gaps for hidden slides.
- Paragraph visibility removes only the targeted paragraph, not every subsequent
  paragraph. Blank lines preserve the existing text layout.
- Animation type initialization is exposed for the adapter's preflight checks.

The server generates an isolated Basic library/profile per job; there is no
global extension installation and no need to lower the user's macro security.
Keep this source and license with server deployments. On updates, retain the
local changes and bump the conversion profile to invalidate cached previews.

2026-11-06: MyClass adapter disables ParaIsCharacterDistance in slide/master
text, groups and tables before either static PDF export or animation expansion.
It preserves literal spaces, line spacing and document punctuation settings.
Static export uses the same isolated macro entry point and emits STATIC rather
than animation-state metadata. Conversion profiles are versioned separately.

## CJK punctuation compatibility (v6)

MyClass.bas applies small negative tracking to eligible horizontal text pairs
around fullwidth opening/closing punctuation. Glyph scale, font size, line spacing
and auto-fit remain unchanged. Explicit tracking, fields, justified paragraphs,
tabs, fullwidth blanks and alignment padding are excluded. Tables are not compacted.
The global CharacterCompressionType setting is not enabled: it caused overlapping
characters and changed vertical spacing on real teacher decks in LibreOffice 26.8.2.2.
