import { getDocFromServer, getDocFromCache, getDocsFromServer, getDocsFromCache } from 'firebase/firestore';

export function isReadNetworkError(error) {
  const code = String(error?.code || '').replace(/^firestore\//, '');
  return ['unavailable', 'deadline-exceeded', 'local-timeout', 'aborted', 'network-request-failed'].includes(code)
    || (!code && /Failed to get document from server|client is offline|network request failed/i.test(error?.message || ''));
}
export function createSafeReaders(api) {
  async function read(ref, list, { timeoutMs = 6000, requireFresh = false } = {}) {
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) throw new Error('Некорректный таймаут Firestore');
    let timer;
    try {
      return await Promise.race([
        Promise.resolve().then(() => (list ? api.getDocsFromServer : api.getDocFromServer)(ref)),
        new Promise((_, reject) => { timer = setTimeout(() => { const e = new Error('Истекло время ожидания Firestore'); e.code = 'local-timeout'; reject(e); }, timeoutMs); })
      ]);
    } catch (error) {
      if (!isReadNetworkError(error)) throw error;
      if (!requireFresh) {
        try {
          const snapshot = await (list ? api.getDocsFromCache : api.getDocFromCache)(ref);
          if (list || snapshot.exists()) return snapshot;
        } catch { /* Cache miss is not a server-authoritative deletion. */ }
      }
      const safe = new Error(requireFresh ? 'Для этого действия требуется подтверждение сервера. Проверьте сеть и повторите.' : 'Нет соединения с Firestore и сохранённой копии данных. Повторите после восстановления сети.');
      safe.code = 'unavailable'; throw safe;
    } finally { clearTimeout(timer); }
  }
  return { safeGetDoc: (ref, options) => read(ref, false, options), safeGetDocs: (ref, options) => read(ref, true, options) };
}
export const { safeGetDoc, safeGetDocs } = createSafeReaders({ getDocFromServer, getDocFromCache, getDocsFromServer, getDocsFromCache });
