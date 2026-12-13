// What every menu of the editor toolbar contains. One definition feeds the menus, the 더보기 menu
// and the tests that prove nothing becomes unreachable when the toolbar is narrow.
//
// An entry is one of:
//   { cmd, copy, icon?, reasonCopy? }   a command (reasonCopy = disabled, with the reason shown)
//   { sub, copy, icon? }                opens a side popover: "shapes" | "lines" | "table"
//   { sep: true }                       a hairline
// `copy` and `reasonCopy` are keys of the window copy table (ui/copy.mjs); the menu is drawn with
// the host locale, so no wording lives here.
// Commands starting with "tool:" switch the drawing tool (tool:text, tool:shape:<id>, tool:line,
// tool:arrow); "table:<cols>x<rows>" inserts a table; everything else is a plain command.

export const MENUS = {
  file: [
    { cmd: "save", copy: "menu.save" },
    { cmd: "reload", copy: "menu.reload" },
    { cmd: "import", copy: "menu.import" },
    { cmd: "export", copy: "menu.export" },
    { cmd: "home", copy: "menu.home" },
  ],
  // Google order: tools first, a hairline, then the new slide. Slide operations live in 장.
  insert: [
    { cmd: "image", copy: "menu.image", icon: "image" },
    { cmd: "tool:text", copy: "menu.textBox", icon: "text" },
    { sub: "shapes", copy: "menu.shapes", icon: "shapes" },
    { sub: "table", copy: "menu.table", icon: "table" },
    { sub: "lines", copy: "menu.lines", icon: "line" },
    { sep: true },
    { cmd: "add-slide", copy: "menu.addSlide", icon: "add" },
  ],
  slide: [
    { cmd: "add-slide", copy: "menu.addSlide", icon: "add" },
    { cmd: "duplicate-slide", copy: "menu.duplicateSlide", icon: "copy" },
    { cmd: "delete-slide", copy: "menu.deleteSlide", icon: "delete" },
    { cmd: "move-up", copy: "menu.moveUp", icon: "up" },
    { cmd: "move-down", copy: "menu.moveDown", icon: "down" },
  ],
  design: [
    { cmd: "background", copy: "menu.background" },
    {
      cmd: "theme",
      copy: "menu.theme",
      reasonCopy: "menu.themeReason",
    },
  ],
  view: [
    { cmd: "present", copy: "menu.present" },
    { cmd: "fit", copy: "menu.fit" },
  ],
  ai: [
    { cmd: "read", copy: "menu.read" },
    { cmd: "snapshot", copy: "menu.snapshot" },
    { cmd: "help", copy: "menu.help" },
  ],
};

// Icons for entries that only get one inside 더보기 (their own menus stay plain words).
export const MORE_ICONS = {
  present: "present",
  fit: "fit",
  read: "view",
  snapshot: "snapshot",
  help: "help",
  background: "fill",
  redo: "redo",
  format: "format",
  export: "download",
  video: "video",
  save: "save",
};
