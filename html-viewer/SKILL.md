---
name: crewx-app-html-viewer
description: "Use when the user wants to show, check or clear an approved HTML report, mockup or document in the HTML Viewer App, asks which document is open there, asks for finished sticky-note text, or asks for text from a work-folder document. The CrewX Host handles original-document permissions, listing and selection. Agents read notes and work-folder text through bounded App actions."
---

# HTML Viewer

CrewX 0.9.0 is unsupported. This App needs a CrewX release that supports its declared permissions and keeps screen-only action restrictions.

**Use when** the user asks to show, check or clear an approved HTML document, or which document is open. The viewer shows one server-approved workspace document. The original file is read-only: the viewer never edits or saves it.

Links to other documents are followed inside the viewer, and only documents in the approved listing can open. A link to an unlisted document stays on the current page and shows a status message.

## What the user asks → what you do

| The user wants | You do |
|---|---|
| A document shown, and you hold its approved `documentId` and `fileName` from a listing in this conversation | `select` |
| A document whose listing has no `fileName` | `selectUnnamed` with its `documentId` |
| A mockup you made or changed in a git worktree shown | Follow **Show a mockup from a work folder** below. `listDocuments` holds only the original documents |
| The viewer cleared | Ask the person to choose **Clear selection** in the viewer |
| To know what is open | `crewx app state <instanceId>`, read `documentId` and `documentName` |
| A document you know by name or path, with no approved id from this conversation | Run `listDocuments` below and take the `id` and `name` of the listed entry whose `name` matches exactly. If several entries share the name, ask the person to choose in **Browse documents**. Never derive an id from a path or title. If the list does not show it, say the document is not approved. If Host permissions deny the list, direct the person to **CrewX Host → App permissions**. Open the viewer only if this conversation has no instanceId. After a person's choice, run `crewx app state <instanceId>`; do not call `select` again for that same selection. |
| Finished sticky-note text for the document open now | Run `readOpenNotes` as described below, after refreshing `crewx app state`. It returns text only, not a picture or unfinished draft |
| A work-folder document's text | Run `readWorkDocumentText` with its current `documentId`. It returns at most 128 KiB and says if it was cut |
| A picture of an original document with its notes | `captureFeedback`, under **Capture the original document** below, only from a viewer this task reports as callable and when the Host permits it |
| Sticky notes to be added to the chat | For an original document, ask the person to press **Add to chat** in the viewer themselves; it needs the AI permissions for document text and screen. For a work-folder document it is not available yet. You can read finished note text with `readOpenNotes`; do not try to send or append notes yourself |

## Commands

```bash
crewx app open crewx-app-html-viewer     # only when this conversation has no instanceId yet
crewx app run <instanceId> listDocuments --input '{}'
crewx app run <instanceId> select --input '{"documentId":"<approved id>","documentName":"<fileName as listed>"}'
crewx app run <instanceId> selectUnnamed --input '{"documentId":"<approved id>","documentName":null}'
crewx app state <instanceId>
crewx app run <instanceId> readOpenNotes --input '{"documentId":"<id from state>"}' --request-id <new id>
crewx app receipt <receiptId> --wait=60
crewx app run <instanceId> readWorkDocumentText --input '{"documentId":"<work document id from state>"}' --request-id <new id>
crewx app run <instanceId> captureFeedback --input '{"documentId":"<summary.documentId>","viewRef":"<viewRef from the feedback block>","expectedAnnotationRevision":"<summary.modelRevision>"}' --request-id <new id>
```

- `<instanceId>`: reuse the one this conversation already has, whether the person gave it or an earlier `crewx app open` here returned it. Angle brackets are placeholders, not values.
- `<approved id>` and `<fileName as listed>` come from the `listDocuments` result in this conversation, or from a listing the person gave you. Never invent an id or take a name from a title. Keep the basename's letters, case and extension exactly (`Architecture.HTML` stays `Architecture.HTML`).
- `listDocuments` returns approved `documents` with `id` and a safe basename `name` (`null` if it cannot be shown). With current **Send open document text to AI** permission, a listing can also include `title`. The selection receipt returns the Host’s canonical `documentName`. CrewX rechecks permission when the task reads a receipt.
- Approved documents are the direct `.html` children of the roots in `apps/html-viewer/document-roots.json`, plus the base folder `docs/wireframe`. An absent file keeps `docs/architecture`. An empty list keeps only the base folder. Do not say you can browse other workspace files.
  A configured folder absent from disk is omitted from the list and is not reported as an error.
