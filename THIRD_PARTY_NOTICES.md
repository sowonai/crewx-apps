# Third-Party Notices

The repository's MIT license covers CrewX Apps source authored for this repository. Bundled libraries, packages, and image content remain under their own licenses. Versions below are the resolved or pinned versions used to prepare the staged Apps; `node_modules`, build bundles, and generated UI files are not included unless noted.

## License notes

- **OK — unmodified dependency, MPL-2.0 file-level copyleft.** `@resvg/resvg-js` 2.6.2 is an external npm dependency used by CrewX Slide; it is not vendored or modified here.
- **`@crewx/sdk`: free to use in CrewX Apps, not MIT.** Travel Map and HTML Viewer use its public npm `./app-ui` export as a build dependency. SowonLabs permits anyone to use the SDK free of charge to build and run CrewX Apps, including commercial Apps, and to distribute the SDK code included in an App as part of that App. The SDK may not be redistributed or sold on its own, and it is provided "as is", without warranty. The npm metadata of 0.9.0 still says `UNLICENSED`; later releases will carry these terms in their own `LICENSE` file.
- **Workout Log illustrations: CC BY-SA 4.0.** The embedded exercise picture block in `workout-log/ui/index.html` comes from Workout Guide and includes vector-traced Everkinetic adaptations. The attribution, source mapping, license, and change description are in `workout-log/PICTURES.md`. This content is not covered by the repository's MIT license.

## Travel Map

| Package | Version | License | Use |
|---|---:|---|---|
| `@crewx/sdk` | 0.9.0 | CrewX SDK terms (see License notes) | Build-time browser App UI helper import; generated output is not committed |
| `@modelcontextprotocol/client` | 2.0.0 | MIT | Build/runtime protocol support |
| `@modelcontextprotocol/core` | 2.0.0 | MIT | Build/runtime protocol support |
| `@modelcontextprotocol/ext-apps` | 2.0.3 | MIT | App screen integration |
| `esbuild` | 0.28.2 | MIT | Screen build |
| `typescript` | 5.9.3 | Apache-2.0 | Type checking |

No travel photos or other third-party image assets are included.

## Workout Log

| Package | Version | License | Use |
|---|---:|---|---|
| `esbuild` | 0.28.2 | MIT | Screen build helper |

The 302 embedded exercise illustrations are CC BY-SA 4.0 content from Workout Guide, including adaptations of Everkinetic drawings. See `workout-log/PICTURES.md` for creators, source links, license, and changes.

## CrewX Slide

| Package | Version | License | Use |
|---|---:|---|---|
| `@resvg/resvg-js` | 2.6.2 | MPL-2.0 | SVG rendering; unmodified external dependency |
| `image-size` | 2.0.4 | MIT | Image dimension parsing; pinned by the App package override |
| `fast-xml-parser` | 5.11.2 | MIT | PPTX XML parsing |
| `fflate` | 0.8.3 | MIT | ZIP/PPTX handling |
| `pptxgenjs` | 4.0.1 | MIT | PPTX generation |
| `@modelcontextprotocol/ext-apps` | 1.7.5 | MIT | App screen integration |
| `@modelcontextprotocol/sdk` | 1.29.0 | MIT | App protocol support |
| `esbuild` | 0.27.7 | MIT | Screen and worker build |
| `jsdom` | 26.1.0 | MIT | Test support |
| `mermaid` | 11.12.0 | MIT | Diagram rendering support |
| `prettier` | 3.8.3 | MIT | Development tooling |
| `typescript` | 5.9.3 | Apache-2.0 | Type checking |
| `zod` | 3.25.76 | MIT | Schema validation |

