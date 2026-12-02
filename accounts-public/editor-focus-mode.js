export function createEditorFocusMode(root) {
  const workspace = root.closest('#activity-workspace');
  const document = root.ownerDocument, window = document.defaultView;
  let active = false, current = 'editor', opener, restore = [];
  const viewport = window?.visualViewport;

  function fitViewport() {
    if (viewport && viewport.scale === 1) {
      workspace.style.setProperty('--focus-height', `${viewport.height}px`);
      workspace.style.setProperty('--focus-top', `${viewport.offsetTop}px`);
    } else {
      workspace.style.removeProperty('--focus-height');
      workspace.style.removeProperty('--focus-top');
    }
  }
  function apply() {
    if (!active) return;
    workspace.dataset.focusView = current;
    root.querySelectorAll('[data-editor-view]').forEach(button => {
      button.setAttribute('aria-pressed', String(button.dataset.editorView === current));
    });
  }
  function show(view) {
    if (!active) return;
    workspace.scrollTop = 0;
    root.scrollTop = 0;
    current = view;
    apply();
  }
  function escape(event) {
    if (event.key === 'Escape' && !event.defaultPrevented) { event.preventDefault(); exit(); }
  }
  function enter(trigger) {
    if (!workspace || active) return;
    opener = trigger;
    active = true; current = 'editor';
    // Keep the same editor and iframe mounted. Make the surrounding page unfocusable.
    restore = [];
    for (let node = workspace; node !== document.body && node.parentElement; node = node.parentElement) {
      for (const sibling of node.parentElement.children) if (sibling !== node && !sibling.hasAttribute('inert')) {
        sibling.setAttribute('inert', '');
        restore.push(sibling);
      }
    }
    document.documentElement.classList.add('editor-focus-active');
    workspace.setAttribute('role', 'dialog'); workspace.setAttribute('aria-modal', 'true');
    workspace.setAttribute('aria-labelledby', 'work-title');
    document.addEventListener('keydown', escape);
    viewport?.addEventListener('resize', fitViewport);
    viewport?.addEventListener('scroll', fitViewport);
    fitViewport(); apply();
    root.querySelector('[data-exit-editor-focus]')?.focus();
  }
  function exit(focus = true) {
    if (!active) return;
    active = false;
    document.removeEventListener('keydown', escape);
    viewport?.removeEventListener('resize', fitViewport);
    viewport?.removeEventListener('scroll', fitViewport);
    workspace.style.removeProperty('--focus-height'); workspace.style.removeProperty('--focus-top');
    delete workspace.dataset.focusView;
    for (const name of ['role', 'aria-modal', 'aria-labelledby']) workspace.removeAttribute(name);
    document.documentElement.classList.remove('editor-focus-active');
    restore.forEach(node => node.removeAttribute('inert')); restore = [];
    if (focus) (opener?.isConnected ? opener : root.querySelector('[data-enter-editor-focus]'))?.focus();
    opener = null;
  }
  return { available: !!workspace, get active() { return active; }, enter, exit, show, apply };
}
