import { createHash, randomUUID } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync, writeFileSync, appendFileSync, copyFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join, posix, resolve, sep } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { AppError, CrewXApp, Tool } from '@crewx/sdk/app';
import { Model } from '@ironcalc/nodejs';
import { strFromU8, unzipSync, type Unzipped } from 'fflate';

const MAX_FILE_BYTES = 20 * 1024 * 1024;
const MAX_UNCOMPRESSED_BYTES = 100 * 1024 * 1024;
const MAX_UPLOAD_SEGMENT_CHARS = 4_096;
const MAX_UPLOAD_SEGMENTS = 128;
const MAX_IC_BYTES = 64 * 1024 * 1024;
const HOST_ACTION_OUTPUT_MAX_BYTES = 2 * 1024 * 1024;
const HOST_ACTION_OUTPUT_RESERVE_BYTES = 16 * 1024;
const READ_WORKBOOK_MAX_PAGE_BYTES = MAX_IC_BYTES;
const MAX_RANGE_CELLS = 500;
const ZIP_ENCRYPTION_HEADER = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];
const OMIT_DIRS = new Set(['.git', 'node_modules', '.crewx', 'worktree', 'dist']);

type ArchiveParts = Unzipped;
type FormulaCell = { address: string; row: number; column: number };
type SheetPart = { name: string; part: string; formulaCells: FormulaCell[]; xml: string };
type ImportReport = {
  sheets: Array<{ name: string; dimension: string; formulaCells: number }>;
  preserved: { mergedRanges: number; frozenPaneSheets: number; conditionalFormattingRules: number; customNumberFormats: number };
  recalc: { changedCells: number; examples: Array<{ cell: string; before: unknown; after: unknown }> };
  dropped: Array<{ type: string; count: number; items: Array<{ sheet?: string; cell?: string }>; reason: string }>;
};

class XlsxFailure extends Error {
  constructor(readonly code: string) { super(code); }
}

function reject(code: string): never {
  throw new AppError(code, null, { outcome: 'rejected' });
}

