'use strict';
/* global window, document, $, h, state, api, guard, toast, render, renderMain, rescan, switchView, addProjectDialog, appSettingsDialog, shortcutsDialog, updateDialog */
// The menu bar across the top: app-wide actions, so the window itself keeps
// only what belongs to the page. Drawn here rather than by Windows so that it
// follows the app's theme. Items are made when a menu opens, so they're current.

const MENUS = {
  File: () => {
    const open = state.page === 'project' && !!state.pid && !!state.meta;
    return [
      { label: 'Add project…', run: () => addProjectDialog() },
      null,
      { label: 'Open project folder', off: !open, run: () => guard(() => api.shell.reveal(state.pid, '.')) },
      { label: state.scanning ? 'Scanning…' : 'Rescan project folder', keys: 'F5', off: !open || state.scanning, run: () => rescan() },
      { label: 'Project settings', off: !open, run: () => switchView('settings') },
      null,
      { label: 'App settings', keys: 'Ctrl+,', run: () => appSettingsDialog() },
    ];
  },
  Help: () => [
    { label: 'Keyboard shortcuts', keys: '?', run: () => shortcutsDialog() },
    null,
    { label: 'Check for updates', off: !!(state.update && (state.update.checking || state.update.installing)), run: checkForUpdates },
  ],
};

async function checkForUpdates() {
  const u = await guard(() => api.update.check());
  if (!u) return;
  state.update = u;
  if (u.error) toast(u.error, true);
  else if (u.available) updateDialog();
  else toast(`You have the latest version (${u.current}).`);
}

// A menu under a button. items: { label, run, off, on, hint, title, before, after }, or null for a line.
// closePopup.anchor is the button; a redraw that replaces the button updates it.
let closePopup = null;
function popupMenu(anchor, items, label) {
  const again = closePopup && closePopup.anchor === anchor;
  if (closePopup) closePopup();
  if (again) return; // a second click closes it
  const list = () => [...menu.querySelectorAll('.menu-item')];
  const close = (refocus) => {
    menu.remove();
    document.removeEventListener('mousedown', outside, true);
    window.removeEventListener('blur', close);
    window.removeEventListener('resize', close);
    const btn = close.anchor;
    btn.setAttribute('aria-expanded', 'false');
    closePopup = null;
    if (refocus === true && btn.isConnected) btn.focus();
  };
  const outside = (e) => { if (!menu.contains(e.target) && !close.anchor.contains(e.target)) close(); };
  const menu = h('div', { class: 'menu popup', role: 'menu', 'aria-label': label, onkeydown: (e) => {
    e.stopPropagation();
    const all = list();
    const i = all.indexOf(document.activeElement);
    const to = { ArrowDown: (i + 1) % all.length, ArrowUp: (i <= 0 ? all.length : i) - 1, Home: 0, End: all.length - 1 }[e.key];
    if (to != null) { e.preventDefault(); all[to].focus(); }
    else if (e.key === 'Escape' || e.key === 'Tab') { e.preventDefault(); close(true); }
  } }, items.map((x) => (x
    ? h('button', { class: 'menu-item', role: x.on == null ? 'menuitem' : 'menuitemradio', 'aria-checked': x.on == null ? null : String(!!x.on), tabindex: '-1', title: x.title, 'aria-disabled': x.off ? 'true' : null,
      onmouseenter: (e) => e.currentTarget.focus({ preventScroll: true }), onclick: () => { if (!x.off) { close(true); x.run(); } } },
    x.before, h('span', { class: 'menu-label ellipsis' }, x.label), x.after, x.hint ? h('kbd', null, x.hint) : null)
    : h('div', { class: 'menu-sep', role: 'separator' }))));
  document.body.append(menu);
  const r = anchor.getBoundingClientRect();
  menu.style.minWidth = `${Math.max(220, r.width)}px`;
  menu.style.left = `${Math.max(8, Math.min(r.left, window.innerWidth - menu.offsetWidth - 8))}px`;
  menu.style.top = `${r.bottom + 4}px`;
  menu.style.maxHeight = `${window.innerHeight - r.bottom - 16}px`;
  anchor.setAttribute('aria-expanded', 'true');
  document.addEventListener('mousedown', outside, true);
  window.addEventListener('blur', close);
  window.addEventListener('resize', close);
  closePopup = close;
  closePopup.anchor = anchor;
  (menu.querySelector('[aria-checked="true"]') || list()[0]).focus();
}

// A page's Export button: every format it can save, in one menu.
const exportButton = (items) => h('button', { class: 'btn', 'aria-haspopup': 'menu', 'aria-expanded': 'false', onclick: (e) => popupMenu(e.currentTarget, items(), 'Export') }, 'Export', h('span', { class: 'chevron', 'aria-hidden': 'true' }));

