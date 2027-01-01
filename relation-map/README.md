# Relation Map

![Relation Map linking organizations, people, projects and a decision for a community garden](../screenshots/relation-map.png)

Edits a Markdown document containing a Mermaid diagram of people, organizations, projects, decisions, and their links.

Example requests:

- Create a relationship map for a fictional community garden project.
- Add a link showing that the sample coordinator plans the planting calendar.
- Rename the fictional project node and preserve the existing notes.

Run `npm install`, `npm run build`, and `npm test` from this folder. The portable test parses invented entities only.

Runtime maps live under `docs/relation-maps/`; shared definitions may live in `docs/relation-maps/ontology/`. `sample/fictional-project.md` contains invented entities.

## Known host limits

The screen and agent edit the same Markdown file, but file access, action execution, and the shared SDK come from the CrewX host. A compatible CrewX CLI and SDK must be available to build the server bundle. `tsconfig.json` contains its own compiler options and does not extend the workspace root config.