- Listing and selecting require an active instance bound to a trusted human Host and its current **HTML document** permission. They also follow the task approval flow below. On `CAPABILITY_DENIED`, `APP_PERMISSION_DENIED` or `APP_PERMISSION_HOST_REQUIRED`, ask the person to open this instance in CrewX and check **App permissions**. Use only the approved list.
- The Host intercepts these action IDs for original documents; App code reads files only for the work folder actions below. The screen keeps the same Host-only shapes for `confirmDiscard {}` and chunked `readDocument`, `readAsset` and `readAssets`; agents do not call those operations.

## Show a mockup from a work folder

A work folder is a git worktree inside this workspace. Its documents are not in the original list until they are merged. After you make or change a mockup in a worktree, committed or not, run one action:

```bash
crewx app run <instanceId> openWorkDocument --input '{"place":"worktree/<name>","relativeName":"docs/wireframe/<file>.html"}'
```

- `place` is the worktree's path from the workspace, exactly as `listWorkFolders` returns it. An absolute path and `..` are refused. `relativeName` is the file's path inside that worktree.
- Success answers `documentId`, `documentName` and `place`. Check that `place` is the worktree you asked. The viewer opens inside that folder. Running it again for the open document makes the viewer read it again; with sticky notes on it, the person is told the file changed and refreshes when ready.
- Save a mockup directly under an approved root (for example `docs/wireframe/name.html`); a file in a deeper folder of a root is not listed. The approved roots are read from the original workspace's `document-roots.json`, never from the branch.

If it fails, report the code. Never select the original document in place of yours.

| Code | Meaning |
|---|---|
| `PLACE_NOT_FOUND` | No registered worktree inside the workspace has this path. It may have been removed |
| `FOLDER_INVALID`, `REFERENCE_INVALID` | An absolute path or `..` |
| `DOCUMENT_NOT_FOUND` | The folder does not list this file under an approved root |
| `GIT_UNAVAILABLE` | git was not found at a standard location |
| `PLACE_CHECK_FAILED` | git failed or timed out. Retry; conclude neither "no work folders" nor "folder gone" |

**Run on this PC** lets you open documents from approved folders in workspace git worktrees. For an agent to receive worktree document text or finished notes, also grant **Send open document text to AI** and approve the action if CrewX prompts you. Work folder actions run the App program on the PC; without that permission, or from a phone, only original documents work. Agent calls to `readOpenNotes` and `readWorkDocumentText` require the normal action approval (`agentAccess: approval_required` unless an existing approval covers the call), PC `localExecution`, and **Send open document text to AI** (`aiDocumentText`). Without the AI text permission, the Host may return a receipt without the action result. Tell the person to enable **Send open document text to AI** in App permissions, then retry with a new request id. These actions do not use the Host's `htmlDocuments` document-read route.

To look first: `listWorkFolders '{}'` gives the folders; `{"changesOf":["worktree/<name>"]}` (at most 8) adds their changed documents. `listWorkDocuments` takes `{"place":…}` for one folder's documents or `{"documentId":…}` to tell which folder a saved selection belongs to (`gone: true` with `originalRelativeName` when the folder was removed). A `changed` value of `null` or `status: "unknown"` means the check could not tell, not "unchanged". An agent gets file names, not page titles.

**Before you edit a file you saw in the viewer:** an original and a work folder document carry the same `documentName`. Call `listWorkDocuments` with the `documentId` from `crewx app state`. An answer with `place` and `relativeName` is that file inside that folder; `DOCUMENT_NOT_FOUND` for an id you got from `listDocuments` means it is the original.

Limits to mention when they apply: an image that a script creates after the page loads may be missing in a work folder document, a branch stacked on another branch also lists the lower branch's changed documents, and a picture of a work-folder document is not available yet.

**Add to chat and `captureFeedback` are for original documents.** They work after the person allows this App to send document text and the screen to the AI in App permissions. They are not available for a work-folder document yet; never substitute the original document's picture. `readOpenNotes` returns completed note text for both.

**An older CrewX** does not let the person allow AI sharing for an App with its own program. There **Add to chat** stays off with its reason, `captureFeedback` is refused, and agent reads return only a receipt. If the person cannot turn the permissions on, tell them to update CrewX; do not ask again.

## Read finished note text (`readOpenNotes`)

