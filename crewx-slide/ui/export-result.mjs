import { format, hasCopy } from "./copy.mjs";

// Capture the completed artifact, not the mutable current deck. This action catches
// only reveal errors so guarded's save/error handling never alters the saved result.
// `locale` is read when the button is drawn (label) and again when it runs (feedback), so a host
// language change in between is followed.
export function exportRevealAction(
  { deckId, exportId, fileManager },
  run,
  feedback,
  locale = () => "en",
) {
  const input = Object.freeze({ deckId, exportId });
  const t = (key, vars) => format(locale(), key, vars);
  return {
    label: t(
      fileManager === "Finder" || fileManager === "Explorer"
        ? `export.reveal.${fileManager}`
        : "export.reveal.generic",
    ),
    run: async () => {
      feedback(t("export.opening"));
      try {
        const r = await run("reveal_export", input);
        feedback(r.opened ? t("export.opened") : t("export.notOpened"));
      } catch (e) {
        feedback(
          hasCopy(`export.errors.${e.code}`)
            ? t(`export.errors.${e.code}`)
            : t("export.failed"),
        );
      }
    },
  };
}
