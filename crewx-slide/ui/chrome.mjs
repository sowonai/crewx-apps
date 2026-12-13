/** Pure text rules for the editor chrome: the window title and the toolbar's save control. */
import { format } from "./copy.mjs";

/** The CrewX window frame shows this; empty keeps the App name alone (home screen, no open deck). */
export const windowTitle = (deck, active) =>
  active && deck?.metadata?.name ? String(deck.metadata.name).trim() : "";

const SAVE_STATES = [
  "saved",
  "dirty",
  "saving",
  "conflict",
  "pending",
  "failed",
];

/**
 * One control that shows the save state and saves when there is something to save.
 * `count` (slide count) is shown inline on wide toolbars and always kept in the tooltip.
 */
export function saveStatus({
  connected,
  deck,
  saveState,
  shareText = "",
  locale = "en",
}) {
  const t = (key, vars) => format(locale, key, vars);
  if (!connected)
    return {
      label: t("save.connecting"),
      count: "",
      title: t("save.connectingTitle"),
      ariaLabel: t("save.connecting"),
      icon: "dirty",
    };
  if (!deck)
    return {
      label: "",
      count: "",
      title: "",
      ariaLabel: t("save.save"),
      icon: "dirty",
    };
  const label = t(
    `save.${SAVE_STATES.includes(saveState) ? saveState : "saved"}`,
  );
  const count = t("save.count", { n: deck.slides.length });
  const parts = [label + count];
  if (saveState === "dirty") parts.push(t("save.hint"));
  if (shareText) parts.push(shareText);
  return {
    label,
    count,
    title: parts.join("\n"),
    ariaLabel: saveState === "dirty" ? t("save.dirtyAria", { label }) : label,
    icon: saveState === "saved" ? "saved" : "dirty",
  };
}
