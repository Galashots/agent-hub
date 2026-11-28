// Discord/Slack-grade context menu for sidebar channels (right-click, ⋯ button, Shift+F10 / ContextMenu key).

/**
 * Pure menu descriptor builder so channel rules can be unit-tested without a DOM.
 * @param {{ name: string, archived?: boolean } | null} channel
 * @param {{ unread?: number, callbacks?: Record<string, Function> }} opts
 */
export function buildChannelMenuItems(channel, { unread = 0, muted = false, callbacks = {} } = {}) {
  const name = typeof channel === 'string' ? channel : channel?.name;
  if (!name || name === 'all') return [];
  const wsId = typeof channel === 'object' && channel?.workspace_id ? String(channel.workspace_id) : 'default';
  const displayName = (typeof channel === 'object' && channel?.display_name) || name;
  const isGeneral = name === 'general' || (wsId !== 'default' && name === `${wsId}__general`);
  const archived = Boolean(typeof channel === 'object' && channel?.archived);
  const items = [];

  if (unread > 0 && callbacks.onMarkRead) {
    items.push({ id: 'mark-read', label: 'Mark as read', action: callbacks.onMarkRead });
  }
  if (callbacks.onToggleMute) {
    items.push({
      id: muted ? 'unmute' : 'mute',
      label: muted ? 'Unmute notifications' : 'Mute channel',
      action: callbacks.onToggleMute,
    });
  }
  if (!isGeneral && callbacks.onRename) {
    items.push({ id: 'rename', label: 'Rename channel…', action: callbacks.onRename });
  }
  if (callbacks.onEditTopic) {
    items.push({ id: 'topic', label: 'Edit topic…', action: callbacks.onEditTopic });
  }
  if (!isGeneral && callbacks.onToggleArchive) {
    items.push({
      id: archived ? 'unarchive' : 'archive',
      label: archived ? 'Unarchive channel' : 'Archive channel…',
      action: callbacks.onToggleArchive,
    });
  }
  if (callbacks.onCopyName) {
    items.push({ id: 'copy-name', label: `Copy #${displayName}`, action: callbacks.onCopyName });
  }
  if (callbacks.onSettings) {
    items.push({ id: 'settings', label: 'Channel settings…', action: callbacks.onSettings });
  }
  if (!isGeneral && callbacks.onDelete) {
    items.push({
      id: 'delete',
      label: 'Delete channel…',
      danger: true,
      separatorBefore: items.length > 0,
      action: callbacks.onDelete,
    });
  }
  return items;
}

export function bindChannelMenu(list, callbacks) {
  const { getChannel, getUnread, isMuted } = callbacks;
  const menu = document.createElement('div');
  menu.popover = 'auto';
  menu.className = 'channel-context-menu';
  menu.setAttribute('role', 'menu');
  let invoker = null;
  document.body.append(menu);

  function openFor(row, anchorEl, { x = null, y = null } = {}) {
    const name = row?.dataset.ch || row?.dataset.chMenu;
    if (!name || name === 'all') return false;
    const ch = (typeof getChannel === 'function' ? getChannel(name) : null) || { name, archived: false };
    const unread = typeof getUnread === 'function' ? Number(getUnread(name) || 0) : 0;
    const muted = typeof isMuted === 'function' ? Boolean(isMuted(name)) : false;
    const descriptors = buildChannelMenuItems(ch, { unread, muted, callbacks });
    if (!descriptors.length) return false;

    invoker = anchorEl || row;
    const nodes = [];
    const buttons = [];
    for (const desc of descriptors) {
      if (desc.separatorBefore) {
        const sep = document.createElement('div');
        sep.className = 'channel-menu-sep';
        sep.setAttribute('role', 'separator');
        nodes.push(sep);
      }
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = desc.label;
      button.dataset.menuAction = desc.id;
      if (desc.danger) button.className = 'danger';
      button.setAttribute('role', 'menuitem');
      button.addEventListener('click', () => {
        menu.hidePopover();
        invoker?.focus?.();
        desc.action(name, ch);
      });
      nodes.push(button);
      buttons.push(button);
    }

    menu.setAttribute('aria-label', `Actions for #${name}`);
    menu.replaceChildren(...nodes);
    menu.showPopover();

    const rect = (anchorEl || row).getBoundingClientRect();
    const rawX = x != null ? x : rect.left;
    const rawY = y != null ? y : rect.bottom + 4;
    const clampedX = Math.max(6, Math.min(rawX, window.innerWidth - menu.offsetWidth - 6));
    const clampedY = Math.max(6, Math.min(rawY, window.innerHeight - menu.offsetHeight - 6));
    menu.style.left = `${clampedX}px`;
    menu.style.top = `${clampedY}px`;
    buttons[0]?.focus();
    return true;
  }

  list.addEventListener('contextmenu', (event) => {
    const row = event.target.closest('[data-ch], [data-ch-menu]');
    const name = row?.dataset.ch || row?.dataset.chMenu;
    if (!name || name === 'all') return;
    event.preventDefault();
    const fromKeyboard = !event.clientX && !event.clientY;
    openFor(row, row, fromKeyboard ? {} : { x: event.clientX, y: event.clientY });
  });

  list.addEventListener('click', (event) => {
    const more = event.target.closest('[data-ch-menu]');
    if (!more) return;
    event.preventDefault();
    event.stopPropagation();
    openFor(more, more);
  });

  list.addEventListener('keydown', (event) => {
    if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
      const row = event.target.closest('[data-ch], [data-ch-menu]');
      if (!row || row.dataset.ch === 'all') return;
      event.preventDefault();
      openFor(row, row);
    }
  });

  menu.addEventListener('keydown', (event) => {
    const items = Array.from(menu.querySelectorAll('[role="menuitem"]'));
    if (!items.length) return;
    if (event.key === 'Escape') {
      menu.hidePopover();
      invoker?.focus?.();
      return;
    }
    if (event.key === 'Home') {
      event.preventDefault();
      items[0].focus();
      return;
    }
    if (event.key === 'End') {
      event.preventDefault();
      items[items.length - 1].focus();
      return;
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const idx = items.indexOf(document.activeElement);
      const direction = event.key === 'ArrowDown' ? 1 : -1;
      const next = idx < 0 ? 0 : (idx + direction + items.length) % items.length;
      items[next].focus();
    }
  });

  return { openFor };
}
