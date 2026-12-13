import { readFileSync, writeFileSync } from 'node:fs';
import { Model } from '@ironcalc/nodejs';

const configPath = process.argv[2];
let resultPath = '';
try {
  const config = JSON.parse(readFileSync(configPath, 'utf8'));
  resultPath = config.resultPath;
  const model = Model.fromXlsx(config.sourcePath, 'en', 'UTC', 'en');
  const before = [];
  const properties = model.getWorksheetsProperties();
  for (let sheetIndex = 0; sheetIndex < properties.length; sheetIndex++) {
    const sheet = config.sheets[sheetIndex];
    if (!sheet) continue;
    for (const cell of sheet.formulaCells) {
      if (model.getCellFormula(sheetIndex, cell.row, cell.column) === null) continue;
      before.push({ ...cell, sheetIndex, sheetName: properties[sheetIndex].name, value: model.getCellValue(sheetIndex, cell.row, cell.column) });
    }
  }
  model.evaluate();
  let changedCells = 0;
  const examples = [];
  for (const cell of before) {
    const after = model.getCellValue(cell.sheetIndex, cell.row, cell.column);
    if (Object.is(cell.value, after)) continue;
    changedCells++;
    if (examples.length < 10) examples.push({ cell: `${cell.sheetName}!${cell.address}`, before: cell.value, after });
  }
  writeFileSync(config.workbookPath, model.toBytes(), { flag: 'wx' });
  writeFileSync(resultPath, JSON.stringify({ ok: true, recalc: { changedCells, examples } }), { flag: 'wx' });
} catch (error) {
  if (resultPath) {
    const message = error instanceof Error ? error.message : '';
    const code = /password|encrypt/iu.test(message) ? 'XLSX_ENCRYPTED' : 'XLSX_IMPORT_FAILED';
    try { writeFileSync(resultPath, JSON.stringify({ ok: false, code }), { flag: 'wx' }); } catch { /* the parent reports a generic import failure */ }
  }
  process.exitCode = 1;
}
