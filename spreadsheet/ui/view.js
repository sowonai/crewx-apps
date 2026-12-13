import { App } from '@modelcontextprotocol/ext-apps';
import { renderShareDocument } from './share-view.mjs';

const app = new App({ name: 'Spreadsheet', version: '0.2.0' });
const root = document.getElementById('shared-tables');

const LABELS = {
  ko: {
    loading: '공유한 스프레드시트를 여는 중입니다.',
    empty: '표가 없습니다.',
    missing: '공유 문서를 열 수 없습니다.',
  },
  en: {
    loading: 'Opening the shared spreadsheet…',
    empty: 'No tables were found in this document.',
    missing: 'The shared document could not be opened.',
  },
};

function labels(locale) {
  return locale?.toLowerCase().startsWith('ko') ? LABELS.ko : LABELS.en;
}

async function fileCall(name, args) {
  const result = await app.callServerTool({ name, arguments: args });
  if (result.isError) {
    const code = result.structuredContent?.error?.code ?? 'IO_ERROR';
    throw Object.assign(new Error(name), { code });
  }
  return result.structuredContent ?? {};
}

async function main() {
  await app.connect();
  const context = app.getHostContext() ?? {};
  const copy = labels(context.locale);
  const view = context['dev.crewx'];
  if (view?.mode !== 'view' || typeof view.ref !== 'string' || !view.ref.endsWith('.md')) throw new Error('MISSING_DOCUMENT');
  const file = await fileCall('crewx_files_read', { ref: view.ref });
  renderShareDocument(root, file.text, copy);
}

main().catch(() => {
  const copy = labels(app.getHostContext()?.locale);
  root.replaceChildren();
  const message = document.createElement('p');
  message.textContent = copy.missing;
  root.append(message);
});
