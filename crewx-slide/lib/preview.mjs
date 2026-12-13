import { Resvg } from "@resvg/resvg-js";
import { renderSVG } from "./model.mjs";
import { hash } from "./store.mjs";
export function renderPNG(
  deck,
  slide,
  assets = {},
  width = null,
  renderOptions = undefined,
) {
  const svg = renderSVG(deck, slide, assets, renderOptions);
  const renderer = new Resvg(svg, {
    font: { loadSystemFonts: true, defaultFontFamily: "Apple SD Gothic Neo" },
    fitTo: {
      mode: "width",
      value: width ?? Math.min(1920, Math.round(deck.canvas.width)),
    },
  });
  const image = renderer.render();
  const bytes = image.asPng();
  return {
    bytes,
    metadata: {
      deckId: deck.id,
      slideId: slide.id,
      revision: slide.revision,
      deckRevision: deck.revision,
      width: image.width,
      height: image.height,
      hash: hash(bytes),
    },
    warnings: ["Fonts and line breaks may differ between the PNG, the browser and PowerPoint."],
  };
}
