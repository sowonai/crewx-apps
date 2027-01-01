# Spreadsheet

![Spreadsheet with an imported garden budget workbook: monthly costs, subtotals and totals](../screenshots/spreadsheet.png)

Imports XLSX workbooks into an IronCalc view, reports import changes, and lets an agent read cell ranges.

Example requests:

- Import the fictional budget workbook and summarize its totals by category.
- Read cells A1 through C8 from the selected sheet.
- Explain which formulas or workbook features changed during import.

Run `npm install`, `npm run build`, and `npm test` from this folder. The portable tests use fictional values and exercise small formatting helpers.

Imported workbooks are stored under `docs/apps/spreadsheet/` in the CrewX workspace. `sample/fictional-budget.xlsx` is a small, invented workbook that can be imported by the App.

## Known host limits

The App requires CrewX file and action APIs. The workbook renderer uses IronCalc's WASM package. `crewx app build` requires the host CrewX CLI and SDK; a redistributable public SDK package was not verified in the current package registry metadata.
