// Bundle ui/app.js with the official SDK, inline it into ui/index.source.html,
// and write ui/index.html as one file. CrewX screens can't load outside files,
// so all JS and CSS must live in that one file.
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { build } from "esbuild";

const bundle = await build({
  entryPoints: ["ui/app.js"],
  bundle: true,
  format: "iife",
  platform: "browser",
  target: "es2022",
  minify: true,
  write: false,
});
const code = bundle.outputFiles[0].text.trimEnd();
if (/<\/script/iu.test(code))
  throw new Error("bundle contains </script> and cannot be inlined");

const marker = "<script data-app></script>";
const source = await readFile("ui/index.source.html", "utf8");
if (source.split(marker).length !== 2)
  throw new Error(`ui/index.source.html needs exactly one ${marker}`);
// Pass a function, never a string. In a replacement string, `$&` and `$'` are special, and the
// bundle contains them. A string here breaks the page, and `crewx app check` still passes.
await writeFile(
  "ui/index.html",
  source.replace(marker, () => `<script>\n${code}\n</script>`),
);
console.log(`ui/index.html ${Buffer.byteLength(code)} bytes of script`);

await mkdir("dist", { recursive: true });
const worker = await build({
  entryPoints: ["lib/video-worker.mjs"],
  bundle: true,
  packages: "external",
  external: ["@resvg/resvg-js"],
  format: "esm",
  platform: "node",
  target: "node22",
  write: false,
});
const workerBytes = worker.outputFiles[0].contents,
  rendererVersion = createHash("sha256").update(workerBytes).digest("hex");
await writeFile("dist/video-worker.mjs", workerBytes);
await writeFile(
  "dist/video-worker.json",
  JSON.stringify({ rendererVersion, width: 1280, height: 720, fps: 30 }),
);
console.log(`dist/video-worker.mjs ${workerBytes.byteLength} bytes ${rendererVersion}`);
