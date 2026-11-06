# iOS test: animation preview adjustment

This folder contains an overlay for the existing server `ios-test` app, not a
replacement copy of the production iOS app. The prototype entry is in continuous
document preview, never the live classroom player. Each original slide groups all
of its animation states using the validated `statePages` mapping.

Select **调整本页 · 测试**, choose an answer, drag it or use arrow buttons, and step
through the animation states. Compare the original, zoom, undo/reset, and save a
local preview draft. Drafts are keyed by courseware ID/URL, PDF fingerprint and
state range. They are only restored in the adjustment dialog. They do not modify
uploaded originals, server PDFs, normal playback, annotations or other teachers.

The experiment separates additive red ink by fitting alpha compositing against
the preceding state. It draws the unchanged first state plus recovered layers;
it never erases a white rectangle over black text. Added PDF text provides answer
labels. Simultaneous additions are split at whitespace gutters; PDF text bounds
protect words and disconnected Chinese strokes. Independently encoded check marks
can split at narrower gutters. Cropped layers preserve all original ink pixels,
share the original appearance state, and each have independent offsets. Touching
or overlapping additions may remain grouped. V1 group draft offsets migrate to
all V2 subregions; V2 restores by PDF fingerprint and region geometry, not count alone.
The algorithm rejects unsupported colors, removals, moves and residual changes.
Maximum 16 states, 1000 px render edge; memory is released on closing the dialog.
Identical-color occlusion and very fine antialiasing are not perfectly recoverable;
this is a visual feasibility prototype, not lossless PPT object editing. Background
content present in the first state is not editable. Formal publishing will need
validated PPTX object matching or another lossless source workflow.

Deploy the two modules over the existing test app after backing it up. Then run
`python3 scripts/enable-ios-preview-adjustment.py /absolute/repository/path` to
version the test app imports without replacing its other experiments. No server
restart or production iOS modifications are required.

Validation:

```text
node --test web/ios-test/slideAdjustment.test.mjs
node scripts/test-ios-slide-adjustment.cjs /path/expanded.pdf 6
MYCLASS_WEBKIT=1 node scripts/test-ios-slide-adjustment.cjs /path/expanded.pdf 6
node scripts/fixtures/simultaneous-answers.cjs /path/simultaneous.pdf
node scripts/test-ios-slide-adjustment.cjs /path/simultaneous.pdf 1 --simultaneous
```

Browser validation uses a local PDF with its `.metadata` sidecar and an isolated
static server. Dependencies: Playwright and pdfjs-dist, resolved normally or via
NODE_PATH. The sample teacher deck is not checked into Git. Verified six answer
groups on slide 6, moving an overlapping answer without erasing black text,
state visibility, draft save/reopen, undo/reset, and phone/iPad layouts in Edge and
WebKit. Desktop WebKit testing is not a physical iPhone/iPad test.

The simultaneous fixture independently verifies a PDF letter and vector check
mark appearing in the same state: moving the letter preserves every check-mark
pixel, and old combined draft offsets migrate to both new parts. Unit tests also
cover narrow symbol gutters, graphic-only regions, whole-word/stroke protection,
repeated text at new coordinates, and exact pixel reassembly after splitting.
