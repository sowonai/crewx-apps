# HTML Viewer

![HTML Viewer showing a volunteer sign-up mockup with a finished sticky note](../screenshots/html-viewer.png)

Shows the HTML reports, mockups and documents of a workspace inside CrewX. A person browses and searches approved documents, pins sticky notes on them and adds the view with its notes to the chat. An agent can open a document and read the finished notes. Documents are never edited.

Example requests:

- Show me the fictional onboarding mockup and keep it open while we talk.
- Read the sticky notes I finished on this page and apply them.
- Open the version of this mockup from my `worktree/new-header` work folder.

**Requirement: CrewX 0.9.0 is unsupported.** This App needs a CrewX release that supports its declared permissions (including `aiDocumentText` and `aiScreenCapture`) and keeps screen-only action restrictions.

Build and test from this folder with `npm install --include=dev`, `npm run build`, and `npm test`. The CrewX CLI builds the backend with its own SDK, and the screen bundle is built from the npm `@crewx/sdk` pinned in `package.json` (0.9.0). Tests and type checking use the installed SDK, so for them install the `@crewx/sdk` version that matches that CrewX release, together with its `better-sqlite3` peer dependency.

## Folder settings

The viewer lists the `.html` files directly inside each folder, not in deeper ones. `docs/wireframe/` is always listed. Add your own folders to `document-roots.json`, each with a `group` of `architecture` or `wireframe`; the defaults are `docs/architecture/` and `docs/prototypes/`. Without that file, `docs/architecture/` is listed. A configured folder that does not exist is skipped. Edits apply at the next listing, without a rebuild.

The viewer can display images referenced by approved documents when the CrewX Host permits access. Use this reference App in a test workspace with non-sensitive documents and images.

The `media.roots` list in `manifest.json` names the image folders. To change them, edit that list and `MEDIA_ROOTS` in `src/media-screen.ts` to match, then rebuild.

## Permissions

- **HTML documents:** list, open and read the documents of the folders above.
- **Send open document text to AI** and **screen capture for AI:** only for **Add to chat** and for agents reading notes or text.
- **Run on this PC** lets you open documents from approved folders in workspace git worktrees. For an agent to receive worktree document text or finished notes, also grant **Send open document text to AI** and approve the action if CrewX prompts you.

## Known host limits

Sticky notes are not saved to a file. They are lost when the App is closed or the page is reloaded, so add them to the chat first.

Work folders need git and are not available from a phone. A work-folder document cannot be captured or added to the chat. With the pinned `@crewx/sdk@0.9.0`, `npm run build` succeeds, but `npm test` fails the checks that load the manifest, and `npm run typecheck` reports that `readOnly` and `visibility` are unknown in `server.ts`. CrewX 0.9.0 is unsupported. Build and run this App only with a CrewX release that supports its declared permissions and preserves screen-only action restrictions in the generated backend. The SDK's terms of use are in the repository's third-party notices.
