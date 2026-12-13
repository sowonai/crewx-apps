// What the shape flyout and the line list offer. Data only: the UI renders it, the draw rules read
// it. A later change adds entries here; no screen code changes.
//
// Labels are copy keys (ui/copy.mjs), resolved with the host locale where they are shown.
//
// Only what the document model, the renderer and the PPTX export can represent is listed:
// `shape` is one of rect | roundRect | ellipse (lib/model.mjs), a line is `line`, and an arrow is a
// `connector` (a line with an arrow head at its end). Triangles, diamonds, callouts, equations,
// curved or L-shaped connectors, curves and free-draw lines are deliberately absent.

export const SHAPE_GROUPS = [
  {
    copy: "shapes.group",
    items: [
      {
        id: "rect",
        copy: "shapes.rect",
        shape: "rect",
        radius: 0,
        icon: "shape-rect",
      },
      {
        id: "roundRect",
        copy: "shapes.roundRect",
        shape: "roundRect",
        radius: 9,
        icon: "shape-roundRect",
      },
      {
        id: "ellipse",
        copy: "shapes.ellipse",
        shape: "ellipse",
        radius: 0,
        icon: "shape-ellipse",
      },
    ],
  },
];

export const LINE_TYPES = [
  { id: "line", copy: "shapes.line", type: "line", icon: "line" },
  { id: "arrow", copy: "shapes.arrow", type: "connector", icon: "arrow" },
];

export const shapeItem = (id) =>
  SHAPE_GROUPS.flatMap((g) => g.items).find((i) => i.id === id);
export const lineType = (id) => LINE_TYPES.find((l) => l.id === id);