`crewx-slide/ui/icons.mjs` includes Material Symbols path data, Copyright © Google LLC, from the [Google Material Design Icons project](https://github.com/google/material-design-icons). The project licenses these icons under Apache-2.0; the full license text is included at [`LICENSES/Apache-2.0.txt`](LICENSES/Apache-2.0.txt).

The App can invoke an FFmpeg executable supplied by the host for optional MP4 export. FFmpeg is not bundled; the applicable license depends on the host's build.

## Spreadsheet

| Package | Version | License | Use |
|---|---:|---|---|
| `@ironcalc/nodejs` | 0.9.1 | MIT OR Apache-2.0 | Workbook calculation |
| `@ironcalc/wasm` | 0.9.1 | MIT OR Apache-2.0 | Browser workbook engine |
| `@ironcalc/workbook` | 0.9.1 | MIT OR Apache-2.0 | Workbook UI |
| `fflate` | 0.8.2 | MIT | XLSX archive handling |
| `i18next` | 26.4.2 | MIT | Localization |
| `lucide-react` | 1.49.0 | ISC | Icons |
| `react` | 19.3.1 | MIT | UI framework |
| `react-dom` | 19.3.1 | MIT | React rendering |
| `react-i18next` | 17.0.15 | MIT | React localization |
| `@modelcontextprotocol/ext-apps` | 1.7.5 | MIT | App screen integration |
| `@modelcontextprotocol/sdk` | 1.29.0 | MIT | App protocol support |
| `esbuild` | 0.27.7 | MIT | Screen build |
| `exceljs` | 4.4.0 | MIT | Fictional sample workbook generator |
| `zod` | 3.25.76 | MIT | Schema validation |

## Timetable

| Package | Version | License | Use |
|---|---:|---|---|
| `@modelcontextprotocol/ext-apps` | 1.7.5 | MIT | App screen integration |
| `@modelcontextprotocol/sdk` | 1.32.2 | MIT | App protocol support |
| `esbuild` | 0.25.12 | MIT | Screen build |
| `typescript` | 5.9.3 | Apache-2.0 | Type checking |

## Relation Map

| Package | Version | License | Use |
|---|---:|---|---|
| `@dagrejs/dagre` | 3.1.1 | MIT | Graph layout |
| `@modelcontextprotocol/ext-apps` | 2.0.4 | MIT | App screen integration |
| `@modelcontextprotocol/sdk` | 1.32.2 | MIT | App protocol support |
| `@types/node` | 22.20.8 | MIT | Type definitions |
| `esbuild` | 0.28.2 | MIT | Screen build |
| `jsdom` | 26.1.0 | MIT | Test support |
| `typescript` | 5.9.3 | Apache-2.0 | Type checking |

## HTML Viewer

All source in `html-viewer/`, including `src/measurement-producer.generated.ts` and `lib/work-folders.ts`, is CrewX-authored and licensed under the MIT license.

| Package | Version | License | Use |
|---|---:|---|---|
| `@crewx/sdk` | 0.9.0 | CrewX SDK terms (see License notes) | Screen build uses this npm package; the backend build uses the SDK of the CrewX CLI; tests and type checking use the installed SDK. Generated output is not committed |
| `@modelcontextprotocol/ext-apps` | 1.7.5 | MIT | App screen integration |
| `@modelcontextprotocol/sdk` | 1.29.0 | MIT | App protocol support |
| `@types/jsdom` | 28.0.0 | MIT | Type definitions |
| `@types/node` | 22.20.8 | MIT | Type definitions |
| `jsdom` | 28.1.0 | MIT | Test support |
| `typescript` | 5.9.3 | Apache-2.0 | Type checking |
| `vite` | 6.4.6 | MIT | Screen build |
| `vite-plugin-singlefile` | 2.3.4 | MIT | Single-file screen output |
| `vitest` | 3.2.4 | MIT | Test runner |
| `zod` | 3.25.76 | MIT | Schema validation |

Tests with a matching CrewX SDK also load its `better-sqlite3` peer dependency (MIT), which is not declared or included here.

## CrewX host dependencies

The CrewX CLI and shared App builder remain host-supplied. Travel Map and HTML Viewer declare the public `@crewx/sdk@0.9.0` package for their browser helper import; its license metadata is recorded above.
