import { clone, permissionsFrom, createCell, canMove } from './notebook.js';
const record = value => value && typeof value === 'object' && !Array.isArray(value);
const idOK = id => typeof id === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(id);
export const filenameOK = name => /^[A-Za-z_][A-Za-z0-9_]*\.py$/.test(name);
export function text(value, max, label, empty = true) {
  if (typeof value !== 'string' || value.length > max || (!empty && !value.trim())) throw new Error(`${label} no es válido.`);
  return value;
}
function uniqueIds(items) { if (new Set(items.map(item => item.id)).size !== items.length) throw new Error('Hay identificadores de celdas o ejercicios duplicados.'); }
function files(value, entry, limit = 20) {
  if (!record(value) || Object.keys(value).length < 1 || Object.keys(value).length > limit) throw new Error(`El espacio de trabajo necesita entre 1 y ${limit} archivos.`);
  const result = {};
  for (const [name, code] of Object.entries(value)) { if (!filenameOK(name)) throw new Error('Nombre de archivo Python inválido.'); result[name] = text(code, 100000, 'El código'); }
  if (!Object.hasOwn(result, entry)) throw new Error('El archivo principal no existe.');
  return result;
}
function cell(value) {
  if (!record(value) || !idOK(value.id) || !['code', 'markdown', 'raw'].includes(value.type) || typeof value.locked !== 'boolean') throw new Error('Celda inválida.');
  return { id: value.id, type: value.type, title: text(value.title, 160, 'El título de celda'), code: text(value.code, 100000, 'El contenido de celda'), locked: value.locked, metadata: { ...(value.metadata?.deletable === false ? { deletable: false } : {}) } };
}
function sizeCheck(value) { if (new TextEncoder().encode(JSON.stringify(value)).length > 512000) throw new Error('El contenido supera 500 KB. Reduce el código o las instrucciones.'); return value; }
function functionChecks(value) {
  const identifier = name => typeof name === 'string' && /^[A-Za-z][A-Za-z0-9_]{0,79}$/.test(name) && !name.startsWith('_');
  function literal(item, depth = 0) {
    if (depth > 4) throw new Error('Datos de función demasiado anidados.');
    if (item === null || typeof item === 'boolean' || typeof item === 'number' && Number.isFinite(item)) return item;
    if (typeof item === 'string') return text(item, 1000, 'El dato de prueba');
    if (Array.isArray(item) && item.length <= 100) return item.map(child => literal(child, depth + 1));
    throw new Error('Dato de prueba de función inválido.');
  }
  if (!record(value) || !record(value.fixtures) || !Array.isArray(value.calls) || !value.calls.length || value.calls.length > 50) throw new Error('Pruebas de funciones inválidas.');
  const fixtures = {};
  for (const [name, data] of Object.entries(value.fixtures)) { if (!identifier(name)) throw new Error('Nombre de dato inválido.'); fixtures[name] = literal(data); }
  if (Object.keys(fixtures).length > 30) throw new Error('Demasiados datos de prueba.');
  const argument = data => record(data) && Object.keys(data).length === 1 && Object.hasOwn(fixtures, data.ref) ? { ref: data.ref } : literal(data);
  const calls = value.calls.map(call => {
    if (!record(call) || !identifier(call.name) || !Array.isArray(call.args) || call.args.length > 20 || !Object.hasOwn(call, 'expected')) throw new Error('Llamada de prueba inválida.');
    const kwargs = {}, after = {};
    for (const [name, data] of Object.entries(call.kwargs || {})) { if (!identifier(name)) throw new Error('Parámetro inválido.'); kwargs[name] = argument(data); }
    for (const [name, data] of Object.entries(call.after || {})) { if (!Object.hasOwn(fixtures, name)) throw new Error('Dato a comprobar inexistente.'); after[name] = literal(data); }
    return { name: call.name, args: call.args.map(argument), kwargs, expected: literal(call.expected), after, silent: call.silent === true, unchanged: call.unchanged === true };
  });
  return { fixtures, calls };
}
export function previewProgramId(program) {
  if (typeof program !== 'string') return 0;
  const match = /^(?:family-budget-([1-8])|laundry-([1-9]|1[0-2])|tool-loans-([1-9]|1[0-2])|recuperacion-fdp26-([2-5]))$/.exec(program);
  if (!match) return 0;
  if (match[1]) return Number(match[1]);
  if (match[2]) return 100 + Number(match[2]);
  if (match[3]) return 200 + Number(match[3]);
  return 300 + Number(match[4]);
}
export function normalizeEvaluation(value) {
  if (!record(value) || !Array.isArray(value.cases) || !value.cases.length || value.cases.length > 20) throw new Error('La autoevaluación necesita entre 1 y 20 casos.');
  if (value.previewProgram !== undefined && !previewProgramId(value.previewProgram)) throw new Error('Simulación interactiva inválida.');
  return { cases: value.cases.map(item => {
    if (!record(item) || !Array.isArray(item.inputs) || item.inputs.length > 300 || !['exact', 'lines'].includes(item.match)) throw new Error('Caso de prueba inválido.');
    return { title: text(item.title, 160, 'El nombre del caso', false), inputs: item.inputs.map(value => text(value, 1000, 'La entrada')), expected: text(item.expected, 20000, 'La salida esperada', !item.checks ? false : true), match: item.match, ...(item.checks ? { checks: functionChecks(item.checks) } : {}),
      absent: (Array.isArray(item.absent) ? item.absent : []).slice(0, 30).map(value => text(value, 160, 'La salida que debe omitirse', false)) };
  }), preview: value.preview === true, ...(value.previewProgram ? { previewProgram: value.previewProgram } : {}) };
}
export function normalizeActivity(input) {
  if (!record(input) || !['notebook', 'files'].includes(input.kind) || !record(input.content)) throw new Error('Tipo de actividad inválido.');
  const result = { title: text(input.title, 160, 'El título', false).trim(), instructions: text(input.instructions || '', 20000, 'Las instrucciones'), kind: input.kind };
  if (input.kind === 'notebook') {
    if (!Array.isArray(input.content.cells) || !input.content.cells.length || input.content.cells.length > 100) throw new Error('El notebook necesita entre 1 y 100 celdas.');
    const cells = input.content.cells.map(cell); uniqueIds(cells);
    result.content = { cells, permissions: permissionsFrom(input.content.permissions) };
  } else {
    if (!Array.isArray(input.content.exercises) || !input.content.exercises.length || input.content.exercises.length > 30) throw new Error('La actividad necesita entre 1 y 30 ejercicios.');
    const exercises = input.content.exercises.map(item => {
      if (!idOK(item.id)) throw new Error('Identificador de ejercicio inválido.');
      const fileMap = input.content.project ? null : files(item.files, item.entry);
      if (!input.content.project && (!Array.isArray(item.lockedFiles) || item.lockedFiles.some(name => !Object.hasOwn(fileMap, name)))) throw new Error('Archivos bloqueados inválidos.');
      if (item.file !== undefined && (!filenameOK(item.file) || !Object.hasOwn(input.content.project?.files || fileMap, item.file))) throw new Error('El archivo asociado al ejercicio no existe.');
      return { id: item.id, title: text(item.title, 160, 'El título de ejercicio', false), prompt: text(item.prompt, 20000, 'El enunciado'), ...(item.file ? { file: item.file } : {}), ...(item.evaluation ? { evaluation: normalizeEvaluation(item.evaluation) } : {}), ...(input.content.project ? {} : { files: fileMap, entry: item.entry, lockedFiles: [...new Set(item.lockedFiles)] }) };
    }); uniqueIds(exercises); result.content = { exercises, ...(input.content.project ? { project: normalizeProject(input.content.project) } : {}) };
  }
  return sizeCheck(result);
}
export function initialAnswer(activity) {
  if (activity.kind === 'files' && activity.content.project) { const { files, entry } = activity.content.project; return { project: { files: clone(files), entry } }; }
  return activity.kind === 'notebook' ? { cells: clone(activity.content.cells) } : { exercises: activity.content.exercises.map(({ id, files, entry }) => ({ id, files: clone(files), entry })) };
}
export function validateAnswer(activity, input) {
  if (!record(input)) throw new Error('Respuesta inválida.');
  if (activity.kind === 'notebook') {
    if (!Array.isArray(input.cells) || input.cells.length > 100) throw new Error('Respuesta de notebook inválida.');
    const cells = input.cells.map(cell); uniqueIds(cells);
    const original = activity.content.cells, permissions = permissionsFrom(activity.content.permissions), originals = new Map(original.map(item => [item.id, item]));
    const retained = new Set(cells.map(item => item.id));
    for (const item of original) if (!retained.has(item.id) && (item.locked || item.metadata?.deletable === false || !permissions.delete)) throw new Error('No se puede eliminar una celda protegida.');
    for (const item of cells) {
      const base = originals.get(item.id);
      if (!base) { if (!permissions.add || item.locked || item.metadata.deletable === false) throw new Error('No se permite agregar esta celda.'); continue; }
      if (item.title !== base.title || item.type !== base.type || item.locked !== base.locked || (item.metadata.deletable === false) !== (base.metadata?.deletable === false)) throw new Error('Los permisos y tipos de las celdas no pueden modificarse.');
      if (base.locked && item.code !== base.code) throw new Error('No se puede modificar una celda bloqueada.');
    }
    const oldOrder = original.filter(item => retained.has(item.id)).map(item => item.id), newOrder = cells.filter(item => originals.has(item.id)).map(item => item.id);
    if (!permissions.reorder && JSON.stringify(oldOrder) !== JSON.stringify(newOrder)) throw new Error('No se permite reordenar celdas.');
    const lockedOrder = original.filter(item => item.locked).map(item => item.id);
    if (JSON.stringify(lockedOrder) !== JSON.stringify(cells.filter(item => item.locked).map(item => item.id))) throw new Error('No se pueden mover celdas bloqueadas.');
    function segments(items) { let segment = 0; return new Map(items.map(item => { const result = [item.id, segment]; if (item.locked) segment++; return result; })); }
    const before = segments(original), after = segments(cells);
    if (newOrder.some(id => before.get(id) !== after.get(id))) throw new Error('No se puede mover una celda a través de una bloqueada.');
    return sizeCheck({ cells });
  }
  if (input.project) {
    const base = projectWorkspace(activity), project = { files: files(input.project.files, input.project.entry, 600), entry: input.project.entry };
    if (input.project.exerciseFiles !== undefined) {
      if (!record(input.project.exerciseFiles) || Object.entries(input.project.exerciseFiles).some(([id, name]) => !activity.content.exercises.some(item => item.id === id) || !Object.hasOwn(project.files, name))) throw new Error('Asociación de archivos inválida.');
      project.exerciseFiles = { ...input.project.exerciseFiles };
    }
    for (const name of base.lockedFiles) if (project.files[name] !== base.files[name]) throw new Error('No se puede modificar ni eliminar un archivo bloqueado.');
    return sizeCheck({ project });
  }
  if (activity.content.project) throw new Error('Falta el proyecto de la actividad.');
  if (!Array.isArray(input.exercises) || input.exercises.length !== activity.content.exercises.length) throw new Error('Faltan ejercicios en la respuesta.');
  const exercises = activity.content.exercises.map((base, index) => {
    const item = input.exercises[index]; if (!item || item.id !== base.id) throw new Error('No se permite cambiar los ejercicios.');
    const fileMap = files(item.files, item.entry);
    for (const name of base.lockedFiles) if (fileMap[name] !== base.files[name]) throw new Error('No se puede modificar ni eliminar un archivo bloqueado.');
    return { id: base.id, files: fileMap, entry: item.entry };
  });
  return sizeCheck({ exercises });
}
export function newActivity(kind = 'notebook') {
  return { title: 'Nueva actividad', instructions: '', kind, content: kind === 'notebook' ? { cells: [createCell('markdown'), createCell('code')], permissions: permissionsFrom({}) } : { exercises: [newExercise()] } };
}
export function newExercise() { return { id: crypto.randomUUID(), title: 'Nuevo ejercicio', prompt: 'Describe aquí el ejercicio.', files: { 'main.py': '# Escribe tu solución\n' }, entry: 'main.py', lockedFiles: [] }; }
export { clone, createCell, canMove };

