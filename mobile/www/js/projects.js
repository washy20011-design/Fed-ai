import { listRecords, putRecord, removeRecord, getFile, listFiles } from './db.js';
import { $, element, button, guard, toast } from './ui.js';
import { archiveEntries, readArchiveSelection } from './documents.js';

export function mountProjects({ ui, uid, files, authorize, onChange }) {
  let selected = null, disposed = false;
  async function access() { if (disposed) throw new Error('Профиль изменился'); await authorize(uid); }
  async function refresh() {
    await access(); const projects = await listRecords(uid, 'projects', { limit: 1000 }); if (disposed) return;
    $('#projectList').replaceChildren();
    for (const project of projects) $('#projectList').append(button(project.name + (selected?.id === project.id ? ' ✓' : ''), guard(() => edit(project)), 'side-btn'));
    $('#projectValue').textContent = selected?.name || 'Нет';
    return projects;
  }
  async function selectArchive(attachment) {
    await access(); const stored = await getFile(uid, attachment.localId); if (!stored) throw new Error('Архив отсутствует на устройстве');
    const entries = (await archiveEntries(stored.blob)).filter(entry => /\.(txt|md|json|js|mjs|jsx|ts|tsx|py|html|css|java|kt|go|rs|ya?ml|toml|xml|svg|sh|sql)$/i.test(entry.path) && entry.size <= 2 * 1024 ** 2 && !entry.encrypted);
    const panel = ui.createLayer('layerArchive', 'Выберите исходники ZIP');
    const search = element('input', 'local-search'); search.placeholder = 'Поиск по пути';
    const list = element('div'), selection = new Set(attachment.selectedEntries || []); let limit = 200, settled = false;
    return new Promise(resolve => {
      const finish = value => { if (settled) return; settled = true; panel.remove(); resolve(value); };
      function render() {
        const filtered = entries.filter(entry => entry.path.toLowerCase().includes(search.value.toLowerCase())); list.replaceChildren();
        for (const entry of filtered.slice(0, limit)) {
          const label = element('label', 'local-file-row'), input = element('input'); input.type = 'checkbox'; input.checked = selection.has(entry.path);
          input.onchange = () => { if (input.checked) selection.add(entry.path); else selection.delete(entry.path); };
          label.append(input, element('span', 'grow mono', entry.path), element('small', '', String(entry.size) + ' Б')); list.append(label);
        }
        if (filtered.length > limit) list.append(button('Ещё 200', () => { limit += 200; render(); }));
      }
      search.oninput = () => { limit = 200; render(); };
      panel.body.append(search, element('p', 'hint', 'Исключены .env/.git/node_modules и бинарные файлы. В запрос попадут только выбранные исходники, в пределах 40000 символов.'), list,
        button('Использовать выбранные', guard(async () => { if (!selection.size) throw new Error('Выберите исходники'); await readArchiveSelection(stored.blob, [...selection]); finish({ ...attachment, selectedEntries: [...selection] }); }), 'btn primary'));
      panel.layer.addEventListener('fed-close', () => { if (!settled) { settled = true; resolve(null); setTimeout(() => panel.remove(), 330); } }, { once: true }); render(); ui.openLayer('layerArchive');
    });
  }
  async function edit(project = { id: crypto.randomUUID(), name: '', instructions: '', selectedFileIds: [] }) {
    await access(); const body = $('#projectBody'); body.replaceChildren();
    const name = element('input', 'local-search'); name.value = project.name; name.placeholder = 'Название проекта'; name.maxLength = 120;
    const instructions = element('textarea', 'local-search'); instructions.value = project.instructions || ''; instructions.placeholder = 'Постоянные инструкции проекта'; instructions.rows = 6; instructions.maxLength = 16000;
    const inventory = element('div'), selectedFileIds = new Set(project.selectedFileIds || []);
    const rows = (await listFiles(uid)).filter(file => file.projectId === project.id);
    for (const file of rows) {
      const row = element('label', 'local-file-row'), check = element('input'); check.type = 'checkbox'; check.checked = selectedFileIds.has(file.id);
      check.onchange = () => { if (check.checked) selectedFileIds.add(file.id); else selectedFileIds.delete(file.id); };
      row.append(check, element('span', 'grow', file.name), button('Удалить', guard(async event => { event.preventDefault(); await files.remove(file.id); selectedFileIds.delete(file.id); row.remove(); }), 'mini')); inventory.append(row);
    }
    const upload = element('input'); upload.type = 'file'; upload.multiple = true;
    upload.onchange = guard(async () => { for (const file of upload.files) await files.import(file, { projectId: project.id }); await edit({ ...project, name: name.value, instructions: instructions.value, selectedFileIds: [...selectedFileIds] }); });
    async function save() { await access(); const next = { ...project, name: name.value.trim(), instructions: instructions.value, selectedFileIds: [...selectedFileIds], updatedAt: new Date().toISOString(), createdAt: project.createdAt || new Date().toISOString() }; if (!next.name) throw new Error('Введите название'); await putRecord(uid, 'projects', project.id, next); selected = next; await refresh(); onChange(); return next; }
    body.append(name, instructions, element('p', 'hint', 'Отметьте файлы, которые можно отправить модели в контексте проекта.'), inventory, upload,
      button('Сохранить и использовать', guard(async () => { await save(); ui.closeLayer('layerProject'); }),'btn primary'),
      button('Без проекта', guard(async () => { selected = null; await refresh(); ui.closeLayer('layerProject'); })),
      button('Удалить проект', guard(async () => { if (!window.confirm('Удалить проект? Локальные файлы удаляются отдельно.')) return; await removeRecord(uid, 'projects', project.id); if (selected?.id === project.id) selected = null; await refresh(); onChange(); ui.closeLayer('layerProject'); })));
    ui.openLayer('layerProject');
  }
  const newProject = guard(() => edit()), selectProject = guard(async () => {
    const projects = await refresh(); const body = $('#projectBody'); body.replaceChildren();
    body.append(button('Без проекта', guard(async () => { selected = null; await refresh(); ui.closeLayer('layerProject'); }), 'row'));
    for (const project of projects) body.append(button(project.name, guard(async () => { selected = project; await refresh(); ui.closeLayer('layerProject'); }), 'row'));
    body.append(button('Создать проект', newProject, 'row')); ui.openLayer('layerProject');
  });
  $('#sideNewProject').onclick = newProject; $('#rowProject').onclick = selectProject;
  return {
    get selected() { return selected; }, refresh, selectArchive,
    async context() {
      await access(); if (!selected) return '';
      let text = 'Инструкции проекта:\n' + selected.instructions;
      for (const id of selected.selectedFileIds || []) { const parts = await files.resolve({ localId: id, kind: 'file' }, { maxTextChars: Math.max(512, 40000 - text.length) }); for (const part of parts) if (part.type === 'text') text += '\n' + part.text; if (text.length > 40000) throw new Error('Контекст проекта больше 40000 символов. Выберите меньше файлов'); }
      return text;
    },
    dispose() { disposed = true; selected = null; $('#projectBody').replaceChildren(); }
  };
}
