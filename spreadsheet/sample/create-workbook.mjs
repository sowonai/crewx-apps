import ExcelJS from 'exceljs';

const workbook = new ExcelJS.Workbook();
workbook.creator = 'CrewX sample generator';
workbook.created = new Date('2027-01-01T00:00:00.000Z');
workbook.modified = new Date('2027-01-01T00:00:00.000Z');
const sheet = workbook.addWorksheet('Fictional Budget');
sheet.addRows([
  ['Category', 'Planned', 'Actual'],
  ['Materials', 120, 105],
  ['Tools', 80, 72],
  ['Events', 60, 54],
  ['Total', 260, 231],
]);
await workbook.xlsx.writeFile(new URL('./fictional-budget.xlsx', import.meta.url));
