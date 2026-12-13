---
name: relation-map
description: Create and update relation maps in Markdown with the Relation Map App.
---

# Relation Map agent guide

The screen and agent edit one Markdown document under `docs/relation-maps/`. The map uses Mermaid nodes and links; `sample/fictional-project.md` contains only invented entities.

## Safe workflow

1. Call `load` to list maps and open the intended document. Use `peek` before a read when you need a compact map summary.
2. Read the current Markdown, node IDs, and version before editing. Keep stable IDs for existing nodes.
3. Use `create` for a new map and `save` for a change. Follow the live action schema and preserve comments and metadata.
4. Do not infer real people's roles or relationships. Use fictional names only in examples and samples.
5. Read the saved map again and summarize the changes.

Shared definitions live under `docs/relation-maps/ontology/`. Consult them before adding relation types or target kinds.
