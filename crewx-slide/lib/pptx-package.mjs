import { unzipSync, zipSync, strFromU8, strToU8 } from "fflate";
import { XMLValidator } from "fast-xml-parser";
import { fail } from "./model.mjs";

/** Repair PptxGenJS 4.0.1's table/shape ID collision in generated slide parts.
 * Keep unique IDs, object names, geometry, relationships and every other part.
 * This applies only to our generated package, never to imported user files.
 * https://github.com/gitbrent/PptxGenJS/issues/1532
 */
export function normalizeDrawingIds(bytes) {
  const parts = unzipSync(bytes);
  let changed = false;
  for (const [name, data] of Object.entries(parts)) {
    if (!name.endsWith(".xml") && !name.endsWith(".rels")) continue;
    let xml = strFromU8(data);
    if (XMLValidator.validate(xml) !== true) fail("PPTX_XML_INVALID");
    if (!/^ppt\/slides\/slide[1-9][0-9]*\.xml$/.test(name)) continue;
    const tags = [...xml.matchAll(/<p:cNvPr\b[^>]*>/g)];
    const ids = tags.map(([tag]) => {
      const value = tag.match(/\bid="([0-9]+)"/)?.[1];
      const id = Number(value);
      if (!value || !Number.isSafeInteger(id) || id < 1 || id > 0xffffffff)
        fail("PPTX_DRAWING_ID_INVALID");
      return id;
    });
    if (new Set(ids).size === ids.length) continue;
    // This exporter emits native arrow shapes, not ID-referencing connections
    // or animations. Do not guess the target of an ambiguous ID reference.
    if (/\bspid=|<a:(?:stCxn|endCxn)\b/.test(xml))
      fail("PPTX_DRAWING_REFERENCE_AMBIGUOUS");
    let next = Math.max(...ids);
    const seen = new Set();
    xml = xml.replace(/<p:cNvPr\b[^>]*>/g, (tag) => {
      const id = Number(tag.match(/\bid="([0-9]+)"/)[1]);
      if (!seen.has(id)) {
        seen.add(id);
        return tag;
      }
      if (++next > 0xffffffff) fail("PPTX_DRAWING_ID_INVALID");
      return tag.replace(/\bid="[0-9]+"/, `id="${next}"`);
    });
    parts[name] = strToU8(xml);
    changed = true;
  }
  return changed ? Buffer.from(zipSync(parts, { level: 6 })) : bytes;
}