function normalizeProject(project) {
  const fileMap = files(project.files, project.entry, 600);
  if (!Array.isArray(project.lockedFiles) || project.lockedFiles.some(name => !Object.hasOwn(fileMap, name))) throw new Error('Archivos bloqueados inválidos.');
  return { files: fileMap, entry: project.entry, lockedFiles: [...new Set(project.lockedFiles)] };
}
// Convert legacy exercise workspaces without overwriting files with repeated names.
export function projectWorkspace(activity, answer) {
  if (activity.content.project) return { ...clone(activity.content.project), ...(answer?.project ? clone(answer.project) : {}) };
  const project = { files: {}, entry: '', lockedFiles: [] }, mappings = [];
  const reserve = (name, index) => {
    let target = name, suffix = 0;
    while (Object.hasOwn(project.files, target)) target = `ejercicio_${index + 1}_${++suffix}_${name}`;
    return target;
  };
  activity.content.exercises.forEach((base, index) => {
    const map = {}; mappings.push(map);
    for (const [name, code] of Object.entries(base.files)) {
      const target = reserve(name, index); map[name] = target; project.files[target] = code;
      if (base.lockedFiles.includes(name)) project.lockedFiles.push(target);
    }
    if (!project.entry) project.entry = map[base.entry];
  });
  if (answer?.project) return { ...project, ...clone(answer.project) };
  answer?.exercises?.forEach((work, index) => {
    const map = mappings[index];
    for (const name of Object.keys(map)) if (!Object.hasOwn(work.files, name)) delete project.files[map[name]];
    for (const [name, code] of Object.entries(work.files)) { const target = map[name] || reserve(name, index); project.files[target] = code; map[name] = target; }
    if (index === 0) project.entry = map[work.entry];
  });
  if (!Object.hasOwn(project.files, project.entry)) project.entry = Object.keys(project.files)[0];
  return project;
}

// Legacy projects keep their names and contents; explicit associations take precedence.
export function exerciseFile(activity, exercise, index, project) {
  const candidates = [project.exerciseFiles?.[exercise.id], exercise.file, `ejercicio_${index + 1}.py`, `problema${index + 1}.py`, index ? `ejercicio_${index + 1}_1_${exercise.entry || 'main.py'}` : exercise.entry, exercise.entry, project.entry];
  return candidates.find(name => name && Object.hasOwn(project.files, name)) || Object.keys(project.files)[0];
}
