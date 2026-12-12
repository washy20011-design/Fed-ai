import { Capacitor } from '@capacitor/core';
import { App } from '@capacitor/app';

export function viewportMetrics({ innerHeight, visualHeight, visualTop = 0 }) {
  const layout = Math.max(1, Number(innerHeight) || 1);
  const height = Math.max(1, Math.min(layout, Number(visualHeight) || layout));
  const top = Math.max(0, Number(visualTop) || 0);
  return { height: Math.round(height), keyboardInset: Math.round(Math.max(0, layout - height - top)) };
}
export function createBackDispatcher() {
  const handlers = new Map();
  let sequence = 0, busy = false;
  return {
    register(handler, priority = 0) {
      if (typeof handler !== 'function') throw new TypeError('Нужен обработчик кнопки Назад');
      const id = ++sequence;
      handlers.set(id, { handler, priority, id });
      return () => handlers.delete(id);
    },
    async dispatch() {
      if (busy) return true;
      busy = true;
      try {
        const ordered = [...handlers.values()].sort((a, b) => b.priority - a.priority || b.id - a.id);
        for (const entry of ordered) {
          if (handlers.has(entry.id) && await entry.handler()) return true;
        }
        return false;
      } finally { busy = false; }
    },
    clear() { handlers.clear(); }
  };
}
export const backDispatcher = createBackDispatcher();
let installed = false;
export async function installAndroid({ onError = console.error } = {}) {
  if (installed) throw new Error('Android-адаптер уже установлен');
  installed = true;
  let disposed = false, frame = 0;
  const nativeListeners = [], cleanups = [];
  const root = document.documentElement;
  const previousProperties = new Map(['--app-height', '--keyboard-inset', '--composer-height'].map(name => [name, root.style.getPropertyValue(name)]));
  function measure() {
    frame = 0;
    if (disposed) return;
    const viewport = window.visualViewport;
    // Pinch zoom is not a software keyboard event; do not resize the app for it.
    if (viewport && Math.abs(viewport.scale - 1) > 0.05) return;
    const metrics = viewportMetrics({ innerHeight: window.innerHeight, visualHeight: viewport?.height, visualTop: viewport?.offsetTop });
    root.style.setProperty('--app-height', metrics.height + 'px');
    root.style.setProperty('--keyboard-inset', metrics.keyboardInset + 'px');
    const keyboard = metrics.keyboardInset > 120 || (window.screen.height - metrics.height > 180 && /INPUT|TEXTAREA/.test(document.activeElement?.tagName || ''));
    root.classList.toggle('keyboard-open', keyboard);
    const composer = document.querySelector('.composerWrap');
    if (composer) root.style.setProperty('--composer-height', Math.ceil(composer.getBoundingClientRect().height) + 'px');
  }
  function schedule() { if (!disposed && !frame) frame = requestAnimationFrame(measure); }
  function listen(target, name, callback) {
    target?.addEventListener(name, callback, { passive: true });
    cleanups.push(() => target?.removeEventListener(name, callback));
  }
  listen(window, 'resize', schedule);
  listen(window, 'orientationchange', schedule);
  listen(window.visualViewport, 'resize', schedule);
  listen(window.visualViewport, 'scroll', schedule);
  listen(document, 'focusin', schedule);
  listen(document, 'focusout', schedule);
  if (typeof ResizeObserver !== 'undefined') {
    const observer = new ResizeObserver(schedule);
    const composer = document.querySelector('.composerWrap');
    if (composer) observer.observe(composer);
    cleanups.push(() => observer.disconnect());
  }
  const onKeyDown = event => {
    if (event.key !== 'Escape' || event.defaultPrevented) return;
    event.preventDefault();
    void backDispatcher.dispatch().catch(onError);
  };
  document.addEventListener('keydown', onKeyDown);
  cleanups.push(() => document.removeEventListener('keydown', onKeyDown));
  measure();
  if (Capacitor.isNativePlatform()) {
    try {
      const back = await App.addListener('backButton', () => {
        void (async () => {
          // UI handlers close nested panes, artifacts, sheets and drawer before root exit.
          if (await backDispatcher.dispatch()) return;
          const focused = document.activeElement;
          if (root.classList.contains('keyboard-open') && /INPUT|TEXTAREA/.test(focused?.tagName || '')) {
            focused.blur(); return;
          }
          if (window.confirm('Выйти из klee?')) await App.exitApp();
        })().catch(onError);
      });
      if (disposed) await back.remove(); else nativeListeners.push(back);
    } catch (error) { onError(error); }
  }
  return async () => {
    if (disposed) return;
    disposed = true; installed = false;
    cancelAnimationFrame(frame);
    for (const cleanup of cleanups) cleanup();
    for (const listener of nativeListeners) await listener.remove();
    for (const [name, value] of previousProperties) {
      if (value) root.style.setProperty(name, value); else root.style.removeProperty(name);
    }
    root.classList.remove('keyboard-open');
  };
}

export async function installPrivacyLock(vault,hasActiveStreams=()=>false) {
  const lock = () => {if(!hasActiveStreams())vault.lock();};
  const visibility = () => { if (document.visibilityState === 'hidden') lock(); };
  const streams=()=>{if(document.hidden)lock();};window.addEventListener('klee-streams',streams);
  document.addEventListener('visibilitychange', visibility);
  let native;
  try {
    if (Capacitor.isNativePlatform()) native = await App.addListener('appStateChange', event => { if (!event.isActive) lock(); });
  } catch (error) {
    document.removeEventListener('visibilitychange', visibility);
    throw error;
  }
  return async () => {
    document.removeEventListener('visibilitychange', visibility);
    await native?.remove();window.removeEventListener('klee-streams',streams);
    vault.lock();
  };
}
