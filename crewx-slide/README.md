# CrewX Slide

![Slides editor showing a startup pitch cover slide and the list of nine slides](../screenshots/crewx-slide.png)

Creates and edits slide decks, imports and exports PPTX files, and can render a presentation preview.

Example requests:

- Create a five-slide deck for a fictional community garden launch.
- Add a comparison slide for three imaginary product concepts.
- Export the current fictional deck as a PowerPoint file.

Run `npm install`, `npm run build`, and `npm test` from this folder. Portable tests use a fictional deck brief. Build and runtime actions require the CrewX CLI and SDK supplied by a CrewX workspace.

Decks and imported assets are stored under the workspace's `apps/crewx-slide/data/` folder. `sample/fictional-brief.md` contains no real company or customer information.

## Known host limits

`crewx app build` and runtime actions require the CrewX CLI and SDK from the host workspace; no redistributable public SDK dependency was verified in the current package registry metadata. MP4 export also requires a compatible host FFmpeg installation with H.264 support.
