// The editor toolbar is one row. When the window is too narrow the screen takes things off the row
// step by step ("levels"); 더보기 then lists exactly what left, so nothing becomes unreachable.
//
// Level 0 shows everything. Each item has the level from which it is hidden (`hideAt`). The screen
// measures the real row, so the same rules fit any font and any window width.
//
//   1  labels: 발표 / PPTX 저장 / 서식 become icons, the slide count leaves the save button
//   2  디자인, 보기 (더보기 takes their place)   3  AI 도움   4  the tool icons (삽입 still offers every tool)
//   5  삽입, 장               6  새 장, 다시 실행    7  the save label (icon only)
//   8  서식, 발표, PPTX 저장 (very narrow frames)

import { MENUS, MORE_ICONS } from "./menus.mjs";

export const FIT_MAX = 8;

// `menu`: all entries of that menu go to 더보기; `entries`: this item's own entries.
export const FIT_ITEMS = [
  { id: "labels", hideAt: 1 },
  { id: "design", hideAt: 2, menu: "design" },
  { id: "view", hideAt: 2, menu: "view" },
  { id: "ai", hideAt: 3, menu: "ai" },
  { id: "tools", hideAt: 4 },
  { id: "insert", hideAt: 5, menu: "insert" },
  { id: "slide", hideAt: 5, menu: "slide" },
  { id: "new-slide", hideAt: 6 },
  { id: "redo", hideAt: 6, entries: [{ cmd: "redo", copy: "menu.redo" }] },
  { id: "save-label", hideAt: 7 },
  {
    id: "format",
    hideAt: 8,
    entries: [{ cmd: "format", copy: "menu.format" }],
  },
  {
    id: "present",
    hideAt: 8,
    entries: [{ cmd: "present", copy: "menu.present" }],
  },
  {
    id: "export",
    hideAt: 8,
    entries: [{ cmd: "export", copy: "menu.export" }],
  },
  { id: "video", hideAt: 8, entries: [{ cmd: "video", copy: "menu.video" }] },
];

export const isHidden = (item, level) => level >= item.hideAt;

/** Smallest level at which the row fits; `overflowsAt(level)` measures the real toolbar. */
export function chooseLevel(overflowsAt, max = FIT_MAX) {
  for (let level = 0; level <= max; level++)
    if (!overflowsAt(level)) return level;
  return max;
}

/** Entries of the 더보기 menu at a level, in toolbar order, with a hairline between menus. */
export function moreEntries(level) {
  const order = ["insert", "slide", "design", "view", "ai"],
    byId = (id) => FIT_ITEMS.find((i) => i.id === id),
    groups = [];
  for (const id of order) {
    const item = byId(id);
    if (item && isHidden(item, level)) groups.push(MENUS[item.menu]);
  }
  const own = FIT_ITEMS.filter((i) => i.entries && isHidden(i, level)).flatMap(
    (i) => i.entries,
  );
  if (own.length) groups.push(own);
  const out = [],
    seen = new Set();
  for (const g of groups) {
    if (out.length) out.push({ sep: true });
    for (const e of g) {
      // A command offered by two menus (새 장) appears once.
      if (e.cmd) {
        if (seen.has(e.cmd)) continue;
        seen.add(e.cmd);
      }
      out.push(
        e.cmd && MORE_ICONS[e.cmd] ? { ...e, icon: MORE_ICONS[e.cmd] } : e,
      );
    }
  }
  // No hairline at an end or twice in a row.
  return out.filter(
    (e, i) =>
      !e.sep ||
      (i > 0 && i < out.length - 1 && !out[i - 1].sep && !out[i + 1].sep),
  );
}
