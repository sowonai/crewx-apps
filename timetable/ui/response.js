const FAILURE_OUTCOMES = new Set(['error', 'failed', 'failure', 'rejected']);
const FAILURE_CODE_PATTERN = /DOCUMENT_CHANGED|DOCUMENT_NOT_FOUND|ENTRY_NOT_FOUND|OVERLAP|INVALID_TIME|INVALID_TITLE|INVALID_ENTRY|INVALID_TYPE|INVALID_THEME|INVALID_DAYS|PARSE_ERROR|LEGACY_FORMAT|FILESYSTEM_ERROR|INPUT_INVALID|LOCK_TIMEOUT|EXEC_TIMEOUT|EXECUTION_FAILED|-32001/iu;

function payloadsFrom(result) {
  const structured = result?.structuredContent;
  return [structured, structured?.result].filter((value) => value && typeof value === 'object');
}

function explicitFailure(result, thrown) {
  const payloads = payloadsFrom(result);
  const code = payloads.map((payload) => payload.errorCode)
    .find((value) => value !== undefined && value !== null && String(value) !== '')
    ?? result?.error?.code
    ?? thrown?.code;
  if (code !== undefined && code !== null && String(code) !== '') return String(code);

  const outcome = payloads.map((payload) => payload.outcome)
    .find((value) => typeof value === 'string' && FAILURE_OUTCOMES.has(value.trim().toLowerCase()));
  if (outcome) return outcome.trim().toUpperCase();

  if (payloads.some((payload) => payload.ok === false || payload.success === false)) {
    return 'REQUEST_FAILED';
  }
  return '';
}

export function resultText(result) {
  const content = Array.isArray(result?.content) ? result.content : [];
  return content.filter((item) => item && item.type === 'text').map((item) => item.text).join('\n').trim();
}

export function failureCode(result, thrown) {
  const structuredFailure = explicitFailure(result, thrown);
  if (structuredFailure) return structuredFailure;

  if (thrown) return String(thrown.message ?? '').match(FAILURE_CODE_PATTERN)?.[0] ?? '';
  if (result?.isError === true) return resultText(result).match(FAILURE_CODE_PATTERN)?.[0] ?? '';
  return '';
}

export function responseFailed(result, thrown) {
  return Boolean(thrown || result?.isError === true || explicitFailure(result, thrown));
}

export function isUncertainCode(code, error) {
  return code === 'DOCUMENT_CHANGED' || code === '-32001'
    || /(?:-32001|timeout|timed out|시간 초과)/iu.test(String(error?.message ?? ''));
}
