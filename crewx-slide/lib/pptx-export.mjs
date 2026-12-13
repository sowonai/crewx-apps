import PptxGenJS from "pptxgenjs";
import { validateDeck, textStyle, diagnostics } from "./model.mjs";
import { normalizeDrawingIds } from "./pptx-package.mjs";
export const pxToInch = (v) => v / 96;
export const pxToPt = (v) => v * 0.75;
export const emuToPx = (v) => Number(v) / 9525;
export async function exportPptx(deck, assets = {}) {
  validateDeck(deck);
  const ppt = new PptxGenJS();
  ppt.defineLayout({
    name: "CUSTOM",
    width: pxToInch(deck.canvas.width),
    height: pxToInch(deck.canvas.height),
  });
  ppt.layout = "CUSTOM";
  ppt.author = "CrewX";
  ppt.subject = deck.metadata.description;
  ppt.title = deck.metadata.name;
  ppt.lang = "ko-KR";
  const warnings = [
    "Fonts are not embedded. Check the installed fonts and PowerPoint line breaks.",
    ...(deck.importReport ?? []).map((r) => r.message),
  ];
  for (const s of deck.slides) {
    const slide = ppt.addSlide();
    slide.background = { color: s.background.slice(1) };
    for (const e of [...s.elements].sort((a, b) => a.zOrder - b.zOrder)) {
      const st = { ...textStyle, ...e.style },
        b = e.bounds,
        opts = {
          x: pxToInch(b.x),
          y: pxToInch(b.y),
          w: pxToInch(b.w),
          h: pxToInch(b.h),
          rotate: (e.rotation + 360) % 360,
          objectName: e.id,
        };
      const font = {
        fontFace: st.fontFamily,
        fontSize: pxToPt(st.fontSize),
        bold: st.fontWeight >= 600,
        italic: !!st.italic,
        align: st.align,
        color: st.color.slice(1),
        margin: 0,
        breakLine: false,
        lang: "ko-KR",
        valign: "top",
        lineSpacingMultiple: st.lineHeight,
      };
      if (e.type === "text") slide.addText(e.content, { ...opts, ...font });
      if (e.type === "shape")
        slide.addShape(
          ppt.ShapeType[e.shape ?? (st.radius ? "roundRect" : "rect")],
          {
            ...opts,
            rectRadius: pxToInch(st.radius ?? 0),
            fill:
              st.fill === "none" || !st.fill
                ? { color: "FFFFFF", transparency: 100 }
                : { color: st.fill.slice(1) },
            line:
              st.stroke === "none" || !st.stroke
                ? { color: "FFFFFF", transparency: 100 }
                : {
                    color: st.stroke.slice(1),
                    width: pxToPt(st.strokeWidth ?? 1),
                  },
          },
        );
      if (["line", "connector"].includes(e.type))
        slide.addShape(ppt.ShapeType.line, {
          ...opts,
          line: {
            color: (st.stroke ?? "#172b4d").slice(1),
            width: pxToPt(st.strokeWidth ?? 2),
            ...(e.type === "connector" ? { endArrowType: "triangle" } : {}),
          },
        });
      if (e.type === "image") {
        if (!assets[e.assetId]) throw new Error("ASSET_NOT_FOUND");
        slide.addImage({ ...opts, data: assets[e.assetId] });
      }
      if (e.type === "table")
        slide.addTable(e.rows, {
          ...opts,
          ...font,
          autoPage: false,
          rowH: pxToInch(b.h / e.rows.length),
          colW: Array(Math.max(...e.rows.map((r) => r.length))).fill(
            pxToInch(b.w / Math.max(...e.rows.map((r) => r.length))),
          ),
          border: {
            type: "solid",
            pt: pxToPt(st.strokeWidth ?? 1),
            color: (st.stroke ?? "#94a3b8").slice(1),
          },
          fill: (st.fill ?? "#ffffff").slice(1),
        });
    }
    warnings.push(
      ...diagnostics(s, deck.canvas).map((r) => `${s.name}: ${r.message}`),
    );
  }
  const bytes = normalizeDrawingIds(
    Buffer.from(
      await ppt.write({ outputType: "nodebuffer", compression: true }),
    ),
  );
  return { bytes, warnings: [...new Set(warnings)] };
}
