/** Save dirty editor state first, then start against only the acknowledged version. */
export async function exportWithSavedVersion({
  deckId,
  dirty,
  save,
  currentVersion,
  start,
}) {
  if (dirty) await save();
  const expectedVersion = currentVersion();
  if (typeof deckId !== "string" || !deckId || typeof expectedVersion !== "string" || !expectedVersion)
    throw new Error("VIDEO_VERSION_REQUIRED");
  return start({ deckId, expectedVersion });
}
