import { clone, createCell, canMove, newExercise, filenameOK, projectWorkspace, exerciseFile, normalizeEvaluation } from '../dist/activity-model.js';
import { parseNotebook, exportNotebook } from '../dist/notebook.js';
import { renderMarkdown } from '../dist/markdown.js';
import { mountCodeEditor, withoutPythonComments } from './code-editor.js';
import { mountInteractivePreview, previewChoices } from './interactive-preview.js';
import { downloadProjectFiles, saveDownload, supportsWindowsExe, windowsExecutable } from './project-downloads.js';
import { changedCharacters, comparisonRows } from './output-comparison.js';
import { createEditorFocusMode } from './editor-focus-mode.js';

export function createWorksheet(root, options) {
  const { activity, answer, role, onChange = () => {}, run = () => {}, notice = () => {} } = options;
  const teacher = role === 'teacher'; let readonly = role === 'review' || options.readonly === true, exerciseIndex = 0, activeFile;
  let editors = [];
  const editorCache = new Map();
  const outputs = new Map(), outputViews = new Map();
  const evaluations = new Map(), previews = new Map(), comparisonChoices = new Map();
  let kernelBusy = false;
  let guideOpen = true;
  const focusMode = createEditorFocusMode(root);
  function showFocusNotice() {
    const status = root.querySelector('.editor-focus-notice');
    if (focusMode.active && status) status.textContent = document.getElementById('activities-notice')?.textContent || 'No se pudo ejecutar. Comprueba el estado de la consola.';
  }
  const el = (tag, className, text) => { const element = document.createElement(tag); if (className) element.className = className; if (text !== undefined) element.textContent = text; return element; };
  function button(text, action, disabled = false, mutation = true) { const b = el('button', mutation ? 'worksheet-mutate' : 'worksheet-run', text); b.type = 'button'; b.disabled = disabled || (mutation && readonly); b.dataset.protectedDisabled = String(b.disabled); b.onclick = () => { if (!b.disabled) action(); }; return b; }
  function input(value, label, changed, multiline = false, locked = false) {
    const field = el(multiline ? 'textarea' : 'input', multiline ? 'worksheet-code' : 'worksheet-input'); field.value = value; field.setAttribute('aria-label', label); field.spellcheck = false; field.readOnly = readonly || locked;
    field.oninput = () => { if (field.readOnly) return; changed(field.value); onChange(); };
    if (multiline) { field.rows = Math.max(3, Math.min(18, value.split('\n').length + 1)); field.onkeydown = event => { if (event.key === 'Tab' && !field.readOnly) { event.preventDefault(); field.setRangeText('    ', field.selectionStart, field.selectionEnd, 'end'); changed(field.value); onChange(); } }; }
    return field;
  }
  function select(items, value, label, changed, disabled = false) { const field = el('select'); field.setAttribute('aria-label', label); for (const [key, text] of items) { const option = el('option', '', text); option.value = key; field.append(option); } field.value = value; field.disabled = disabled; field.dataset.protectedDisabled = String(disabled); field.onchange = () => { if (!field.disabled) changed(field.value); }; return field; }
  function changed() { onChange(); render(); }
  function appendChunk(container, chunk) {
    if (chunk.kind === 'figure') { const img = el('img'); img.src = 'data:image/png;base64,' + chunk.data; img.alt = 'Gráfica de Python'; container.append(img); }
    else { const last = container.lastElementChild; if (last?.tagName === 'PRE' && last.className === chunk.channel) last.textContent += chunk.text; else container.append(el('pre', chunk.channel, chunk.text)); }
  }
  function paintOutput(id, rebuild = true) {
    const view = outputViews.get(id), state = outputs.get(id); if (!view || !state) return;
    view.section.hidden = false;
    view.state.textContent = `Salida [${state.execution ?? ' '}]: ${state.status}`;
    view.form.hidden = !state.input;
    if (rebuild) { view.content.replaceChildren(); state.chunks.forEach(chunk => appendChunk(view.content, chunk)); }
  }
  function receiveOutput(data) {
    const cells = teacher ? activity.content.cells : answer?.cells;
    if (activity.kind !== 'notebook' || !cells?.some(cell => cell.id === data.cellId && cell.type === 'code')) return;
    let state = outputs.get(data.cellId);
    if (data.kind === 'start' || !state) { state = { chunks: [], execution: data.execution, status: 'Ejecutando…', input: false }; outputs.set(data.cellId, state); }
    let chunk;
    if (data.kind === 'text' && typeof data.text === 'string') chunk = { kind: 'text', channel: ['stdout', 'stderr', 'stdin'].includes(data.channel) ? data.channel : 'stdout', text: data.text };
    if (data.kind === 'figure' && typeof data.data === 'string' && /^[A-Za-z0-9+/=]+$/.test(data.data)) chunk = { kind: 'figure', data: data.data };
    if (chunk) state.chunks.push(chunk);
    if (data.kind === 'input') { state.input = true; state.status = 'Esperando tu respuesta…'; }
    if (data.kind === 'input-sent') { state.input = false; state.status = 'Ejecutando…'; }
    if (data.kind === 'done') { state.input = false; state.status = data.ok ? 'Ejecución terminada' : 'Error de ejecución'; }
    if (data.kind === 'settled' && /Ejecutando|Esperando/.test(state.status)) { state.input = false; state.status = 'Ejecución detenida'; }
    if (chunk && outputViews.has(data.cellId)) { appendChunk(outputViews.get(data.cellId).content, chunk); paintOutput(data.cellId, false); }
    else paintOutput(data.cellId);
    if (data.kind === 'input') outputViews.get(data.cellId)?.field.focus();
  }
  function syncKernelControls() { root.querySelectorAll('[data-kernel-action]').forEach(control => { control.disabled = control.dataset.kernelAction === 'stop' ? !kernelBusy : kernelBusy; }); }
  function notebook() {
    const cells = teacher ? activity.content.cells : answer.cells, permissions = activity.content.permissions;
    const toolbar = el('div', 'worksheet-toolbar');
    if (teacher) {
      const file = el('input'); file.type = 'file'; file.accept = '.ipynb'; file.hidden = true;
      file.onchange = async () => { const chosen = file.files?.[0]; file.value = ''; if (!chosen) return; try { if (chosen.size > 2 * 1024 * 1024) throw new Error('El archivo supera 2 MB.'); const parsed = parseNotebook(await chosen.text(), chosen.name); if (!confirm('¿Reemplazar las celdas del borrador con este notebook?')) return; activity.content.cells = parsed.cells; activity.content.permissions = parsed.permissions; changed(); notice(parsed.warnings.join(' ') || 'Notebook importado. Guarda la actividad para conservarlo.'); } catch (error) { notice(error.message, true); } };
      toolbar.append(button('Importar .ipynb', () => file.click()), file, button('Descargar .ipynb', () => {
        const data = exportNotebook({ cells, title: activity.title, permissions }); const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/x-ipynb+json' })); const a = el('a'); a.href = url; a.download = 'actividad.ipynb'; a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
      }));
      for (const [key, label] of [['add', 'Alumno agrega celdas'], ['delete', 'Elimina editables'], ['reorder', 'Reordena editables']]) { const wrap = el('label', 'inline-label'), box = el('input'); box.type = 'checkbox'; box.checked = permissions[key]; box.onchange = () => { permissions[key] = box.checked; onChange(); }; wrap.append(box, el('span', '', label)); toolbar.append(wrap); }
    }
    if (teacher || permissions.add) {
      let type = 'code'; toolbar.append(select([['code', 'Código'], ['markdown', 'Markdown']], type, 'Tipo de nueva celda', value => { type = value; }));
      toolbar.append(button('Agregar celda', () => { const item = createCell(type); if (!teacher) item.locked = false; cells.push(item); changed(); }, cells.length >= 100));
    }
    const task = (cell, index) => ({ cellId: cell.id, label: cell.title || `Celda ${index + 1}`, payload: { mode: 'notebook', code: cell.code, filename: `celda_${index + 1}.py` } });
    toolbar.append(button('Ejecutar todas', () => run(cells.map((cell, index) => cell.type === 'code' ? task(cell, index) : null).filter(Boolean)), false, false));
    for (const [action, label, callback] of [['stop', 'Detener', () => options.stop?.()], ['reset', 'Reiniciar memoria', () => options.reset?.()], ['clear', 'Limpiar salidas', () => { outputs.clear(); outputViews.forEach(view => { view.section.hidden = true; view.content.replaceChildren(); view.form.hidden = true; }); options.clear?.(); }]]) {
      const control = button(label, callback, false, false); control.dataset.kernelAction = action; toolbar.append(control);
    }
    toolbar.append(el('span', 'notebook-kernel-state', 'Consola Python')); root.append(toolbar);
    cells.forEach((cell, index) => {
      const article = el('article', 'worksheet-cell'), header = el('div', 'worksheet-toolbar');
      if (teacher) {
        header.append(input(cell.title, `Título celda ${index + 1}`, value => { cell.title = value; }), select([['code', 'Código'], ['markdown', 'Markdown'], ['raw', 'Texto raw']], cell.type, `Tipo celda ${index + 1}`, value => { cell.type = value; changed(); }, readonly));
        header.append(button(cell.locked ? 'Desbloquear' : 'Bloquear', () => { cell.locked = !cell.locked; changed(); }));
      } else header.append(el('strong', '', cell.title), el('span', 'tag', cell.locked ? 'Bloqueada' : 'Editable'));
      if (teacher || permissions.reorder) for (const delta of [-1, 1]) header.append(button(delta === -1 ? '↑' : '↓', () => { [cells[index], cells[index + delta]] = [cells[index + delta], cells[index]]; changed(); }, !canMove(cells, index, delta, teacher ? 'teacher' : 'student', permissions)));
      if (teacher || permissions.delete) header.append(button('Eliminar', () => { if (confirm('¿Eliminar esta celda?')) { cells.splice(index, 1); changed(); } }, !teacher && (cell.locked || cell.metadata?.deletable === false)));
      if (cell.type === 'code') header.append(button('Ejecutar celda', () => run([task(cell, index)]), false, false));
      article.append(header);
      const preview = el('div', 'activity-markdown');
      if (cell.type === 'markdown') renderMarkdown(preview, cell.code);
      if (teacher || !cell.locked || cell.type !== 'markdown') article.append(input(cell.code, `Contenido celda ${index + 1}`, value => { cell.code = value; if (cell.type === 'markdown') renderMarkdown(preview, value); }, true, !teacher && cell.locked));
      if (cell.type === 'markdown') article.append(preview); root.append(article);
      if (cell.type === 'code') {
        editors.push(mountCodeEditor(article.querySelector('.worksheet-code'), { cache: editorCache, cacheKey: cell.id, onSave: () => options.onSave?.(), onRun: () => run([task(cell, index)]) }));
        const section = el('section', 'cell-output'), state = el('div', 'cell-output-state'), content = el('div', 'cell-output-content'), form = el('form', 'cell-input-form'), field = el('input');
        section.hidden = true; section.setAttribute('aria-label', `Salida celda ${index + 1}`); section.setAttribute('role', 'region');
        const label = el('label', '', 'Tu programa espera una respuesta'); field.setAttribute('aria-label', `Entrada celda ${index + 1}`); field.autocomplete = 'off'; label.append(field);
        const send = el('button', '', 'Enviar respuesta'); send.type = 'submit'; form.append(label, send); form.hidden = true;
        form.onsubmit = event => { event.preventDefault(); if (new TextEncoder().encode(field.value).length > 65536) { notice('La entrada supera 64 KB.', true); return; } options.sendInput?.(field.value); };
        section.append(state, content, form); article.append(section); outputViews.set(cell.id, { section, state, content, form, field }); paintOutput(cell.id);
      }
    });
  }
  let project;
  if (activity.kind === 'files') {
    project = projectWorkspace(activity, answer);
    if (teacher) {
      const associations = activity.content.exercises.map((item, index) => exerciseFile(activity, item, index, project));
      activity.content.project = project;
      activity.content.exercises = activity.content.exercises.map(({ id, title, prompt, evaluation }, index) => ({ id, title, prompt, file: associations[index], ...(evaluation ? { evaluation } : {}) }));
    } else {
      answer.project = { files: project.files, entry: project.entry, ...(project.exerciseFiles ? { exerciseFiles: project.exerciseFiles } : {}) };
      delete answer.exercises;
    }
  }
  function evaluationPanel(exercise, work) {
    const panel = el('section', 'exercise-evaluation');
    if (teacher) {
      const label = el('label', 'inline-label'), enabled = el('input'); enabled.type = 'checkbox'; enabled.checked = !!exercise.evaluation; enabled.disabled = readonly;
      label.append(enabled, el('span', '', 'Habilitar autoevaluación')); panel.append(label);
      enabled.onchange = () => { if (enabled.checked) exercise.evaluation = { preview: true, cases: [{ title: 'Caso 1', inputs: [], expected: 'Resultado esperado', match: 'exact', absent: [] }] }; else delete exercise.evaluation; changed(); };
    }
    if (!exercise.evaluation) return teacher ? panel : null;
    const config = exercise.evaluation;
    panel.append(el('h3', '', 'Comprobar mi solución'), el('p', 'muted', 'Pruebas orientativas de entradas, salidas y contratos de funciones. No sustituyen la calificación del profesor ni la revisión de las estructuras utilizadas. Se ejecuta el archivo asociado al ejercicio; tus archivos no se modifican.'));
    if (teacher) {
      const settings = el('details', 'evaluation-settings'); settings.append(el('summary', '', 'Configurar pruebas y vista previa'));
      const label = el('label', 'inline-label'), preview = el('input'); preview.type = 'checkbox'; preview.checked = config.preview; preview.disabled = readonly; preview.onchange = () => { config.preview = preview.checked; changed(); }; label.append(preview, el('span', '', 'Mostrar demostración interactiva')); settings.append(label);
      settings.append(select(previewChoices, config.previewProgram || '', 'Simulación interactiva', value => { if (value) config.previewProgram = value; else delete config.previewProgram; changed(); }, readonly), el('p', 'muted', 'Las simulaciones se ejecutan en WebAssembly y quedan disponibles al preparar la app sin conexión. El código de referencia no se muestra ni se incluye en los archivos del alumno.'));
      settings.append(el('p', 'muted', 'Una entrada por línea, en el orden de input(). Las líneas vacías también cuentan. No se comparan los textos de las preguntas de input(). La salida esperada contiene solo lo que imprime el programa. No introduzcas código de solución.'));
      config.cases.forEach((test, index) => {
        const box = el('fieldset'), legend = el('legend', '', `Caso ${index + 1}`); box.append(legend);
        const field = (caption, value, update, multi = true) => { const label = el('label', '', caption); label.append(input(value, `${caption} · caso ${index + 1}`, update, multi)); box.append(label); };
        field('Nombre del caso', test.title, value => { test.title = value; }, false);
        field('Entradas (una por línea)', test.inputs.join('\n'), value => { test.inputs = value === '' ? [] : value.split('\n'); });
        field('Salida esperada', test.expected, value => { test.expected = value; });
        if (test.checks) { field('Contrato de funciones (JSON)', JSON.stringify(test.checks, null, 2), value => { try { const checks = JSON.parse(value); normalizeEvaluation({ preview: false, cases: [{ ...test, checks }] }); test.checks = checks; } catch (error) { notice('Contrato inválido: ' + error.message, true); } }); box.append(el('p', 'muted', 'Las llamadas verifican retornos y listas. El programa principal se omite en estos casos. Solo se guardan cambios de contrato JSON válidos.')); }
        field('Textos que no deben aparecer (uno por línea)', test.absent?.join('\n') || '', value => { test.absent = value.split('\n').filter(Boolean); });
        box.append(select([['exact', 'Salida completa'], ['lines', 'Líneas esperadas en orden (admite otras líneas)']], test.match, `Comparación · caso ${index + 1}`, value => { test.match = value; onChange(); }, readonly), button('Eliminar caso ' + (index + 1), () => { config.cases.splice(index, 1); changed(); }, config.cases.length <= 1)); settings.append(box);
      });
      settings.append(button('Agregar caso de prueba', () => { config.cases.push({ title: `Caso ${config.cases.length + 1}`, inputs: [], expected: 'Resultado esperado', match: 'exact', absent: [] }); changed(); }, config.cases.length >= 20)); panel.append(settings);
    }
    const associated = exerciseFile(activity, exercise, exerciseIndex, work);
    const check = button('Autoevaluar ejercicio', () => {
      let normalized; try { normalized = normalizeEvaluation(config); } catch (error) { notice(error.message, true); showFocusNotice(); return; }
      const previous = evaluations.get(exercise.id);
      const batch = crypto.randomUUID(), state = { batch, file: associated, cases: normalized.cases, results: [], running: true };
      evaluations.set(exercise.id, state);
      const accepted = run(normalized.cases.map((test, index) => ({ label: test.title, evaluation: { exerciseId: exercise.id, batch, index }, payload: { mode: 'files', files: clone(work.files), entry: associated, test } })));
      if (accepted === false) {
        if (previous) evaluations.set(exercise.id, previous); else evaluations.delete(exercise.id);
        paintEvaluation(exercise);
        showFocusNotice();
        return;
      }
      paintEvaluation(exercise);
    }, false, false); check.disabled = kernelBusy; check.dataset.evaluationRun = 'true'; panel.append(el('p', '', 'Archivo del ejercicio: ' + associated), check);
    const comparison = el('section', 'preview-examples evaluation-result');
    const overview = el('p', 'evaluation-status'); overview.setAttribute('role', 'status');
    comparison.append(el('h4', '', 'Ejemplos de prueba y resultados'), overview, el('div', 'evaluation-case'));
    panel.append(comparison);
    renderComparison(exercise, comparison);
    if (config.preview && config.previewProgram) {
      const demo = el('details', 'solution-preview');
      const key = exercise.id + ':' + (config.previewProgram || ''), state = previews.get(key) || {};
      previews.set(key, state); demo.open = state.open === true; demo.ontoggle = () => { state.open = demo.open; };
      demo.append(el('summary', '', 'Vista previa interactiva: prueba con tus datos'));
      const consoleRoot = el('div', 'interactive-preview'); demo.append(consoleRoot);
      mountInteractivePreview(consoleRoot, { state, request: options.preview, exerciseId: exercise.id, program: config.previewProgram });
      panel.append(demo);
    }
    return panel;
  }
  function renderComparison(exercise, panel) {
    const state = evaluations.get(exercise.id), cases = state?.cases ?? exercise.evaluation.cases;
    const choice = comparisonChoices.get(exercise.id) ?? { index: 0, highlight: false };
    comparisonChoices.set(exercise.id, choice);
    choice.index = Math.min(choice.index, cases.length - 1);
    const status = index => {
      const result = state?.results[index];
      return result ? (result.passed ? 'Correcto' : 'Revisar') : (state?.running ? 'Pendiente' : 'Sin ejecutar');
    };
    const title = index => `${index + 1}. ${cases[index].title} · ${status(index)}`;
    const overview = panel.querySelector('.evaluation-status');
    const summary = state
      ? `${state.results.filter(item => item?.passed).length}/${cases.length} pruebas correctas · ${state.file}${state.running ? ' · Evaluando…' : ''}`
      : 'Elige un caso para consultar el ejemplo. Autoevalúa tu código para comparar la salida.';
    if (overview.textContent !== summary) overview.textContent = summary;
    let picker = panel.querySelector('select');
    if (!picker || picker.options.length !== cases.length) {
      picker?.parentElement.remove();
      const label = el('label', 'evaluation-picker', 'Caso de prueba');
      picker = select(cases.map((_, index) => [String(index), title(index)]), String(choice.index), 'Caso de prueba', value => {
        choice.index = Number(value); renderComparison(exercise, panel);
      });
      label.append(picker); overview.after(label);
    } else {
      for (const [index, option] of Array.from(picker.options).entries()) option.textContent = title(index);
    }
    const index = choice.index, test = cases[index], result = state?.results[index];
    const view = panel.querySelector('.evaluation-case');
    if (view.test === test && view.result === result && view.status === status(index)) return;
    [view.test, view.result, view.status] = [test, result, status(index)];
    const inputs = el('details', 'evaluation-inputs'); inputs.open = true;
    inputs.append(el('summary', '', 'Entradas del caso'), el('pre', '', test.inputs.map((value, i) => `${i + 1}. ${value === '' ? '(entrada vacía)' : value}`).join('\n') || '(no se solicitan datos)'));
    view.replaceChildren(inputs);
    if (result) view.append(el('p', 'evaluation-message', result.message || status(index)));
    const output = typeof result?.output === 'string' ? result.output : '';
    // Older offline runners append the function checks to the console transcript.
    const suffix = result?.assertions?.length ? '\n' + result.assertions.join('\n') : '';
    const actual = Number.isInteger(result?.printedLength) ? output.slice(0, result.printedLength)
      : suffix && output.endsWith(suffix) ? output.slice(0, -suffix.length) : output;
    const columns = el('div', 'evaluation-comparison');
    const label = el('label', 'evaluation-highlight'), toggle = el('input');
    toggle.type = 'checkbox'; toggle.checked = choice.highlight;
    const available = result && (!test.checks || test.expected || actual);
    if (available) { label.append(toggle, el('span', '', 'Marcar diferencias')); view.append(label); }
    view.append(columns);
    const block = (heading, content) => {
      const section = el('section'); section.append(el('h5', '', heading), content); return section;
    };
    const paint = () => {
      columns.replaceChildren();
      const rows = available && toggle.checked ? comparisonRows(test.expected, actual, test.match) : null;
      const showPlain = () => columns.append(
        block('Salida esperada', el('pre', '', test.expected || (test.checks ? '(se comprueban retornos y estado)' : '(sin salida)'))),
        block('Tu salida', el('pre', '', result ? actual || '(sin salida de consola)' : `(${status(index).toLowerCase()})`)),
      );
      if (!rows) {
        if (available && toggle.checked) columns.append(el('p', 'comparison-caption', 'Salida extensa. Se muestra el texto para compararlo sin marcas.'));
        showPlain(); return;
      }
      columns.append(el('p', 'comparison-caption', rows.length
        ? 'Las marcas muestran caracteres distintos. · = espacio marcado, ⇥ = tabulador. Se omiten líneas vacías. Las líneas adicionales admitidas no se marcan.'
        : 'Ninguna de las dos salidas contiene líneas con texto.'));
      const grid = el('div', 'comparison-lines');
      grid.tabIndex = 0;
      grid.setAttribute('aria-label', 'Comparación de líneas');
      grid.append(el('h5', '', 'Salida esperada'), el('h5', '', 'Tu salida'));
      const makeLine = (line, parts, optional = false) => {
        const div = el('span', 'comparison-line');
        if (line === null) div.append(el('span', 'comparison-gap', '—'));
        else if (optional) div.append(el('span', 'comparison-extra', line));
        else for (const part of parts) div.append(part.changed
          ? el('mark', '', part.text.replaceAll(' ', '·').replaceAll('\t', '⇥'))
          : document.createTextNode(part.text));
        return div;
      };
      for (const row of rows) {
        const [a, b] = changedCharacters(row.expected ?? '', row.actual ?? '');
        grid.append(makeLine(row.expected, a), makeLine(row.actual, b, row.optional));
      }
      columns.append(grid);
    };
    toggle.onchange = () => { choice.highlight = toggle.checked; paint(); };
    paint();
    if (result?.error) view.append(block('Error o contrato incumplido', el('pre', 'stderr', result.error)));
    if (result?.assertions?.length) view.append(block('Comprobaciones completadas', el('pre', '', result.assertions.join('\n'))));
    if (test.checks) {
      const contract = el('details', 'evaluation-contract');
      contract.append(el('summary', '', 'Datos y llamadas de las funciones'), el('pre', '', JSON.stringify(test.checks, null, 2)), el('p', 'muted', 'ref identifica una lista de prueba. expected es el retorno esperado y after el estado posterior. silent exige no leer ni imprimir y unchanged exige conservar los datos.'));
      view.append(contract);
    }
    if (result) view.append(el('p', 'muted', 'Vuelve a evaluar después de cambiar el código.'));
  }
  function filenameForm(title, initial, commit) {
    root.querySelector('.worksheet-filename-form')?.remove();
    const form = el('form', 'worksheet-toolbar worksheet-filename-form');
    const label = el('label', '', title), field = el('input', 'worksheet-input');
    field.setAttribute('aria-label', 'Nombre del archivo Python'); field.value = initial;
    field.placeholder = 'funciones.py'; field.required = true; field.pattern = '[A-Za-z_][A-Za-z0-9_]*\\.py';
    label.append(field);
    const submit = el('button', 'worksheet-mutate', 'Aceptar nombre'); submit.type = 'submit';
    form.append(label, submit, button('Cancelar nombre', () => form.remove(), false, false));
    form.onsubmit = event => { event.preventDefault(); if (!readonly) commit(field.value.trim()); };
    root.prepend(form); field.focus();
  }
  function moveAssociations(work, oldName, newName) {
    const associations = Object.fromEntries(activity.content.exercises.map((item, index) => [item.id, exerciseFile(activity, item, index, work)]));
    for (const item of activity.content.exercises) {
      if (teacher) { if (associations[item.id] === oldName) item.file = newName; }
      else associations[item.id] = associations[item.id] === oldName ? newName : associations[item.id];
    }
    if (!teacher && !options.free) work.exerciseFiles = associations;
  }
  function receiveEvaluation(data) {
    const state = evaluations.get(data.exerciseId);
    if (!state || state.batch !== data.batch || !Number.isInteger(data.index) || data.index < 0 || data.index >= state.cases.length) return;
    state.results[data.index] = data.result;
    if (activity.content.exercises[exerciseIndex]?.id === data.exerciseId) paintEvaluation();
  }
  function paintEvaluation(exercise = activity.content.exercises?.[exerciseIndex]) {
    const panel = root.querySelector('.preview-examples');
    if (panel && exercise?.evaluation) renderComparison(exercise, panel);
  }
  function exercises() {
    const originals = activity.content.exercises;
    if (!originals.length) return;
    exerciseIndex = Math.min(exerciseIndex, originals.length - 1);
    const original = originals[exerciseIndex], work = teacher ? project : answer.project;
    if (!Object.hasOwn(work.files, activeFile)) activeFile = exerciseFile(activity, original, exerciseIndex, work);
    const go = index => { exerciseIndex = index; activeFile = exerciseFile(activity, originals[index], index, work); render(); };
    const nav = el('div', 'worksheet-toolbar');
    nav.append(button('← Anterior', () => go(exerciseIndex - 1), exerciseIndex === 0, false), select(originals.map((item, index) => [String(index), item.title]), String(exerciseIndex), 'Ejercicio actual', value => go(Number(value))), button('Siguiente →', () => go(exerciseIndex + 1), exerciseIndex === originals.length - 1, false));
    if (teacher) nav.append(button('Agregar ejercicio', () => { const { id, title, prompt } = newExercise(); let file = `ejercicio_${originals.length + 1}.py`, suffix = 1; while (Object.hasOwn(work.files, file)) file = `ejercicio_${originals.length + 1}_${suffix++}.py`; work.files[file] = '# Escribe tu solución\n'; originals.push({ id, title, prompt, file }); exerciseIndex = originals.length - 1; activeFile = file; changed(); }, originals.length >= 30 || Object.keys(work.files).length >= 600), button('Eliminar ejercicio', () => { if (confirm('¿Eliminar este ejercicio del borrador?')) { originals.splice(exerciseIndex, 1); changed(); } }, originals.length <= 1));
    const overview = el('div', 'exercise-overview');
    overview.append(el('strong', 'exercise-counter', `Ejercicio ${exerciseIndex + 1} de ${originals.length}`), el('span', 'muted', 'Un solo proyecto · Archivos compartidos entre todos los ejercicios'));
    const exerciseList = el('div', 'exercise-list'); exerciseList.setAttribute('aria-label', 'Todos los ejercicios');
    originals.forEach((item, index) => { const itemButton = button(item.title, () => go(index), false, false); itemButton.setAttribute('aria-current', String(index === exerciseIndex)); itemButton.classList.toggle('selected', index === exerciseIndex); exerciseList.append(itemButton); });
    const guide = el('details', 'exercise-guide'); guide.open = guideOpen;
    guide.append(el('summary', '', 'Ejercicios y enunciado'), overview, nav, exerciseList); if (!options.free) root.append(guide);
    const prompt = el('div', 'activity-markdown'); renderMarkdown(prompt, original.prompt);
    if (teacher) guide.append(input(original.title, 'Título del ejercicio', value => { original.title = value; }), input(original.prompt, 'Enunciado del ejercicio', value => { original.prompt = value; renderMarkdown(prompt, value); }, true));
    guide.append(prompt);
    if (!options.free) {
      const associated = exerciseFile(activity, original, exerciseIndex, work), label = el('div', 'exercise-file-association', 'Archivo asociado a este ejercicio: ');
      if (teacher) label.append(select(Object.keys(work.files).map(name => [name, name]), associated, 'Archivo asociado al ejercicio', value => { original.file = value; activeFile = value; changed(); }, readonly));
      else label.append(el('strong', '', associated), button('Abrir archivo del ejercicio', () => { activeFile = associated; render(); }, false, false));
      guide.append(label);
      if (activity.instructions?.trim()) {
        const general = el('details', 'focus-general-instructions'), body = el('div', 'activity-markdown');
        renderMarkdown(body, activity.instructions);
        general.append(el('summary', '', 'Instrucciones generales de la actividad'), body); guide.append(general);
      }
    }
    const ide = el('section', 'project-ide'), explorer = el('aside', 'project-explorer'), pane = el('div', 'project-pane');
    explorer.append(el('h3', '', 'EXPLORADOR'), el('p', 'explorer-count', `${Object.keys(work.files).length} archivos en el proyecto`));
    const tabs = el('div', 'project-files');
    for (const name of Object.keys(work.files)) { const tab = button(name + (project.lockedFiles.includes(name) ? ' 🔒' : ''), () => { activeFile = name; render(); }, false, false); tab.title = name; tab.setAttribute('aria-pressed', String(name === activeFile)); tab.classList.toggle('selected', name === activeFile); tabs.append(tab); }
    explorer.append(tabs, button('Agregar archivo', () => filenameForm('Crear archivo', '', name => { if (!name) return; if (!filenameOK(name) || Object.hasOwn(work.files, name)) { notice('El nombre no es válido o ya existe.', true); return; } work.files[name] = ''; activeFile = name; changed(); }), Object.keys(work.files).length >= 600));
    const controls = el('div', 'worksheet-toolbar project-controls'), locked = !teacher && project.lockedFiles.includes(activeFile);
    const evaluation = options.free ? null : evaluationPanel(original, work);
    const runFile = () => {
      const accepted = run([{ label: activeFile, payload: { mode: 'files', files: clone(work.files), entry: activeFile } }]);
      if (accepted !== false) focusMode.show('console');
      else showFocusNotice();
    };
    let editor;
    controls.append(button('Descargar archivos', () => {
      if (root.querySelector('.worksheet-download-form')) { root.querySelector('.worksheet-download-form input').focus(); return; }
      const form = el('form', 'worksheet-download-form'), list = el('div', 'download-file-list'), selected = new Map();
      for (const name of Object.keys(work.files)) { const label = el('label', 'inline-label'), box = el('input'); box.type = 'checkbox'; box.checked = name === activeFile; box.setAttribute('aria-label', 'Descargar ' + name); label.append(box, el('span', '', name)); list.append(label); selected.set(name, box); }
      const save = el('button', '', 'Descargar selección'); save.type = 'submit';
      form.append(el('h4', '', 'Descargar archivos del proyecto'), el('p', 'muted', 'Un archivo se descarga como .py. Varios archivos se descargan juntos en un .zip.'), button('Seleccionar todos', () => selected.forEach(box => { box.checked = true; }), false, false), list, save, button('Cancelar descarga', () => form.remove(), false, false));
      form.onsubmit = event => { event.preventDefault(); try { (options.downloadFiles || downloadProjectFiles)(work.files, [...selected].filter(([, box]) => box.checked).map(([name]) => name)); form.remove(); } catch (error) { notice(error.message, true); } };
      controls.after(form); list.querySelector('input').focus();
    }, false, false));
    if (supportsWindowsExe()) controls.append(button('Descargar .exe', () => {
      if (root.querySelector('.worksheet-exe-form')) return;
      const form = el('form', 'worksheet-exe-form'), status = el('p', 'muted'), generate = el('button', '', 'Generar y descargar .exe'); generate.type = 'submit'; status.setAttribute('role', 'status');
      form.append(el('h4', '', 'Ejecutable de ' + activeFile), el('p', 'muted', 'Para Windows de 64 bits. Arranca el archivo abierto e incluye los demás archivos del proyecto para sus imports. Incluye Python y su biblioteca estándar; no incluye paquetes externos como Matplotlib. La primera vez descarga un componente de unos 13 MB, que se reutiliza incluso sin conexión. Tu código no se envía al servidor.'), status, generate, button('Cancelar ejecutable', () => form.remove(), false, false));
      form.onsubmit = async event => { event.preventDefault(); if (generate.disabled) return; const files = clone(work.files), entry = activeFile; generate.disabled = true; try { const blob = await (options.exportExe || windowsExecutable)(files, entry, { progress: text => { status.textContent = text; } }); saveDownload(blob, entry.replace(/\.py$/, '.exe')); form.remove(); } catch (error) { status.textContent = error.message; generate.disabled = false; } };
      controls.after(form); generate.focus();
    }, false, false));
    const otherFiles = Object.keys(work.files).filter(name => name !== activeFile);
    controls.append(button('Insertar desde archivo', () => {
      if (root.querySelector('.worksheet-copy-form')) { root.querySelector('.worksheet-copy-form select').focus(); return; }
      const cursor = editor.getCursor(), form = el('form', 'worksheet-copy-form'), label = el('label', '', 'Archivo del que copiar');
      const source = select(otherFiles.map(name => [name, name]), otherFiles[0], 'Archivo del que copiar', () => {});
      label.append(source);
      const omitLabel = el('label', 'inline-label'), omit = el('input'); omit.type = 'checkbox'; omit.checked = true; omitLabel.append(omit, el('span', '', 'Omitir comentarios (#)'));
      const insert = el('button', '', 'Insertar código'); insert.type = 'submit';
      form.append(el('h4', '', 'Insertar código de otro archivo'), label, omitLabel, el('p', 'muted', 'Se insertará el código en la posición del cursor del archivo abierto. Los # dentro de cadenas de texto se conservan. El archivo de origen no cambia. Puedes deshacer con Ctrl+Z.'), insert, button('Cancelar copia', () => { form.remove(); editor.focus(); }));
      form.onsubmit = event => {
        event.preventDefault();
        if (readonly || locked || source.value === activeFile || !Object.hasOwn(work.files, source.value)) return;
        let text;
        try { text = omit.checked ? withoutPythonComments(work.files[source.value]) : work.files[source.value]; }
        catch { notice('No se pudo analizar este archivo. Desmarca «Omitir comentarios (#)» para insertar su contenido completo.', true); return; }
        if (work.files[activeFile].length + text.length > 100000) { notice('La inserción supera el límite de 100 000 caracteres del archivo. Reduce el código antes de copiar.', true); return; }
        if (editor.insertText(text, cursor)) form.remove();
      };
      controls.after(form); source.focus();
    }, locked || !otherFiles.length));
    controls.append(button('Renombrar archivo', () => filenameForm('Renombrar archivo', activeFile, name => { if (!name) return; if (name === activeFile) { root.querySelector('.worksheet-filename-form')?.remove(); return; } if (!filenameOK(name) || Object.hasOwn(work.files, name)) { notice('Nombre no válido o ya existente.', true); return; } moveAssociations(work, activeFile, name); work.files[name] = work.files[activeFile]; delete work.files[activeFile]; if (work.entry === activeFile) work.entry = name; if (teacher) project.lockedFiles = project.lockedFiles.map(item => item === activeFile ? name : item); activeFile = name; changed(); }), locked));
    controls.append(button('Eliminar archivo', () => { if (!confirm(`¿Eliminar ${activeFile}?`)) return; moveAssociations(work, activeFile, Object.keys(work.files).find(name => name !== activeFile)); delete work.files[activeFile]; if (teacher) project.lockedFiles = project.lockedFiles.filter(item => item !== activeFile); if (!Object.hasOwn(work.files, work.entry)) work.entry = Object.keys(work.files)[0]; activeFile = work.entry; changed(); }, locked || Object.keys(work.files).length <= 1));
    if (teacher) controls.append(button(project.lockedFiles.includes(activeFile) ? 'Desbloquear archivo' : 'Bloquear archivo', () => { project.lockedFiles = project.lockedFiles.includes(activeFile) ? project.lockedFiles.filter(name => name !== activeFile) : [...project.lockedFiles, activeFile]; changed(); }));
    controls.append(button('Ejecutar', runFile, false, false));
    if (focusMode.available) {
      const expand = button('Pantalla completa', () => focusMode.enter(expand), false, false);
      expand.dataset.enterEditorFocus = 'true'; controls.append(expand);
      const focusBar = el('div', 'editor-focus-bar'), top = el('div', 'editor-focus-top'), nav = el('div', 'editor-focus-nav');
      const exit = button('Salir', () => focusMode.exit(), false, false);
      exit.setAttribute('aria-label', 'Salir de pantalla completa');
      exit.dataset.exitEditorFocus = 'true';
      const files = select(Object.keys(work.files).map(name => [name, name]), activeFile, 'Archivo abierto', value => {
        activeFile = value; focusMode.show('editor'); render(); root.querySelector('.editor-focus-top select')?.focus();
      });
      const execute = button('Ejecutar', runFile, false, false);
      execute.setAttribute('aria-label', 'Ejecutar archivo');
      top.append(exit, files, execute);
      const views = [['editor', 'Editor'], ...(!options.free ? [['guide', 'Indicaciones']] : []), ...(evaluation ? [['tests', 'Pruebas']] : []), ['console', 'Consola']];
      for (const [view, label] of views) {
        const control = button(label, () => {
          if (view === 'guide') guide.open = true;
          focusMode.show(view);
        }, false, false);
        control.dataset.editorView = view; nav.append(control);
      }
      const status = el('p', 'editor-focus-notice'); status.setAttribute('role', 'status');
      focusBar.append(top, nav, status); root.prepend(focusBar);
    }
    const filebar = el('div', 'editor-filebar'); filebar.append(el('strong', '', activeFile), el('span', '', 'Python'));
    const code = input(work.files[activeFile], `Código de ${activeFile}`, value => { work.files[activeFile] = value; }, true, locked);
    pane.append(filebar, code); ide.append(explorer, pane);
    root.append(el('p', 'editor-help', 'Ejecutar usa el archivo abierto. Ctrl+Espacio: sugerencias · Ctrl+F: buscar · Tab: sangría · Mayús+Enter: ejecutar · Ctrl+S: guardar. Esc y luego Tab permite salir del editor.'), controls, ide);
    if (evaluation) root.append(evaluation);
    editor = mountCodeEditor(code, { cache: editorCache, cacheKey: activeFile, onRun: runFile, onSave: () => options.onSave?.() }); editors.push(editor);
  }
  function render() { guideOpen = root.querySelector('.exercise-guide')?.open ?? guideOpen; editors.forEach(editor => editor.destroy()); editors = []; outputViews.clear(); root.replaceChildren(); if (activity.kind === 'notebook') notebook(); else exercises(); focusMode.apply(); syncKernelControls(); }
  render();
  return { render, receiveOutput, receiveEvaluation, setExecutionState(text, busy) { const finished = kernelBusy && !busy; kernelBusy = busy; if (finished) { evaluations.forEach(state => { state.running = false; }); if (evaluations.size) paintEvaluation(); } root.querySelectorAll('[data-evaluation-run]').forEach(control => { control.disabled = busy; }); const label = root.querySelector('.notebook-kernel-state'); if (label) label.textContent = text; syncKernelControls(); }, syncControls() { previews.forEach(state => state.paint?.()); root.querySelectorAll('[data-protected-disabled="true"]').forEach(el => { el.disabled = true; }); syncKernelControls(); }, setReadonly(value) { readonly = value; render(); }, destroy() { focusMode.exit(false); previews.forEach(state => { state.generation = (state.generation || 0) + 1; state.paint = null; }); editors.forEach(editor => editor.destroy()); editors = []; outputs.clear(); outputViews.clear(); root.replaceChildren(); } };
}
