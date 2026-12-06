(() => {
  const card = document.querySelector('.startup-card');
  const statusEl = document.getElementById('status');
  const detailEl = document.getElementById('detail');
  const actionsEl = document.getElementById('actions');
  const retryBtn = document.getElementById('retry');
  const settingsToggleBtn = document.getElementById('settingsToggle');
  const roomForm = document.getElementById('roomForm');
  const roomPortInput = document.getElementById('roomPort');
  const roomDirInput = document.getElementById('roomDir');
  const closeToTrayInput = document.getElementById('closeToTray');
  const formErrorEl = document.getElementById('formError');
  const saveConnectBtn = document.getElementById('saveConnectBtn');
  const cancelSettingsBtn = document.getElementById('cancelSettingsBtn');
  const configPathEl = document.getElementById('configPath');

  const params = new URLSearchParams(window.location.search);
  const isSwitchMode = params.get('switch') === '1';

  function getTauri() {
    return window.__TAURI__ || null;
  }

  function applyStatus(detail) {
    if (!detail || typeof detail !== 'object') return;
    const phase = String(detail.phase || 'checking');
    const message = String(detail.message || 'Checking local hub...');
    const attempt = Number(detail.attempt || 1);

    if (card) card.dataset.phase = phase;
    if (statusEl) statusEl.textContent = message;

    if (detailEl) {
      if (phase === 'error') {
        detailEl.textContent = attempt > 1 ? `Stopped after ${attempt} attempts` : '';
        detailEl.hidden = attempt <= 1;
      } else if (phase !== 'connected' && phase !== 'idle' && attempt > 1) {
        detailEl.textContent = `Attempt ${attempt} · Retrying automatically…`;
        detailEl.hidden = false;
      } else {
        detailEl.textContent = '';
        detailEl.hidden = true;
      }
    }

    if (actionsEl) {
      actionsEl.hidden = phase !== 'error';
    }
    if (retryBtn) {
      retryBtn.hidden = phase !== 'error';
      retryBtn.disabled = false;
    }
  }

  window.__ahubConnectStatus = function onNativeConnectStatus(detail) {
    applyStatus(detail);
    window.dispatchEvent(new CustomEvent('connect-status', { detail }));
  };

  async function loadRoomConfig() {
    const tauri = getTauri();
    if (!tauri?.core?.invoke) return;
    try {
      const cfg = await tauri.core.invoke('get_room_config');
      if (roomPortInput) roomPortInput.value = String(cfg.port || 18790);
      if (roomDirInput) roomDirInput.value = cfg.directory || '';
      if (closeToTrayInput) closeToTrayInput.checked = cfg.close_to_tray !== false;
      if (configPathEl && cfg.config_file) {
        configPathEl.textContent = cfg.config_file;
        configPathEl.hidden = false;
      }
    } catch {
      /* optional in non-Tauri preview */
    }
  }

  function triggerReconnect() {
    if (formErrorEl) formErrorEl.hidden = true;
    if (roomForm) roomForm.hidden = true;
    applyStatus({ phase: 'checking', message: 'Checking local hub...', attempt: 1 });
    const tauri = getTauri();
    if (tauri?.core?.invoke) {
      tauri.core.invoke('reconnect_room').catch(() => {
        window.location.replace('index.html');
      });
    } else {
      window.location.replace('index.html');
    }
  }

  if (retryBtn) {
    retryBtn.addEventListener('click', () => {
      retryBtn.disabled = true;
      triggerReconnect();
    });
  }

  if (settingsToggleBtn) {
    settingsToggleBtn.addEventListener('click', async () => {
      await loadRoomConfig();
      if (roomForm) roomForm.hidden = !roomForm.hidden;
    });
  }

  if (cancelSettingsBtn) {
    cancelSettingsBtn.addEventListener('click', () => {
      if (isSwitchMode) {
        triggerReconnect();
      } else if (roomForm) {
        roomForm.hidden = true;
      }
    });
  }

  if (roomForm) {
    roomForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (formErrorEl) formErrorEl.hidden = true;
      const port = Number(roomPortInput?.value || 0);
      if (!Number.isInteger(port) || port < 1 || port > 65535) {
        if (formErrorEl) {
          formErrorEl.textContent = 'Enter a valid port between 1 and 65535.';
          formErrorEl.hidden = false;
        }
        return;
      }
      const directory = (roomDirInput?.value || '').trim();
      const closeToTray = Boolean(closeToTrayInput?.checked);
      const tauri = getTauri();
      if (!tauri?.core?.invoke) {
        triggerReconnect();
        return;
      }
      if (saveConnectBtn) saveConnectBtn.disabled = true;
      try {
        await tauri.core.invoke('save_room_config', {
          port,
          directory: directory || null,
          closeToTray,
        });
        triggerReconnect();
      } catch (err) {
        if (formErrorEl) {
          formErrorEl.textContent = String(err || 'Could not save room settings.');
          formErrorEl.hidden = false;
        }
      } finally {
        if (saveConnectBtn) saveConnectBtn.disabled = false;
      }
    });
  }

  // Subscribe to native Tauri `connect-status` events when running inside Desktop.
  const tauri = getTauri();
  if (tauri?.event?.listen) {
    tauri.event.listen('connect-status', (ev) => {
      applyStatus(ev.payload);
    }).catch(() => {});
  }

  if (isSwitchMode) {
    applyStatus({ phase: 'idle', message: 'Switch or configure your local room', attempt: 1 });
    loadRoomConfig().then(() => {
      if (roomForm) roomForm.hidden = false;
    });
  }
})();
