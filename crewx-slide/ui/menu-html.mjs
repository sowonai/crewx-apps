// Markup of the menu rows and of the three side popovers (shape flyout, line list, table picker).
// Pure strings, so the structure can be tested without a browser.

import { icon } from "./icons.mjs";
import { SHAPE_GROUPS, LINE_TYPES } from "./shape-catalog.mjs";
import { TABLE_PICKER, tableLabel } from "./draw-tools.mjs";
import { format } from "./copy.mjs";

export const escapeHTML = (v) =>
  String(v).replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ],
  );

/** One row of a menu. `anyIcon`: the menu has icons, so rows without one keep the icon column. */
export function rowHTML(e, anyIcon, locale = "en") {
  if (e.sep) return '<div class="menu-sep" role="separator"></div>';
  const label = format(locale, e.copy),
    reason = e.reasonCopy ? format(locale, e.reasonCopy) : "";
  const mi = anyIcon
    ? `<span class="mi" aria-hidden="true">${e.icon ? icon(e.icon) : ""}</span>`
    : "";
  if (e.sub)
    return `<button type="button" role="menuitem" aria-haspopup="menu" aria-expanded="false" data-sub="${e.sub}">${mi}<span class="ml">${escapeHTML(label)}</span><span class="mk" aria-hidden="true">${icon("submenu")}</span></button>`;
  return `<button type="button" role="menuitem" data-command="${escapeHTML(e.cmd)}" ${reason ? "disabled" : ""}>${mi}<span class="ml">${escapeHTML(label)}${reason ? `<small>${escapeHTML(reason)}</small>` : ""}</span></button>`;
}

export function menuHTML(entries, locale = "en") {
  const anyIcon = entries.some((e) => e.icon);
  return entries.map((e) => rowHTML(e, anyIcon, locale)).join("");
}

/** Content of the side popover: "shapes" | "lines" | "table". `lastLine` marks the current line type. */
export function popoverHTML(kind, { lastLine = "line", locale = "en" } = {}) {
  if (kind === "shapes")
    return SHAPE_GROUPS.map(
      (g) =>
        `<div class="pop-group" role="group" aria-label="${escapeHTML(format(locale, g.copy))}"><div class="shape-grid" style="--cols:${Math.min(9, g.items.length)}">${g.items
          .map(
            (i) =>
              `<button type="button" role="menuitem" class="cell" data-pick="tool:shape:${i.id}" aria-label="${escapeHTML(format(locale, i.copy))}" title="${escapeHTML(format(locale, i.copy))}">${icon(i.icon)}</button>`,
          )
          .join("")}</div></div>`,
    ).join("");
  if (kind === "lines")
    return LINE_TYPES.map(
      (t) =>
        `<button type="button" role="menuitemradio" aria-checked="${t.id === lastLine}" data-pick="tool:${t.id}"><span class="mi" aria-hidden="true">${icon(t.icon)}</span><span class="ml">${escapeHTML(format(locale, t.copy))}</span><span class="mk" aria-hidden="true">${t.id === lastLine ? icon("check") : ""}</span></button>`,
    ).join("");
  const cells = [];
  for (let r = 1; r <= TABLE_PICKER.rows; r++)
    for (let c = 1; c <= TABLE_PICKER.cols; c++)
      cells.push(
        `<button type="button" class="tp-cell" data-c="${c}" data-r="${r}" aria-label="${tableLabel(c, r, locale)}" tabindex="-1"></button>`,
      );
  return `<div role="group" aria-label="${escapeHTML(format(locale, "shapes.tableSize"))}"><div class="tp-grid">${cells.join("")}</div><div class="tp-label" aria-live="polite"></div></div>`;
}
