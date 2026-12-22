import { Menu, Tray, app } from 'electron';
import { createEyeIcon } from './icon';
import type { SettingsStore } from './settingsStore';
import { quitApp, type WindowManager } from './windows';

export function createTray(windows: WindowManager, settings: SettingsStore): () => void {
  let icon = createEyeIcon(32);
  if (process.platform === 'darwin') {
    icon = icon.resize({ width: 18, height: 18 });
    icon.setTemplateImage(true);
  }
  const tray = new Tray(icon);
  tray.setToolTip('DOCTOR');

  const rebuild = (): void => {
    const s = settings.get();
    tray.setContextMenu(
      Menu.buildFromTemplate([
        { label: 'Open DOCTOR', click: () => windows.showMain() },
        {
          label: 'Watch from the corner when hidden',
          type: 'checkbox',
          checked: s.widgetEnabled,
          click: (item) => settings.update({ widgetEnabled: item.checked }),
        },
        {
          label: 'Launch on startup',
          type: 'checkbox',
          checked: s.launchOnStartup,
          click: (item) => settings.update({ launchOnStartup: item.checked }),
        },
        { type: 'separator' },
        { label: 'Quit DOCTOR', click: () => quitApp(windows) },
      ]),
    );
  };

  rebuild();
  const off = settings.onChange(rebuild);
  tray.on('click', () => windows.showMain());

  return () => {
    off();
    tray.destroy();
  };
}

export function applyLoginItem(enabled: boolean): void {
  if (!app.isPackaged) return; // registering the dev Electron binary would be wrong
  try {
    app.setLoginItemSettings({ openAtLogin: enabled });
  } catch (error) {
    console.error('[doctor] could not update login item', error);
  }
}