function requirePerson(actor: unknown): void {
  if (actor !== 'user') reject('PERSON_ONLY');
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function sha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

function validWorkbookId(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u.test(value);
}

function storageRoot(workspaceRoot: string): string {
  return join(workspaceRoot, 'docs', 'apps', 'spreadsheet');
}

function workbookDir(workspaceRoot: string, workbookId: string): string {
  if (!validWorkbookId(workbookId)) reject('WORKBOOK_ID_INVALID');
  return join(storageRoot(workspaceRoot), workbookId);
}

function safeName(value: unknown): string {
  if (typeof value !== 'string' || value.length < 1 || value.length > 240 || value.includes('/') || value.includes('\\') || value.includes('\0')) {
    reject('FILE_NAME_INVALID');
  }
  if (!/\.xlsx$/iu.test(value) || /\.(?:xls|xlsm|xltx|xltm)$/iu.test(value)) reject('XLSX_EXTENSION_UNSUPPORTED');
  return value;
}

function shouldSkipDir(name: string): boolean {
  return OMIT_DIRS.has(name) || name.startsWith('.');
}

function listXlsx(workspaceRoot: string) {
  const root = realpathSync(workspaceRoot);
  const items: Array<{ ref: string; name: string; bytes: number; modifiedAt: string }> = [];
  const visit = (absoluteDir: string, relativeDir: string) => {
    let entries;
    try { entries = readdirSync(absoluteDir, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const absolute = join(absoluteDir, entry.name);
      const rel = relativeDir ? `${relativeDir}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (!shouldSkipDir(entry.name)) visit(absolute, rel);
        continue;
      }
      if (!entry.isFile() || !/\.xlsx$/iu.test(entry.name)) continue;
      try {
        const st = lstatSync(absolute);
        if (!st.isFile() || realpathSync(absolute) !== resolve(root, ...rel.split('/'))) continue;
        items.push({ ref: rel, name: entry.name, bytes: st.size, modifiedAt: st.mtime.toISOString() });
      } catch { /* a file can disappear while a workspace is being scanned */ }
    }
  };
  visit(root, '');
  items.sort((a, b) => a.ref.localeCompare(b.ref, 'en'));
  return { items: items.slice(0, 200) };
}

function listedSource(workspaceRoot: string, ref: unknown): { path: string; name: string; bytes: Uint8Array } {
  if (typeof ref !== 'string' || ref.length === 0 || ref.length > 1024 || ref.startsWith('/') || ref.includes('\\') || ref.includes('\0')) reject('REF_INVALID');
  const segments = ref.split('/');
  if (segments.some((segment) => !segment || segment === '.' || segment === '..' || segment.startsWith('.'))) reject('REF_INVALID');
  if (!/\.xlsx$/iu.test(ref)) reject('XLSX_EXTENSION_UNSUPPORTED');
  const listed = listXlsx(workspaceRoot).items.some((item) => item.ref === ref);
  if (!listed) reject('REF_NOT_LISTED');
  const root = realpathSync(workspaceRoot);
  let cursor = root;
  for (const segment of segments) {
    cursor = join(cursor, segment);
    try {
      if (lstatSync(cursor).isSymbolicLink()) reject('REF_INVALID');
    } catch (error) {
      if (error instanceof AppError) throw error;
      reject('SOURCE_NOT_FOUND');
    }
  }
  const absolute = resolve(root, ...segments);
  if (!absolute.startsWith(`${root}${sep}`)) reject('REF_INVALID');
  try {
    const st = lstatSync(absolute);
    if (!st.isFile()) reject('SOURCE_NOT_FOUND');
    if (st.size > MAX_FILE_BYTES) reject('FILE_TOO_LARGE');
    return { path: absolute, name: segments.at(-1)!, bytes: readFileSync(absolute) };
  } catch (error) {
    if (error instanceof AppError) throw error;
    reject('SOURCE_NOT_FOUND');
  }
}

function parseArchive(bytes: Uint8Array): ArchiveParts {
  if (bytes.length > MAX_FILE_BYTES) throw new XlsxFailure('FILE_TOO_LARGE');
  if (bytes.length >= ZIP_ENCRYPTION_HEADER.length && ZIP_ENCRYPTION_HEADER.every((b, i) => bytes[i] === b)) {
    throw new XlsxFailure('XLSX_ENCRYPTED');
  }
  if (bytes.length < 4 || bytes[0] !== 0x50 || bytes[1] !== 0x4b) throw new XlsxFailure('XLSX_INVALID');
  let expanded = 0;
  let files: ArchiveParts;
  try {
    files = unzipSync(bytes, { filter: (entry) => {
      expanded += entry.originalSize;
      if (expanded > MAX_UNCOMPRESSED_BYTES) throw new XlsxFailure('XLSX_EXPANDED_TOO_LARGE');
      return true;
    } });
  } catch (error) {
    if (error instanceof XlsxFailure) throw error;
    throw new XlsxFailure('XLSX_INVALID');
  }
  if (!files['[Content_Types].xml'] || !files['xl/workbook.xml'] || !Object.keys(files).some((name) => /^xl\/worksheets\/[^/]+\.xml$/u.test(name))) {
    throw new XlsxFailure('XLSX_INVALID');
  }
  return files;
}

function partText(parts: ArchiveParts, name: string): string {
  const value = parts[name];
  return value ? strFromU8(value) : '';
}

function xmlAttr(source: string, name: string): string | undefined {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
  const match = source.match(new RegExp(`(?:^|\\s)${escaped}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'u'));
  return match?.[1] ?? match?.[2];
}

function decodeXml(value: string): string {
  return value.replace(/&quot;/gu, '"').replace(/&apos;/gu, "'").replace(/&lt;/gu, '<').replace(/&gt;/gu, '>').replace(/&amp;/gu, '&');
}

function relationshipTarget(basePart: string, target: string): string {
  if (target.startsWith('/')) return posix.normalize(target.slice(1));
  return posix.normalize(posix.join(posix.dirname(basePart), target));
}

function relationships(parts: ArchiveParts, relationPart: string): Map<string, string> {
  const xml = partText(parts, relationPart);
  const map = new Map<string, string>();
  for (const match of xml.matchAll(/<Relationship\b([^>]*)\/?\s*>/giu)) {
    const id = xmlAttr(match[1]!, 'Id');
    const target = xmlAttr(match[1]!, 'Target');
    if (id && target) map.set(id, target);
  }
  return map;
}

function colNumber(label: string): number {
  let result = 0;
  for (const char of label.toUpperCase()) result = result * 26 + char.charCodeAt(0) - 64;
  return result;
}

function colLabel(number: number): string {
  let n = number;
  let result = '';
  while (n > 0) {
    const digit = (n - 1) % 26;
    result = String.fromCharCode(65 + digit) + result;
    n = Math.floor((n - 1) / 26);
  }
  return result;
}

function parseCellRef(ref: string): { row: number; column: number } | null {
  const match = ref.match(/^\$?([A-Z]{1,3})\$?([1-9]\d*)$/iu);
  if (!match) return null;
  return { column: colNumber(match[1]!), row: Number(match[2]) };
}

function workbookSheets(parts: ArchiveParts): SheetPart[] {
  const workbookXml = partText(parts, 'xl/workbook.xml');
  const rels = relationships(parts, 'xl/_rels/workbook.xml.rels');
  const sheets: SheetPart[] = [];
  for (const match of workbookXml.matchAll(/<sheet\b([^>]*)\/?\s*>/giu)) {
    const attrs = match[1]!;
    const name = decodeXml(xmlAttr(attrs, 'name') ?? 'Sheet');
    const rid = xmlAttr(attrs, 'r:id') ?? xmlAttr(attrs, 'id');
    const target = rid ? rels.get(rid) : undefined;
    if (!target) continue;
    const part = relationshipTarget('xl/workbook.xml', target);
    const xml = partText(parts, part);
    const formulaCells: FormulaCell[] = [];
    for (const cellMatch of xml.matchAll(/<c\b([^>]*)>([\s\S]*?)<\/c\s*>/giu)) {
      if (!/<(?:\w+:)?f\b/iu.test(cellMatch[2]!)) continue;
      const address = xmlAttr(cellMatch[1]!, 'r');
      const parsed = address ? parseCellRef(address) : null;
      if (address && parsed) formulaCells.push({ address, ...parsed });
    }
    sheets.push({ name, part, formulaCells, xml });
  }
  return sheets;
}

function rangeLabel(bounds: [number, number, number, number]): string {
  const [minRow, maxRow, minColumn, maxColumn] = bounds;
  return `${colLabel(minColumn)}${minRow}:${colLabel(maxColumn)}${maxRow}`;
}

function addLocations(target: Map<string, Array<{ sheet: string; cell: string }>>, part: string, sheet: string, cell: string) {
  const locations = target.get(part) ?? [];
  if (locations.length < 10) locations.push({ sheet, cell });
  target.set(part, locations);
}

function droppedItems(parts: ArchiveParts, sheets: SheetPart[]) {
  const locations = new Map<string, Array<{ sheet: string; cell: string }>>();
  for (const sheet of sheets) {
    const drawingId = sheet.xml.match(/<(?:\w+:)?drawing\b[^>]*\br:id\s*=\s*["']([^"']+)["'][^>]*\/?\s*>/iu)?.[1];
    if (!drawingId) continue;
    const sheetRelsPart = posix.join(posix.dirname(sheet.part), '_rels', `${posix.basename(sheet.part)}.rels`);
    const drawingTarget = relationships(parts, sheetRelsPart).get(drawingId);
    if (!drawingTarget) continue;
    const drawingPart = relationshipTarget(sheet.part, drawingTarget);
    const drawingXml = partText(parts, drawingPart);
    const drawingRelsPart = posix.join(posix.dirname(drawingPart), '_rels', `${posix.basename(drawingPart)}.rels`);
    const drawingRels = relationships(parts, drawingRelsPart);
    const anchors = /<(?:\w+:)?(?:oneCellAnchor|twoCellAnchor)\b[^>]*>([\s\S]*?)<\/(?:\w+:)?(?:oneCellAnchor|twoCellAnchor)>/giu;
    for (const anchorMatch of drawingXml.matchAll(anchors)) {
      const anchor = anchorMatch[1]!;
      const from = anchor.match(/<(?:\w+:)?from\b[^>]*>([\s\S]*?)<\/(?:\w+:)?from>/iu)?.[1] ?? '';
      const col = Number(from.match(/<(?:\w+:)?col\b[^>]*>(\d+)</iu)?.[1] ?? 0) + 1;
      const row = Number(from.match(/<(?:\w+:)?row\b[^>]*>(\d+)</iu)?.[1] ?? 0) + 1;
      const cell = `${colLabel(col)}${row}`;
      const chartId = anchor.match(/<(?:\w+:)?chart\b[^>]*\br:id\s*=\s*["']([^"']+)["']/iu)?.[1];
      const imageId = anchor.match(/<(?:\w+:)?blip\b[^>]*\br:embed\s*=\s*["']([^"']+)["']/iu)?.[1];
      for (const id of [chartId, imageId]) {
        const target = id ? drawingRels.get(id) : undefined;
        if (target) addLocations(locations, relationshipTarget(drawingPart, target), sheet.name, cell);
      }
    }
  }
  const partNames = Object.keys(parts);
  const categories: Array<{ type: string; files: string[]; reason: string }> = [
    { type: 'chart', files: partNames.filter((name) => /^xl\/charts\/[^/]+\.xml$/u.test(name)), reason: 'IronCalc 0.9.1 does not render XLSX charts.' },
    { type: 'pivotTable', files: partNames.filter((name) => /^xl\/pivotTables\/[^/]+\.xml$/u.test(name)), reason: 'IronCalc 0.9.1 does not import pivot tables.' },
    { type: 'image', files: partNames.filter((name) => /^xl\/media\//u.test(name)), reason: 'IronCalc 0.9.1 does not render workbook images.' },
    { type: 'externalLink', files: partNames.filter((name) => /^xl\/externalLinks\//u.test(name)), reason: 'External workbook links are not available in the imported model.' },
  ];
  return categories.filter((category) => category.files.length > 0).map((category) => {
    const items: Array<{ sheet?: string; cell?: string }> = [];
    for (const file of category.files) {
      for (const location of locations.get(file) ?? []) {
        if (items.length >= 10) break;
        items.push(location);
      }
    }
    return { type: category.type, count: category.files.length, items, reason: category.reason };
  });
}

function analyzeFeatures(parts: ArchiveParts, sheets: SheetPart[], model: Model) {
  let mergedRanges = 0;
  let conditionalFormattingRules = 0;
  let frozenPaneSheets = 0;
  for (let i = 0; i < sheets.length; i++) {
    const xml = sheets[i]!.xml;
    mergedRanges += [...xml.matchAll(/<(?:\w+:)?mergeCell\b/giu)].length;
    conditionalFormattingRules += [...xml.matchAll(/<(?:\w+:)?cfRule\b/giu)].length;
    try {
      if (model.getFrozenRowsCount(i) > 0 || model.getFrozenColumnsCount(i) > 0) frozenPaneSheets++;
    } catch { /* optional worksheet view metadata */ }
  }
  const styles = partText(parts, 'xl/styles.xml');
  const customNumberFormats = [...styles.matchAll(/<(?:\w+:)?numFmt\b/giu)].length;
  return { mergedRanges, frozenPaneSheets, conditionalFormattingRules, customNumberFormats };
}

function buildReport(parts: ArchiveParts, model: Model, recalc: ImportReport['recalc']): ImportReport {
  const zipSheets = workbookSheets(parts);
  const properties = model.getWorksheetsProperties();
  const sheets = properties.map((sheet, index) => {
    const bounds = model.getSheetDimensions(index) as [number, number, number, number];
    const formulaParts = zipSheets[index]?.formulaCells ?? [];
    const formulas = formulaParts.filter(({ row, column }) => model.getCellFormula(index, row, column) !== null);
    return { name: sheet.name, dimension: rangeLabel(bounds), formulaCells: formulas.length };
  });
  return {
    sheets,
    preserved: analyzeFeatures(parts, zipSheets, model),
    recalc,
    dropped: droppedItems(parts, zipSheets),
  };
}

function saveImportedWorkbook(workspaceRoot: string, input: {
  name: string;
  source: { kind: 'workspace'; ref: string } | { kind: 'upload'; name: string };
  bytes: Uint8Array;
  path: string;
}) {
  const archive = parseArchive(input.bytes);
  const zipSheets = workbookSheets(archive);
  const conversionDir = mkdtempSync(join(tmpdir(), 'crewx-spreadsheet-'));
  const workbookPath = join(conversionDir, 'converted.ic');
  const resultPath = join(conversionDir, 'result.json');
  const configPath = join(conversionDir, 'request.json');
  let workbookBytes: Uint8Array;
  let report: ImportReport;
  try {
    writeFileSync(configPath, JSON.stringify({
      sourcePath: input.path,
      workbookPath,
      resultPath,
      sheets: zipSheets.map((sheet) => ({ name: sheet.name, formulaCells: sheet.formulaCells })),
    }), { flag: 'wx' });
    const converterPath = join(dirname(fileURLToPath(import.meta.url)), '..', 'convert.mjs');
    const conversion = spawnSync(process.execPath, [converterPath, configPath], {
      cwd: dirname(converterPath),
      env: { ...process.env },
      encoding: 'utf8',
      stdio: ['ignore', 'ignore', 'pipe'],
      timeout: 12_000,
      maxBuffer: 2 * 1024 * 1024,
    });
    if (conversion.error) throw new XlsxFailure(conversion.error.code === 'ETIMEDOUT' ? 'XLSX_TIMEOUT' : 'XLSX_IMPORT_FAILED');
    let converted: { ok: boolean; code?: string; recalc?: ImportReport['recalc'] };
    try { converted = JSON.parse(readFileSync(resultPath, 'utf8')); }
    catch { throw new XlsxFailure('XLSX_IMPORT_FAILED'); }
    if (!converted.ok || conversion.status !== 0) throw new XlsxFailure(converted.code ?? 'XLSX_IMPORT_FAILED');
    if (!converted.recalc) throw new XlsxFailure('XLSX_IMPORT_FAILED');
    workbookBytes = readFileSync(workbookPath);
    const model = Model.fromBytes(workbookBytes, 'en');
    report = buildReport(archive, model, converted.recalc);
  } catch (error) {
    if (error instanceof XlsxFailure) throw error;
    throw new XlsxFailure('XLSX_IMPORT_FAILED');
  } finally {
    rmSync(conversionDir, { recursive: true, force: true });
  }
  const root = storageRoot(workspaceRoot);
  mkdirSync(root, { recursive: true });
  const workbookId = randomUUID();
  const finalDir = join(root, workbookId);
  const tempDir = join(root, `.tmp-${workbookId}`);
  try {
    mkdirSync(tempDir, { recursive: false });
    writeFileSync(join(tempDir, 'workbook.ic'), workbookBytes, { flag: 'wx' });
    const importedAt = new Date().toISOString();
    const meta = {
      workbookId,
      name: input.name,
      source: input.source,
      importedAt,
      sheetCount: report.sheets.length,
      sourceSha256: sha256(input.bytes),
      workbookSha256: sha256(workbookBytes),
      report,
    };
    writeFileSync(join(tempDir, 'meta.json'), `${JSON.stringify(meta, null, 2)}\n`, { flag: 'wx' });
    renameSync(tempDir, finalDir);
    return { workbookId, name: input.name, report, meta };
  } catch (error) {
    rmSync(tempDir, { recursive: true, force: true });
    throw error;
  }
}

function readMeta(workspaceRoot: string, workbookId: unknown) {
  if (!validWorkbookId(workbookId)) reject('WORKBOOK_ID_INVALID');
  const folder = workbookDir(workspaceRoot, workbookId);
  try {
    if (lstatSync(folder).isSymbolicLink() || !lstatSync(folder).isDirectory()) reject('WORKBOOK_NOT_FOUND');
    const metaPath = join(folder, 'meta.json');
    if (lstatSync(metaPath).isSymbolicLink()) reject('WORKBOOK_NOT_FOUND');
    return JSON.parse(readFileSync(metaPath, 'utf8')) as {
      workbookId: string; name: string; source: { kind: string; ref?: string; name?: string };
      importedAt: string; sheetCount: number; workbookSha256: string; report: ImportReport;
    };
  } catch (error) {
    if (error instanceof AppError) throw error;
    reject('WORKBOOK_NOT_FOUND');
  }
}

function readWorkbookBytes(workspaceRoot: string, workbookId: unknown): { bytes: Uint8Array; meta: ReturnType<typeof readMeta> } {
  const meta = readMeta(workspaceRoot, workbookId);
  const file = join(workbookDir(workspaceRoot, meta.workbookId), 'workbook.ic');
  try {
    if (lstatSync(file).isSymbolicLink() || !lstatSync(file).isFile()) reject('WORKBOOK_NOT_FOUND');
    return { bytes: readFileSync(file), meta };
  } catch (error) {
    if (error instanceof AppError) throw error;
    reject('WORKBOOK_NOT_FOUND');
  }
}

function updateLastWorkbook(app: CrewXApp, workbook: { workbookId: string; name: string; report: ImportReport }) {
  const droppedItems = workbook.report.dropped.reduce((sum, item) => sum + item.count, 0);
  app.setState({
    ...app.state,
    workbookId: workbook.workbookId,
    workbookName: workbook.name,
    status: 'ready',
    report: { sheetCount: workbook.report.sheets.length, recalculatedCells: workbook.report.recalc.changedCells, droppedItems },
  });
}

function parseRange(value: unknown) {
  if (typeof value !== 'string' || value.length > 32) reject('RANGE_INVALID');
  const match = value.match(/^\$?([A-Z]{1,3})\$?([1-9]\d*):\$?([A-Z]{1,3})\$?([1-9]\d*)$/iu);
  if (!match) reject('RANGE_INVALID');
  const startColumn = colNumber(match[1]!);
  const startRow = Number(match[2]);
  const endColumn = colNumber(match[3]!);
  const endRow = Number(match[4]);
  if (startColumn > endColumn || startRow > endRow || endColumn > 16_384 || endRow > 1_048_576) reject('RANGE_INVALID');
  const cellCount = (endColumn - startColumn + 1) * (endRow - startRow + 1);
  if (cellCount > MAX_RANGE_CELLS) reject('RANGE_TOO_LARGE');
  return { startColumn, startRow, endColumn, endRow, cellCount, label: `${colLabel(startColumn)}${startRow}:${colLabel(endColumn)}${endRow}` };
}

function uploadDir(workspaceRoot: string, uploadId: unknown): string {
  if (!validWorkbookId(uploadId)) reject('UPLOAD_ID_INVALID');
  return join(storageRoot(workspaceRoot), '.uploads', uploadId);
}

function uploadMeta(workspaceRoot: string, uploadId: unknown) {
  const folder = uploadDir(workspaceRoot, uploadId);
  try {
    if (lstatSync(folder).isSymbolicLink() || !lstatSync(folder).isDirectory()) reject('UPLOAD_NOT_FOUND');
    const metadata = join(folder, 'upload.json');
    if (lstatSync(metadata).isSymbolicLink()) reject('UPLOAD_NOT_FOUND');
    return JSON.parse(readFileSync(metadata, 'utf8')) as { uploadId: string; name: string; bytes: number; hash: string };
  } catch (error) {
    if (error instanceof AppError) throw error;
    reject('UPLOAD_NOT_FOUND');
  }
}

function saveUploadDir(workspaceRoot: string, workbookId: unknown, saveId: unknown): string {
  if (!validWorkbookId(workbookId)) reject('WORKBOOK_ID_INVALID');
  if (!validWorkbookId(saveId)) reject('SAVE_ID_INVALID');
  return join(workbookDir(workspaceRoot, workbookId), `.save-${saveId}`);
}

function saveUploadMeta(workspaceRoot: string, workbookId: unknown, saveId: unknown) {
  const folder = saveUploadDir(workspaceRoot, workbookId, saveId);
  try {
    if (lstatSync(folder).isSymbolicLink() || !lstatSync(folder).isDirectory()) reject('SAVE_NOT_FOUND');
    const metadata = join(folder, 'save.json');
    if (lstatSync(metadata).isSymbolicLink()) reject('SAVE_NOT_FOUND');
    return JSON.parse(readFileSync(metadata, 'utf8')) as {
      saveId: string; workbookId: string; expectedSha256: string; bytes: number; sha256: string;
    };
  } catch (error) {
    if (error instanceof AppError) throw error;
    reject('SAVE_NOT_FOUND');
  }
}

function acquireSaveLock(workbookFolder: string, saveId: string): string {
  const lockPath = join(workbookFolder, '.save.lock');
  const writeLock = () => writeFileSync(lockPath, JSON.stringify({ pid: process.pid, saveId }), { flag: 'wx' });
  try {
    writeLock();
    return lockPath;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
  }
  try {
    const lockStat = lstatSync(lockPath);
    if (lockStat.isSymbolicLink() || !lockStat.isFile()) reject('SAVE_BUSY');
    const lock = JSON.parse(readFileSync(lockPath, 'utf8')) as { pid?: number };
    let processAlive = false;
    if (Number.isSafeInteger(lock.pid)) {
      try { process.kill(lock.pid!, 0); processAlive = true; }
      catch (error) { processAlive = (error as NodeJS.ErrnoException).code !== 'ESRCH'; }
    } else if (Date.now() - lockStat.mtimeMs < 30_000) {
      reject('SAVE_BUSY');
    }
    if (processAlive) reject('SAVE_BUSY');
    rmSync(lockPath, { force: true });
    writeLock();
    return lockPath;
  } catch (error) {
    if (error instanceof AppError) throw error;
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') reject('SAVE_BUSY');
    reject('SAVE_BUSY');
  }
}

function releaseSaveLock(workbookFolder: string, saveId: string): void {
  const lockPath = join(workbookFolder, '.save.lock');
  try {
    const lock = JSON.parse(readFileSync(lockPath, 'utf8')) as { pid?: number; saveId?: string };
    if (lock.pid === process.pid && lock.saveId === saveId) rmSync(lockPath, { force: true });
  } catch { /* a concurrent stale-lock cleanup may already have removed it */ }
}

export default class Spreadsheet extends CrewXApp {
  static definition = {
    manifestVersion: 2,
    pluginId: 'spreadsheet',
    definitionId: 'spreadsheet',
    version: 1,
    name: 'Spreadsheet',
    description: 'Import XLSX workbooks into an IronCalc view, review import changes, and read cell ranges with actions.',
    entry: 'ui/index.html',
    share: { view: true, entry: 'ui/view.html' },
    surfaces: ['panel'],
    size: { height: 720 },
    stateProjection: { allow: ['workbookId', 'workbookName', 'status', 'report'] },
    runtime: { wasm: true },
  } as const;

  @Tool({
    name: 'list_xlsx', description: 'List workspace .xlsx files that can be imported. The returned ref is required by import_xlsx.',
    capability: 'spreadsheet.read', mutation: false, confirmation: 'none',
    inputSchema: { type: 'object', properties: {}, required: [], additionalProperties: false },
    resultProjection: { allow: ['items'] },
  })
  list_xlsx() {
    return listXlsx(this.workspaceRoot);
  }

  @Tool({
    name: 'import_xlsx', description: 'Import a ref returned by list_xlsx. The source file is read only; formulas are recalculated and a report is saved with the IronCalc workbook.',
    capability: 'spreadsheet.import', mutation: true, confirmation: 'none',
    inputSchema: { type: 'object', properties: { ref: { type: 'string', maxLength: 1024 } }, required: ['ref'], additionalProperties: false },
    resultProjection: { allow: ['workbookId', 'name', 'report'] },
  })
  import_xlsx(input: { ref: string } = {} as { ref: string }) {
    requirePerson(this.context.actor);
    if (!isPlainObject(input)) reject('REF_INVALID');
    const source = listedSource(this.workspaceRoot, input.ref);
    try {
      const imported = saveImportedWorkbook(this.workspaceRoot, {
        name: source.name, source: { kind: 'workspace', ref: input.ref }, bytes: source.bytes, path: source.path,
      });
      updateLastWorkbook(this, imported);
      return { workbookId: imported.workbookId, name: imported.name, report: imported.report };
    } catch (error) {
      if (error instanceof XlsxFailure) reject(error.code);
      throw new AppError('XLSX_IMPORT_FAILED');
    }
  }

  @Tool({
    name: 'upload_begin', description: 'Begin a browser upload of an .xlsx file up to 20 MiB, with the expected byte count and SHA-256.',
    capability: 'spreadsheet.upload', mutation: true, confirmation: 'none',
    inputSchema: { type: 'object', properties: { bytes: { type: 'integer' }, hash: { type: 'string', maxLength: 64 }, name: { type: 'string', maxLength: 240 } }, required: ['bytes', 'hash', 'name'], additionalProperties: false },
    resultProjection: { allow: ['uploadId', 'segmentChars', 'maxSegments', 'maxBytes'] },
  })
  upload_begin(input: { bytes: number; hash: string; name: string } = {} as { bytes: number; hash: string; name: string }) {
    requirePerson(this.context.actor);
    if (!isPlainObject(input) || !Number.isInteger(input.bytes) || input.bytes < 1 || input.bytes > MAX_FILE_BYTES) reject(input?.bytes > MAX_FILE_BYTES ? 'FILE_TOO_LARGE' : 'UPLOAD_INPUT_INVALID');
    const name = safeName(input.name);
    if (typeof input.hash !== 'string' || !/^[a-f0-9]{64}$/iu.test(input.hash)) reject('UPLOAD_HASH_INVALID');
    const uploadId = randomUUID();
    const folder = uploadDir(this.workspaceRoot, uploadId);
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, 'upload.json'), JSON.stringify({ uploadId, name, bytes: input.bytes, hash: input.hash.toLowerCase() }), { flag: 'wx' });
    writeFileSync(join(folder, 'source.xlsx'), new Uint8Array(), { flag: 'wx' });
    return { uploadId, segmentChars: MAX_UPLOAD_SEGMENT_CHARS, maxSegments: MAX_UPLOAD_SEGMENTS, maxBytes: MAX_FILE_BYTES };
  }

  @Tool({
    name: 'upload_chunk', description: 'Append the next sequential base64url chunk to an active XLSX upload; offset must equal the current byte count.',
    capability: 'spreadsheet.upload', mutation: true, confirmation: 'none',
    inputSchema: { type: 'object', properties: { uploadId: { type: 'string', maxLength: 36 }, offset: { type: 'integer' }, chunks: { type: 'array', maxItems: MAX_UPLOAD_SEGMENTS, items: { type: 'string', maxLength: MAX_UPLOAD_SEGMENT_CHARS } } }, required: ['uploadId', 'offset', 'chunks'], additionalProperties: false },
    resultProjection: { allow: ['nextOffset'] },
  })
  upload_chunk(input: { uploadId: string; offset: number; chunks: string[] } = {} as { uploadId: string; offset: number; chunks: string[] }) {
    requirePerson(this.context.actor);
    if (!isPlainObject(input) || !Number.isInteger(input.offset) || !Array.isArray(input.chunks) || input.chunks.length < 1 || input.chunks.length > MAX_UPLOAD_SEGMENTS || input.chunks.some((chunk) => typeof chunk !== 'string' || !chunk || chunk.length > MAX_UPLOAD_SEGMENT_CHARS || !/^[A-Za-z0-9_-]+$/u.test(chunk))) reject('UPLOAD_INPUT_INVALID');
    const metadata = uploadMeta(this.workspaceRoot, input.uploadId);
    const folder = uploadDir(this.workspaceRoot, metadata.uploadId);
    const source = join(folder, 'source.xlsx');
    if (lstatSync(source).isSymbolicLink()) reject('UPLOAD_NOT_FOUND');
    const current = statSync(source).size;
    if (input.offset !== current) reject('UPLOAD_SEQUENCE_INVALID');
    const chunk = Buffer.concat(input.chunks.map((segment) => Buffer.from(segment, 'base64url')));
    if (chunk.length === 0 || current + chunk.length > metadata.bytes || current + chunk.length > MAX_FILE_BYTES) reject('UPLOAD_INPUT_INVALID');
    appendFileSync(source, chunk);
    return { nextOffset: current + chunk.length };
  }

  @Tool({
    name: 'upload_commit', description: 'Verify an uploaded XLSX byte count and SHA-256, import it, and delete the temporary source file.',
    capability: 'spreadsheet.import', mutation: true, confirmation: 'none',
    inputSchema: { type: 'object', properties: { uploadId: { type: 'string', maxLength: 36 } }, required: ['uploadId'], additionalProperties: false },
    resultProjection: { allow: ['workbookId', 'name', 'report'] },
  })
  upload_commit(input: { uploadId: string } = {} as { uploadId: string }) {
    requirePerson(this.context.actor);
    if (!isPlainObject(input)) reject('UPLOAD_ID_INVALID');
    const metadata = uploadMeta(this.workspaceRoot, input.uploadId);
    const folder = uploadDir(this.workspaceRoot, metadata.uploadId);
    const sourcePath = join(folder, 'source.xlsx');
    const sourceBytes = readFileSync(sourcePath);
    if (sourceBytes.length !== metadata.bytes) reject('UPLOAD_INCOMPLETE');
    if (sha256(sourceBytes) !== metadata.hash) {
      rmSync(folder, { recursive: true, force: true });
      reject('UPLOAD_HASH_MISMATCH');
    }
    try {
      const imported = saveImportedWorkbook(this.workspaceRoot, {
        name: metadata.name, source: { kind: 'upload', name: metadata.name }, bytes: sourceBytes, path: sourcePath,
      });
      updateLastWorkbook(this, imported);
      return { workbookId: imported.workbookId, name: imported.name, report: imported.report };
    } catch (error) {
      if (error instanceof XlsxFailure) reject(error.code);
      throw new AppError('XLSX_IMPORT_FAILED');
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  }

  @Tool({
    name: 'upload_cancel', description: 'Delete an active temporary XLSX upload.',
    capability: 'spreadsheet.upload', mutation: true, confirmation: 'none',
    inputSchema: { type: 'object', properties: { uploadId: { type: 'string', maxLength: 36 } }, required: ['uploadId'], additionalProperties: false },
    resultProjection: { allow: ['cancelled'] },
  })
  upload_cancel(input: { uploadId: string } = {} as { uploadId: string }) {
    requirePerson(this.context.actor);
    if (!isPlainObject(input)) reject('UPLOAD_ID_INVALID');
    const folder = uploadDir(this.workspaceRoot, input.uploadId);
    uploadMeta(this.workspaceRoot, input.uploadId);
    rmSync(folder, { recursive: true, force: true });
    return { cancelled: true };
  }

  @Tool({
    name: 'save_begin', description: 'Begin a person-only save of the current .ic bytes with a lost-update check.',
    capability: 'spreadsheet.save', mutation: true, confirmation: 'none',
    inputSchema: { type: 'object', properties: {
      workbookId: { type: 'string', maxLength: 36 }, expectedSha256: { type: 'string', maxLength: 64 },
      bytes: { type: 'integer', minimum: 1, maximum: MAX_IC_BYTES }, sha256: { type: 'string', maxLength: 64 },
    }, required: ['workbookId', 'expectedSha256', 'bytes', 'sha256'], additionalProperties: false },
    resultProjection: { allow: ['saveId', 'segmentChars', 'maxSegments', 'maxBytes'] },
  })
  save_begin(input: { workbookId: string; expectedSha256: string; bytes: number; sha256: string } = {} as { workbookId: string; expectedSha256: string; bytes: number; sha256: string }) {
    requirePerson(this.context.actor);
    if (!isPlainObject(input) || !validWorkbookId(input.workbookId)) reject('WORKBOOK_ID_INVALID');
    if (!Number.isSafeInteger(input.bytes) || input.bytes < 1 || input.bytes > MAX_IC_BYTES) reject('SAVE_TOO_LARGE');
    if (typeof input.expectedSha256 !== 'string' || !/^[a-f0-9]{64}$/iu.test(input.expectedSha256)) reject('SAVE_HASH_INVALID');
    if (typeof input.sha256 !== 'string' || !/^[a-f0-9]{64}$/iu.test(input.sha256)) reject('SAVE_HASH_INVALID');
    const { bytes } = readWorkbookBytes(this.workspaceRoot, input.workbookId);
    if (sha256(bytes) !== input.expectedSha256.toLowerCase()) reject('SAVE_CONFLICT');
    const saveId = randomUUID();
    const folder = saveUploadDir(this.workspaceRoot, input.workbookId, saveId);
    mkdirSync(folder, { recursive: false });
    writeFileSync(join(folder, 'save.json'), JSON.stringify({
      saveId, workbookId: input.workbookId, expectedSha256: input.expectedSha256.toLowerCase(),
      bytes: input.bytes, sha256: input.sha256.toLowerCase(),
    }), { flag: 'wx' });
    writeFileSync(join(folder, 'workbook.ic.tmp'), new Uint8Array(), { flag: 'wx' });
    return { saveId, segmentChars: MAX_UPLOAD_SEGMENT_CHARS, maxSegments: MAX_UPLOAD_SEGMENTS, maxBytes: MAX_IC_BYTES };
  }

  @Tool({
    name: 'save_chunk', description: 'Append a sequential base64url .ic segment during a person-only save.',
    capability: 'spreadsheet.save', mutation: true, confirmation: 'none',
    inputSchema: { type: 'object', properties: {
      workbookId: { type: 'string', maxLength: 36 }, saveId: { type: 'string', maxLength: 36 }, offset: { type: 'integer' },
      chunks: { type: 'array', maxItems: MAX_UPLOAD_SEGMENTS, items: { type: 'string', maxLength: MAX_UPLOAD_SEGMENT_CHARS } },
    }, required: ['workbookId', 'saveId', 'offset', 'chunks'], additionalProperties: false },
    resultProjection: { allow: ['nextOffset'] },
  })
  save_chunk(input: { workbookId: string; saveId: string; offset: number; chunks: string[] } = {} as { workbookId: string; saveId: string; offset: number; chunks: string[] }) {
    requirePerson(this.context.actor);
    if (!isPlainObject(input) || !Number.isSafeInteger(input.offset) || input.offset < 0 || !Array.isArray(input.chunks)
      || input.chunks.length < 1 || input.chunks.length > MAX_UPLOAD_SEGMENTS
      || input.chunks.some((chunk) => typeof chunk !== 'string' || !chunk || chunk.length > MAX_UPLOAD_SEGMENT_CHARS || !/^[A-Za-z0-9_-]+$/u.test(chunk))) reject('SAVE_INPUT_INVALID');
    const metadata = saveUploadMeta(this.workspaceRoot, input.workbookId, input.saveId);
    const folder = saveUploadDir(this.workspaceRoot, metadata.workbookId, metadata.saveId);
    const tempPath = join(folder, 'workbook.ic.tmp');
    if (lstatSync(tempPath).isSymbolicLink() || !lstatSync(tempPath).isFile()) reject('SAVE_NOT_FOUND');
    const current = statSync(tempPath).size;
    if (input.offset !== current) reject('SAVE_SEQUENCE_INVALID');
    const chunk = Buffer.concat(input.chunks.map((segment) => Buffer.from(segment, 'base64url')));
    if (!chunk.length || current + chunk.length > metadata.bytes || current + chunk.length > MAX_IC_BYTES) reject('SAVE_INPUT_INVALID');
    appendFileSync(tempPath, chunk);
    return { nextOffset: current + chunk.length };
  }

  @Tool({
    name: 'save_commit', description: 'Verify and atomically replace workbook.ic for a person-only save.',
    capability: 'spreadsheet.save', mutation: true, confirmation: 'none',
    inputSchema: { type: 'object', properties: { workbookId: { type: 'string', maxLength: 36 }, saveId: { type: 'string', maxLength: 36 } }, required: ['workbookId', 'saveId'], additionalProperties: false },
    resultProjection: { allow: ['workbookId', 'size', 'sha256', 'savedAt'] },
  })
  save_commit(input: { workbookId: string; saveId: string } = {} as { workbookId: string; saveId: string }) {
    requirePerson(this.context.actor);
    if (!isPlainObject(input)) reject('SAVE_ID_INVALID');
    const metadata = saveUploadMeta(this.workspaceRoot, input.workbookId, input.saveId);
    const folder = saveUploadDir(this.workspaceRoot, metadata.workbookId, metadata.saveId);
    const tempPath = join(folder, 'workbook.ic.tmp');
    if (lstatSync(tempPath).isSymbolicLink() || !lstatSync(tempPath).isFile()) reject('SAVE_NOT_FOUND');
    const bytes = readFileSync(tempPath);
    if (bytes.length !== metadata.bytes) reject('SAVE_INCOMPLETE');
    const digest = sha256(bytes);
    if (digest !== metadata.sha256) reject('SAVE_HASH_MISMATCH');
    try { Model.fromBytes(bytes, 'en'); } catch { reject('WORKBOOK_BYTES_INVALID'); }

    const workbookFolder = workbookDir(this.workspaceRoot, metadata.workbookId);
    acquireSaveLock(workbookFolder, metadata.saveId);
    try {
      const current = readWorkbookBytes(this.workspaceRoot, metadata.workbookId);
      if (sha256(current.bytes) !== metadata.expectedSha256) reject('SAVE_CONFLICT');
      const workbookPath = join(workbookFolder, 'workbook.ic');
      const metaPath = join(workbookFolder, 'meta.json');
      const metaTempPath = join(workbookFolder, `.meta-${metadata.saveId}.tmp`);
      const backupPath = join(workbookFolder, `.workbook-${metadata.saveId}.backup`);
      const meta = readMeta(this.workspaceRoot, metadata.workbookId) as ReturnType<typeof readMeta> & { size?: number; sha256?: string; savedAt?: string; workbookSize?: number };
      const savedAt = new Date(this.context.nowMs).toISOString();
      meta.size = bytes.length;
      meta.sha256 = digest;
      meta.workbookSize = bytes.length;
      meta.workbookSha256 = digest;
      meta.savedAt = savedAt;
      writeFileSync(metaTempPath, `${JSON.stringify(meta, null, 2)}\n`, { flag: 'wx' });
      copyFileSync(workbookPath, backupPath);
      let workbookReplaced = false;
      try {
        renameSync(tempPath, workbookPath);
        workbookReplaced = true;
        try { renameSync(metaTempPath, metaPath); }
        catch (error) {
          renameSync(backupPath, workbookPath);
          workbookReplaced = false;
          throw error;
        }
      } catch {
        rmSync(metaTempPath, { force: true });
        if (existsSync(backupPath) && !workbookReplaced) rmSync(backupPath, { force: true });
        reject('SAVE_WRITE_FAILED');
      }
      rmSync(backupPath, { force: true });
      rmSync(folder, { recursive: true, force: true });
      return { workbookId: metadata.workbookId, size: bytes.length, sha256: digest, savedAt };
    } finally {
      releaseSaveLock(workbookFolder, metadata.saveId);
    }
  }

  @Tool({
    name: 'save_cancel', description: 'Discard an unfinished person-only .ic save upload.',
    capability: 'spreadsheet.save', mutation: true, confirmation: 'none',
    inputSchema: { type: 'object', properties: { workbookId: { type: 'string', maxLength: 36 }, saveId: { type: 'string', maxLength: 36 } }, required: ['workbookId', 'saveId'], additionalProperties: false },
    resultProjection: { allow: ['cancelled'] },
  })
  save_cancel(input: { workbookId: string; saveId: string } = {} as { workbookId: string; saveId: string }) {
    requirePerson(this.context.actor);
    if (!isPlainObject(input)) reject('SAVE_ID_INVALID');
    const metadata = saveUploadMeta(this.workspaceRoot, input.workbookId, input.saveId);
    rmSync(saveUploadDir(this.workspaceRoot, metadata.workbookId, metadata.saveId), { recursive: true, force: true });
    return { cancelled: true };
  }

  @Tool({
    name: 'list_workbooks', description: 'List previously imported workbooks, newest first.',
    capability: 'spreadsheet.read', mutation: false, confirmation: 'none',
    inputSchema: { type: 'object', properties: {}, required: [], additionalProperties: false },
    resultProjection: { allow: ['items'] },
  })
  list_workbooks() {
    const root = storageRoot(this.workspaceRoot);
    if (!existsSync(root)) return { items: [] };
    const items: Array<{ workbookId: string; name: string; source: string; importedAt: string; sheetCount: number }> = [];
    for (const entry of readdirSync(root, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.isSymbolicLink() || !validWorkbookId(entry.name)) continue;
      try {
        const meta = readMeta(this.workspaceRoot, entry.name);
        const source = meta.source.kind === 'workspace' ? meta.source.ref ?? '' : meta.source.name ?? meta.name;
        items.push({ workbookId: meta.workbookId, name: meta.name, source, importedAt: meta.importedAt, sheetCount: meta.sheetCount });
      } catch { /* ignore incomplete or invalid directories */ }
    }
    items.sort((a, b) => b.importedAt.localeCompare(a.importedAt));
    return { items: items.slice(0, 200) };
  }

  @Tool({
    name: 'read_workbook', description: 'Read imported IronCalc workbook bytes in pages sized to the Host action result limit.',
    capability: 'spreadsheet.read', mutation: false, confirmation: 'none',
    inputSchema: { type: 'object', properties: { workbookId: { type: 'string', maxLength: 36 }, offset: { type: 'integer' } }, required: ['workbookId', 'offset'], additionalProperties: false },
    resultProjection: { allow: ['chunk', 'nextOffset', 'hasMore', 'version', 'report'] },
  })
  read_workbook(input: { workbookId: string; offset: number } = {} as { workbookId: string; offset: number }) {
    if (!isPlainObject(input) || !Number.isSafeInteger(input.offset) || input.offset < 0) reject('WORKBOOK_OFFSET_INVALID');
    const { bytes, meta } = readWorkbookBytes(this.workspaceRoot, input.workbookId);
    if (input.offset > bytes.length) reject('WORKBOOK_OFFSET_INVALID');
    const version = `sha256-${sha256(bytes)}`;
    const report = input.offset === 0 ? meta.report : undefined;
    const reportFields = report === undefined ? {} : { report };
    const emptyResult = {
      chunk: '',
      nextOffset: input.offset,
      hasMore: input.offset < bytes.length,
      version,
      ...reportFields,
    };
    const availableChunkBytes = HOST_ACTION_OUTPUT_MAX_BYTES
      - HOST_ACTION_OUTPUT_RESERVE_BYTES
      - Buffer.byteLength(JSON.stringify(emptyResult));
    let pageBytes = Math.min(
      READ_WORKBOOK_MAX_PAGE_BYTES,
      bytes.length - input.offset,
      Math.floor(Math.max(0, availableChunkBytes) * 3 / 4),
    );
    if (pageBytes < bytes.length - input.offset && pageBytes > 2) pageBytes -= pageBytes % 3;

    for (let attempt = 0; attempt < 4 && pageBytes > 0; attempt += 1) {
      const end = input.offset + pageBytes;
      const result = {
        chunk: Buffer.from(bytes.subarray(input.offset, end)).toString('base64url'),
        nextOffset: end,
        hasMore: end < bytes.length,
        version,
        ...reportFields,
      };
      const outputBytes = Buffer.byteLength(JSON.stringify(result));
      if (outputBytes + HOST_ACTION_OUTPUT_RESERVE_BYTES <= HOST_ACTION_OUTPUT_MAX_BYTES) return result;
      const excessBytes = outputBytes + HOST_ACTION_OUTPUT_RESERVE_BYTES - HOST_ACTION_OUTPUT_MAX_BYTES;
      const reduction = Math.max(3, Math.ceil(excessBytes * 3 / 4) + 3);
      pageBytes -= reduction;
    }
    reject('WORKBOOK_OUTPUT_TOO_LARGE');
  }

  @Tool({
    name: 'read_range', description: 'Read cell values, formulas, and displayed values for up to 500 cells.',
    capability: 'spreadsheet.read', mutation: false, confirmation: 'none',
    inputSchema: { type: 'object', properties: { workbookId: { type: 'string', maxLength: 36 }, sheet: { type: 'string', maxLength: 128 }, range: { type: 'string', maxLength: 32 } }, required: ['workbookId', 'sheet', 'range'], additionalProperties: false },
    resultProjection: { allow: ['sheet', 'range', 'cells'] },
  })
  read_range(input: { workbookId: string; sheet: string; range: string } = {} as { workbookId: string; sheet: string; range: string }) {
    if (!isPlainObject(input) || typeof input.sheet !== 'string' || !input.sheet || input.sheet.length > 128) reject('SHEET_INVALID');
    const parsed = parseRange(input.range);
    const { bytes } = readWorkbookBytes(this.workspaceRoot, input.workbookId);
    let model: Model;
    try { model = Model.fromBytes(bytes, 'en'); } catch { throw new AppError('WORKBOOK_BYTES_INVALID'); }
    const sheetIndex = model.getWorksheetsProperties().findIndex((sheet) => sheet.name === input.sheet);
    if (sheetIndex < 0) reject('SHEET_NOT_FOUND');
    const cells: Array<{ address: string; value: unknown; formula: string | null; formattedValue: string }> = [];
    for (let row = parsed.startRow; row <= parsed.endRow; row++) {
      for (let column = parsed.startColumn; column <= parsed.endColumn; column++) {
        cells.push({
          address: `${colLabel(column)}${row}`,
          value: model.getCellValue(sheetIndex, row, column),
          formula: model.getCellFormula(sheetIndex, row, column),
          formattedValue: model.getFormattedCellValue(sheetIndex, row, column),
        });
      }
    }
    if (Buffer.byteLength(JSON.stringify(cells), 'utf8') > 1_500_000) reject('RANGE_RESULT_TOO_LARGE');
    return { sheet: input.sheet, range: parsed.label, cells };
  }
}
