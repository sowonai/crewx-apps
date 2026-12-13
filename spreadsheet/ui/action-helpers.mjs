export function createSerialActionQueue(execute) {
  let tail = Promise.resolve();
  return (...args) => {
    const request = tail.then(() => execute(...args));
    tail = request.then(() => undefined, () => undefined);
    return request;
  };
}

export function selectAutoOpenWorkbook({ previousState, nextState, result, screenReady }) {
  if (!screenReady) return null;

  const previousWorkbookId = previousState?.workbookId;
  if (result?.workbookId && result.workbookId !== previousWorkbookId) {
    return {
      workbookId: result.workbookId,
      name: result.name ?? nextState?.workbookName ?? '',
      report: result.report ?? null,
    };
  }

  const isReadOrListResult = Array.isArray(result?.items) || typeof result?.chunk === 'string' || Array.isArray(result?.cells);
  if (!isReadOrListResult && nextState?.status === 'ready' && nextState.workbookId && nextState.workbookId !== previousWorkbookId) {
    return {
      workbookId: nextState.workbookId,
      name: nextState.workbookName ?? '',
      report: null,
    };
  }

  return null;
}

export function createSaveSnapshot({ model, workbookId, expectedSha256 }) {
  return Object.freeze({ model, workbookId, expectedSha256 });
}

export function encodeBase64Url(bytes) {
  let encoded = '';
  const sliceSize = 49_152; // 3-byte aligned and below argument-count limits for String.fromCharCode.
  for (let offset = 0; offset < bytes.length; offset += sliceSize) {
    encoded += btoa(String.fromCharCode(...bytes.subarray(offset, Math.min(bytes.length, offset + sliceSize))));
  }
  return encoded.replace(/\+/gu, '-').replace(/\//gu, '_').replace(/=+$/gu, '');
}

export function shouldDeferWorkbookOpen({ isSaving, currentWorkbookId, nextWorkbookId }) {
  return Boolean(isSaving && currentWorkbookId && nextWorkbookId && currentWorkbookId !== nextWorkbookId);
}
