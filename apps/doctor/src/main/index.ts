import { join } from 'node:path';
import { app, BrowserWindow } from 'electron';
import { loadDotEnv } from './env';
import { registerIpc } from './ipcHandlers';
import { registerSchemePrivileges, serveRenderer } from './protocol';
import { SecretStore } from './secrets';
import { registerSecureFetch } from './secureFetch';
import { hardenSession } from './security';
import { SettingsStore, WindowStateStore } from './settingsStore';
import { SpeechService } from './speech/service';
import { applyLoginItem, createTray } from './tray';
import { WindowManager } from './windows';

if (!app.isPackaged) loadDotEnv(join(import.meta.dirname, '../..'));

registerSchemePrivileges();

// Our pages are trusted local content, so the software WebGL fallback is safe to
// allow; it keeps the shader eye working on machines without GPU acceleration.
app.commandLine.appendSwitch('enable-unsafe-swiftshader');

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  let windows: WindowManager | null = null;
  const cleanups: Array<() => void> = [];

  app.on('second-instance', () => windows?.showMain());

  app
    .whenReady()
    .then(() => {
      hardenSession();
      serveRenderer(join(import.meta.dirname, '../renderer'));

      const secrets = new SecretStore();
      const settings = new SettingsStore((id) => secrets.hasOwnKey(id));
      const wm = new WindowManager(new WindowStateStore());
      windows = wm;

      const speech = new SpeechService(
        app.isPackaged
          ? join(process.resourcesPath, 'speech')
          : join(import.meta.dirname, '../../resources/speech'),
        (word) => wm.send('main', 'speech:wake', { word }),
      );
      cleanups.push(() => speech.dispose());
      cleanups.push(registerIpc(wm, settings, secrets, speech));
      cleanups.push(registerSecureFetch(settings, secrets, (id) => id === wm.main?.webContents.id));

      wm.createMain();
      wm.main?.webContents.on('did-finish-load', () => wm.resendVisibility());
      wm.setWidgetEnabled(settings.get().widgetEnabled);
      cleanups.push(createTray(wm, settings));
      applyLoginItem(settings.get().launchOnStartup);

      let lastWidget = settings.get().widgetEnabled;
      let lastLogin = settings.get().launchOnStartup;
      cleanups.push(
        settings.onChange((s) => {
          wm.send('all', 'settings:changed', s);
          if (s.widgetEnabled !== lastWidget) wm.setWidgetEnabled(s.widgetEnabled);
          if (s.launchOnStartup !== lastLogin) applyLoginItem(s.launchOnStartup);
          lastWidget = s.widgetEnabled;
          lastLogin = s.launchOnStartup;
        }),
      );

      app.on('activate', () => {
        if (BrowserWindow.getAllWindows().length === 0) wm.createMain();
        else wm.showMain();
      });
    })
    .catch((error: unknown) => {
      console.error('[doctor] failed to start', error);
      app.quit();
    });

  app.on('before-quit', () => {
    if (windows) windows.quitting = true;
  });

  app.on('will-quit', () => {
    windows?.dispose();
    for (const cleanup of cleanups.splice(0)) {
      try {
        cleanup();
      } catch {
        /* best effort */
      }
    }
  });

  // The app lives in the tray; closing windows does not quit it.
  app.on('window-all-closed', () => {
    if (windows?.quitting) app.quit();
  });
}
