---
name: crewx-slide
description: Create and edit slide decks with the CrewX Slide App.
---

# CrewX Slide agent guide

Use the slide actions to create a deck, inspect its layout, make targeted edits, and export it. The brief in `sample/` is fictional.

## Safe workflow

1. Call `templates` to inspect available starting layouts, then `create` or `load` the requested deck.
2. Read the current layout or slide before editing. Keep the current deck revision and stable slide and element IDs.
3. Use `patch_slide` for focused changes. Do not replace content that was not part of the request.
4. Use upload actions for assets and the export actions for PPTX or video output. Confirm the export status before reporting completion.
5. Clearly label invented figures and assumptions. Never present sample deck content as customer results.

The exact action fields are provided by the CrewX host. Deck files are stored in `apps/crewx-slide/data/`. Video export needs a compatible FFmpeg installation with H.264 support.