(function menuBar() {
  const bar = $('#menubar');
  const names = Object.keys(MENUS);
  let open = null; // the open menu's name
  let back = null; // { el, range }: where the keyboard was before
  const btn = (name) => bar.querySelector(`[data-menu="${name}"]`);
  const items = () => [...bar.querySelectorAll('.menu-item')];

  const remember = () => {
    const el = document.activeElement;
    if (bar.contains(el)) return;
    const s = window.getSelection();
    back = el && el !== document.body ? { el, range: el.isContentEditable && s.rangeCount ? s.getRangeAt(0).cloneRange() : null } : null;
  };
  // Back to where they were typing, with the caret in the same place.
  const restore = () => {
    const b = back;
    back = null;
    if (!b || !b.el.isConnected) return bar.contains(document.activeElement) && document.activeElement.blur();
    b.el.focus({ preventScroll: true });
    if (b.range) { const s = window.getSelection(); s.removeAllRanges(); s.addRange(b.range); }
  };
  const close = () => {
    if (!open) return;
    btn(open).setAttribute('aria-expanded', 'false');
    bar.querySelector('.menu').remove();
    open = null;
  };
  const show = (name, focusItem) => {
    close();
    open = name;
    btn(name).setAttribute('aria-expanded', 'true');
    btn(name).after(h('div', { class: 'menu', role: 'menu', 'aria-label': name, style: `left:${btn(name).offsetLeft}px` }, MENUS[name]().map((x) => (x
      ? h('button', { class: 'menu-item', role: 'menuitem', tabindex: '-1', 'aria-disabled': x.off ? 'true' : null, onmouseenter: (e) => e.currentTarget.focus({ preventScroll: true }), onclick: () => {
        if (x.off) return;
        close();
        restore();
        x.run();
      } }, h('span', null, x.label), x.keys ? h('kbd', null, x.keys) : null)
      : h('div', { class: 'menu-sep', role: 'separator' })))));
    if (focusItem) items()[0].focus(); else btn(name).focus();
  };

  bar.append(...names.map((name, i) => h('button', { class: 'menu-top', 'data-menu': name, role: 'menuitem', 'aria-haspopup': 'menu', 'aria-expanded': 'false', tabindex: i ? '-1' : '0',
    onmousedown: (e) => {
      e.preventDefault(); // keep the caret until it's been remembered
      if (e.button) return;
      if (open === name) { close(); restore(); return; }
      remember();
      show(name);
    },
    onmouseenter: () => { if (open && open !== name) show(name); } }, name)));

  bar.addEventListener('keydown', (e) => {
    e.stopPropagation(); // Esc, ? and letters mean other things in the page
    const at = document.activeElement.dataset.menu || open;
    const step = (n) => {
      const next = names[(names.indexOf(at) + n + names.length) % names.length];
      if (open) show(next, true); else btn(next).focus();
    };
    const list = open ? items() : [];
    const i = list.indexOf(document.activeElement);
    const act = {
      ArrowRight: () => step(1),
      ArrowLeft: () => step(-1),
      ArrowDown: () => (open ? list[(i + 1) % list.length].focus() : show(at, true)),
      ArrowUp: () => open && list[(i <= 0 ? list.length : i) - 1].focus(),
      Home: () => open && list[0].focus(),
      End: () => open && list[list.length - 1].focus(),
      Escape: () => { close(); restore(); },
      F10: () => { close(); restore(); },
    }[e.key];
    if (act) { e.preventDefault(); act(); }
    else if (e.key === 'Tab') close();
    else if ((e.key === 'Enter' || e.key === ' ') && i < 0) { e.preventDefault(); show(at, true); }
  });
  bar.addEventListener('focusin', (e) => { if (e.relatedTarget && !bar.contains(e.relatedTarget) && !back) back = { el: e.relatedTarget, range: null }; });
  document.addEventListener('mousedown', (e) => { if (open && !bar.contains(e.target)) { close(); back = null; } }, true);
  window.addEventListener('blur', close);

  // Alt on its own, or F10, goes to the menu bar, as in other Windows apps.
  let alt = false;
  const toBar = () => {
    if ($('.modal-backdrop')) return;
    if (bar.contains(document.activeElement)) { close(); restore(); return; }
    remember();
    btn(names[0]).focus();
  };
  window.addEventListener('keydown', (e) => {
    alt = e.key === 'Alt' && !e.ctrlKey && !e.shiftKey && (alt || !e.repeat);
    if (e.key === 'F10' && !e.shiftKey && !bar.contains(document.activeElement)) { e.preventDefault(); toBar(); }
  }, true);
  window.addEventListener('mousedown', () => { alt = false; }, true);
  window.addEventListener('blur', () => { alt = false; });
  window.addEventListener('keyup', (e) => {
    if (e.key === 'Alt' && alt) { e.preventDefault(); toBar(); }
    alt = false;
  }, true);
})();
