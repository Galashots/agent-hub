export function bindChannelMenu(list, { onDelete, onSettings }) {
  const menu = document.createElement('div');
  menu.popover = 'auto';
  menu.className = 'channel-context-menu';
  menu.setAttribute('role', 'menu');
  let invoker;
  document.body.append(menu);

  function open(event, keyboard) {
    const row = event.target.closest('[data-ch], [data-ch-menu]');
    const name = row?.dataset.ch || row?.dataset.chMenu;
    if (!name || name === 'all') return;
    event.preventDefault();
    invoker = row;
    const items = [];
    function item(label, action) {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = label;
      button.setAttribute('role', 'menuitem');
      button.addEventListener('click', () => {
        menu.hidePopover();
        invoker.focus();
        action(name);
      });
      items.push(button);
    }
    if (onSettings) item('Channel settings…', onSettings);
    if (name !== 'general') item('Delete channel…', onDelete);
    if (!items.length) return;
    menu.setAttribute('aria-label', `Actions for #${name}`);
    menu.replaceChildren(...items);
    menu.showPopover();
    const rect = row.getBoundingClientRect();
    const x = keyboard ? rect.left : event.clientX;
    const y = keyboard ? rect.bottom : event.clientY;
    menu.style.left = Math.max(0, Math.min(x, innerWidth - menu.offsetWidth)) + 'px';
    menu.style.top = Math.max(0, Math.min(y, innerHeight - menu.offsetHeight)) + 'px';
    items[0].focus();
  }
  list.addEventListener('contextmenu', (event) => open(event, !event.clientX && !event.clientY));
  list.addEventListener('keydown', (event) => {
    if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) open(event, true);
  });
  menu.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      menu.hidePopover();
      invoker?.focus();
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const items = Array.from(menu.children);
      const direction = event.key === 'ArrowDown' ? 1 : -1;
      items[(items.indexOf(document.activeElement) + direction + items.length) % items.length].focus();
    }
  });
}
