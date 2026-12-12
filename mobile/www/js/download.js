import { Capacitor, registerPlugin } from '@capacitor/core';
export const NativeFiles = registerPlugin('FedFiles');
export async function saveBlob(blob, name, { signal,offerActions=false } = {}) {
  if (!(blob instanceof Blob)) throw new TypeError('Нужен Blob');
  if(signal?.aborted)throw new DOMException('Сохранение остановлено','AbortError');
  if (!Capacitor.isNativePlatform()) {
    const url = URL.createObjectURL(blob), link = document.createElement('a'); link.href = url; link.download = name; link.click(); setTimeout(() => URL.revokeObjectURL(url), 1000); return;
  }
  if (signal?.aborted) throw new DOMException('Сохранение остановлено', 'AbortError');
  const session = await NativeFiles.begin({ name, type: blob.type || 'application/octet-stream', size: blob.size });
  const cancel = () => { void NativeFiles.cancel({ id: session.id }).catch(() => {}); }; signal?.addEventListener('abort', cancel, { once: true });
  try {
    for (let offset = 0; offset < blob.size; offset += 65536) {
      if (signal?.aborted) throw new DOMException('Сохранение остановлено', 'AbortError');
      const bytes = new Uint8Array(await blob.slice(offset, offset + 65536).arrayBuffer()); let text = '';
      for (let index = 0; index < bytes.length; index += 8192) text += String.fromCharCode(...bytes.subarray(index, index + 8192));
      await NativeFiles.append({ id: session.id, data: btoa(text) });
    }
    if (signal?.aborted) throw new DOMException('Сохранение остановлено', 'AbortError');
    await NativeFiles.finish({ id: session.id,offerActions });
  } catch (error) { cancel(); throw error; }
  finally { signal?.removeEventListener('abort', cancel); }
}

export function exportFileName(name,extension){
 if(!['docx','xlsx','csv'].includes(extension))throw new Error('Неизвестный формат экспорта');
 const base=String(name||'klee').replace(/[\u0000-\u001f\u007f/\\<>:"|?*]/g,'_').replace(/\.(docx|xlsx|csv)$/i,'').trim().slice(0,100)||'klee';return base+'.'+extension;
}
export async function saveExport(blob,name,extension,options={}){return saveBlob(blob,exportFileName(name,extension),{...options,offerActions:true});}