After the person presses **Done**, read the current document state first, then call the App action with exactly that `documentId`:

```bash
crewx app state <instanceId>                                      # read documentId/documentName first
crewx app run <instanceId> readOpenNotes --input '{"documentId":"<id from state>"}' --request-id <new id>
crewx app receipt <receiptId> --wait=60                            # only when run returned a receipt
```

The result has `documentId`, `documentName`, `place` (`null` for an original), `documentVersion`, `noteRevision`, `handedOverAt` and completed `notes`. It omits unfinished note drafts, drawings, positions and images. If it returns `OPEN_NOTES_UNAVAILABLE`, the screen has not handed notes over; if it returns `OPEN_NOTES_PENDING`, the current handoff is running or its final write failed; wait about two seconds and read once more. An agent's own call can collide with the handoff (`REVISION_CONFLICT`); the screen repeats a failed handoff up to three times.

**These are not necessarily the notes on the screen now.** They are the record the screen last handed over. Say they are the notes "as of <time>", using `handedOverAt` (ISO time, UTC; give it in the person's local time). Reading again does not change that time. If the person says a note is missing, wait a moment and read again with a new request id. If it is still missing, ask them to press **완료** (**Done**) on that note again, then read once more.

**Known limit:** if the first request of a handoff never reaches the App program, the previous record, including an empty one, is still returned as current until a repeat gets through, and stays so if every repeat fails. The screen then says the notes could not be handed over. So when the person has just written or changed a note, check the time and ask them before treating the answer as complete.

For any other error, report the code and ask the person to press **Done** or wait for the handoff, then retry with a new request id. `OPEN_NOTES_STALE` means the document changed; refresh state. `OPEN_NOTES_DISCARDED` means those notes were discarded. Never turn an error into an empty-note answer.

For work-folder source text, call `readWorkDocumentText` with the work document id from `crewx app state`. Its `text` is limited to 128 KiB; `truncated`, `size` and `documentVersion` describe the complete file. A picture of a work-folder document is not available yet. If the Host returns only a receipt, report that the person must enable **Send open document text to AI** in App permissions before you can read the result.

## Capture the original document (`captureFeedback`)

This is the picture route for an original document. When the Host permits it, it returns one PNG of the loaded viewport and can include full feedback text from the same revision. It changes nothing: it sends nothing to the chat and clears no note. Use `readOpenNotes` for finished note text; work-folder pictures are not available yet.

**Discover the view.** Your task prompt has a block `crewx-html-viewer-feedback/v1`. Use a viewer entry only when all of these hold:
- `status` is `ready` and `capability` is `native`;
- it has a `viewRef` (an entry with `summaryOmitted: true` or no `viewRef` is not callable);
- the `viewRef` came from this task's prompt. Never reuse one from another task, another conversation or an earlier answer, and never guess one.

If the entry is `hidden`, `expired`, `stale`, `unknown`, `ambiguous` or `unsupported`, do not call. Say which, and ask the person to show or reopen the document. If several viewers are listed and you cannot tell which one the person means, ask.

**Refresh the state first.** `crewx app state <instanceId>` may include a top-level `feedback` field. Read `feedback.summary.documentId` and `feedback.summary.modelRevision` from it, and use them as the call's `documentId` and `expectedAnnotationRevision`. The counts in it are last known and may lag by up to 750 ms; a summary with zero marks is not proof there is no feedback, so still make the call. `feedback` never gives you a `viewRef`. If `summary.unfinishedInput` is `true`, the person is still writing a note or a description: ask them to press **Done** or **Apply** first.

**Call it.** `crewx app run <instanceId> captureFeedback --input '<JSON>' --request-id <new id>`, with exactly the three keys `documentId`, `viewRef` and `expectedAnnotationRevision`. Then `crewx app receipt <receiptId> --wait=60` until it settles. Do not put a request id in the body.

**Answer by the result.** Success is `succeeded`, with `result.status`, `result.text`, `result.coverage`, `result.excluded` and a local PNG path. Report only what the result says:
- `result.text` is the complete feedback: every note with its number and full body, the description, and the marks that are not in the picture. Quote notes from this text, not from the picture.
- `excluded` lists the marks the picture does not show, with `kind` (`note`) and `reason` (`offscreen`, `partial` or `uncertain`). Say they are not in the picture.
- Counts describe sticky notes only. Pen/highlighter/arrow/rectangle marks are no longer part of the product: old stored ink is not shown, counted or exported, so do not name one.

**The image step is explicit.** A PNG path alone is not image delivery. A delivered picture comes with its validated local path, pixel size, byte count and SHA-256; if the output has no `image` field, no pixels arrived. The pixels are not in your context until you open the file. Open the exact printed path with your image-reading tool before you describe any mark: Claude uses `Read` on the path, and Codex uses `view_image`. If you have no such tool, say that you could not see the picture. Do not infer it from the path, the counts or the text. Quoting a note never needs the picture: take its words from `result.text`.

**Failures.** Report the code. Then:

| Code | Meaning | What you do |
|---|---|---|
| `NO_FEEDBACK` | No completed feedback; the view stays open | Tell the person there is nothing to capture yet |
| `BUSY` | The person is still writing a note, or a transfer or capture is running | Ask the person to finish. Retry with the current revision only after they confirm |
| `STALE` | The revision or the view changed | Run `crewx app state` for the new `summary.modelRevision`. Retry once with a new request id, only if the same `viewRef` is still callable. Otherwise ask the person to send again |
| `NOT_VISIBLE`, `OCCLUDED` | The document is not on screen | Ask the person to bring it into view |
| `VIEW_NOT_OPEN`, `SOURCE_MISMATCH` | The document in the call is not the open one | Refresh the state; do not guess another document |
| `CAPTURE_ACTIVATION_REQUIRED` | A browser tab captures only with the person's own click | Ask the person to press **Add to chat** in the viewer, which they do themselves. Do not retry the call |
| `VIEW_TOOL_UNAVAILABLE` | The viewer or the Host is older than this capture | Say an update is needed. Never reload the person's open window |
| `TOO_LARGE` | The picture or the text is over its limit | Tell the person; ask for fewer or smaller marks |
| `VIEW_CALL_TIMEOUT`, `CAPTURE_INVALID` | The capture failed | Report it. Retry at most once, with a new request id |
| `IMAGE_EXPIRED`, `IMAGE_DOWNLOAD_FAILED`, `IMAGE_WRITE_FAILED` and the other `IMAGE_*` codes | The text is kept, but no picture was delivered | See **Picture not delivered** below |

**Picture not delivered.** `IMAGE_EXPIRED` means the server no longer holds the picture. The same receipt never recaptures: do not run the capture again with its `--request-id`, and do not treat an old PNG path as the picture. The text on that receipt is still valid. To get the picture again, run `crewx app state <instanceId>` and check the viewer entry in this task's prompt. Send one new request, with a new `--request-id`, only while that entry is still `ready`, `native` and carries the same `viewRef`, using the `documentId` and `modelRevision` from the loaded summary. If the view or the summary is no longer available, report that and do not substitute another view. The CLI never starts a new capture on its own.

**Unknown outcome.** If `crewx app run` exits 14 (the outcome is unknown), retry the identical command once with the same `--request-id`, which returns the same receipt. If it is still unknown, recover the receipt with `crewx app receipt <receiptId>`. Keep the original request id and receipt until the outcome is known; do not start a new capture for it. A second unknown outcome: report it as unknown, with the `requestId`. Do not report success or failure.

## Approval: the action may wait for the person

Read the action's `agentAccess` in `crewx app state <instanceId>` before you call it. `allowed` can run. `approval_required` needs the person's approval, unless an approval that already covers this call is in place, and then the call runs at once. `denied` must not run. Whether a call exits 8 depends on that access, so read the exit code rather than assuming it.

Exit 8 means pending, not done:
1. Keep this turn running: ending it cancels the request. Do not call the action again, and do not ask the person in chat to approve it again. The App window shows the request, and stderr says when it expires.
2. Run `crewx app receipt <receiptId> --wait=60`, and again on exit 124, until it settles. Report success only for `succeeded`. `rejected`, `failed`, `conflicted` and `expired` are not done: report that outcome with the `receiptId`.

Exit 14 means the outcome is unknown:
- `run`: retry the identical command once, adding `--request-id <requestId from its JSON output>`.
- `receipt` or any other command: retry the identical command once, without `--request-id`. Only `run` takes that flag.
- If it is still unknown, report `server response delayed, outcome unknown` with the `requestId` or `receiptId`. Do not report success or failure.

Exit 4 means the action failed: do not retry it. The one exception is `captureFeedback`, and only for the codes its table above names: a new request id after `STALE`, after `VIEW_CALL_TIMEOUT` or `CAPTURE_INVALID` (at most once), and after `IMAGE_EXPIRED` only as the picture section says. Any other code is reported, not retried. Exit 5 means an agent may not run it. Exits 3, 9, 10 and 11 mean the App route is unavailable: do not click the screen, use CUA or open another browser. Report it, with the `receiptId` if you have one. You cannot approve for the person.

## Results and what they prove

- The person can select or clear a document in the Host screen. An approved task can also select a document. `crewx app state <instanceId>` proves the selection pair is saved; it does not prove the document rendered or that a note or chat attachment shows it. Report it as "selection saved". Ask the person to look at the screen only when visual judgment or a person-only action is needed.
- A pair with `documentName: null` is valid for an unnamed document. Do not call a pair old unless you know it came from an older save.
- Sticky notes and draft text are not saved. They live only in the open screen. A sticky note stays visible while its position is checked; if its place remains uncertain, it is still kept on screen but left out of feedback images. **Refresh document** keeps notes visible at their last positions, but the viewer can no longer confirm those positions against the reloaded page, so captured images leave them out until the person chooses new positions. While the document stays open, notes follow a page element when the viewer can track its position. In parts of a page that scroll independently and cannot be tracked, notes stay at their last positions and may no longer line up. Replacing the document or fully reloading the App or window ends this in-memory session and removes them. Do not promise they survive those actions.
- While a document is open, the screen also keeps a count-only summary of the person's sticky notes in its model context: how many notes there are and roughly where they are on the page. It has no note text and no picture, and it sends nothing to the chat. Take the feedback content only from what the person adds with **Add to chat**.
- A sticky note can be folded to a numbered pin and unfolded again. Folding changes only how the screen shows it. Its full text still goes into **Add to chat**.
- A sticky note's numbered pin is what the note points at. The person can drag the pin to another element, or focus it and press Enter to move it with the arrow keys, to change the target. Its card can also be dragged away from the pin. The PNG draws each card where the screen shows it, with the same size, the same lines, the same `#number` header, a leader to its numbered pin and the pin itself, so match the numbers when you read the text. A card shows up to eight lines; a longer note ends in `…` on the card, and its whole text is in the feedback text. Folding or hiding a note never removes its text from the PNG or the description.
- After a document file changes, the open viewer keeps the content it loaded until the document is selected again (it then reads it again, or, with sticky notes on it, shows that the file changed) or refreshed. To refresh without selecting, ask the person to press **Refresh document** (**문서 새로고침**). **Refresh list** (**목록 새로고침**) rereads only the list: it never reloads the open document or drops a note.

## Never call

`clear` and `confirmDiscard` are human Host actions. `readDocument`, `readAsset` and `readAssets` deliver bytes to the screen. Use the Host’s separate **Send open document text to AI** flow for the current document’s text. Capture for **Add to chat** and draft-append are also screen requests. For agent capture use `captureFeedback`, above.

The person uses the top bar of the open document: **Sticky note** in the bar, and **Add to chat** (**대화에 추가**) in the **More** (⋯) menu. Placing a note captures nothing. Adding captures the current document view once, when the person presses it, then puts the feedback text and a PNG in the chat draft. The agent's `captureFeedback` gives you the same kind of picture for a question, and never adds it to the chat. The PNG holds only the notes that are placed and fully visible; every other note is listed in the text as not shown in the image. It does not send the message. Where the Host cannot capture, Add to chat is disabled with its reason and notes still work; where it cannot append, Add to chat is disabled; then say so. An older CrewX Host that has no loaded-view binding asks for an update before Add to chat is offered; the notes stay on screen.

## Images

The viewer can display images referenced by approved documents when the CrewX Host permits access. Use this reference App in a test workspace with non-sensitive documents and images.

Images in the declared roots (`manifest.json` `media`: `docs/wireframe`, `docs/architecture`, `docs/prototypes`) load by signed URL when the Host permits it, including images scripts create later. A raster the document names and the Host refuses is read once on the base64 path. An image the Host refuses is left absent, and a script literal or `data-*` value the Host refuses is not read at all. Known limits: a runtime `style.backgroundImage` url is not covered; a symlinked raster asset, a document or asset outside the roots, and an SVG while `image-svg` is off keep the base64 path; a refused SVG is absent once the Host has signed an image of the document, and where the Host signs nothing (a remote screen) it keeps its base64 copy, and a refused raster then costs one more read. Signed URLs never reach App state, model context, captures or logs.
