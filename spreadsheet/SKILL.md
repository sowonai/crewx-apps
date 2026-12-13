---
name: spreadsheet
description: Import workbooks and read cell ranges with the Spreadsheet App.
---

# Spreadsheet agent guide

Use the App to import a workbook, inspect the import report, and answer questions from selected cells. The workbook under `sample/` contains invented budget values.

## Safe workflow

1. Call `list_xlsx` and use a returned file reference with `import_xlsx`.
2. Read the import report before summarizing a workbook. Mention recalculated or unsupported features when they affect the answer.
3. Use `read_range` for the requested cells. Include sheet names and cell references when reporting results.
4. Do not overwrite the source workbook. Saving an edited IronCalc copy is a person-only action; never claim that an agent saved it.
5. Do not copy a user's workbook into this public reference repository.

Imported workbooks are stored under `docs/apps/spreadsheet/`. Uploads and saves use the host's size, integrity, and permission checks; follow the live action schemas.
