import { readFile, stat } from 'node:fs/promises';
import { basename, extname } from 'node:path';
import os from 'node:os';
import { app, desktopCapturer, dialog, ipcMain, screen } from 'electron';
import type { InvokeChannel, InvokeChannels, SendChannel, SendChannels } from '@shared/ipc';
import type { PickedFile, Result } from '@shared/types';
import type { SecretStore } from './secrets';
import type { SettingsStore } from './settingsStore';
import { quitApp, type WindowManager } from './windows';

const TEXT_LIMIT = 512 * 1024;
const BINARY_LIMIT = 4 * 1024 * 1024;
const TEXT_EXT = new Set([
  '.txt',
  '.md',
  '.json',
  '.csv',
  '.ts',
  '.tsx',
  '.js',
  '.jsx',
  '.py',
  '.go',
  '.rs',
  '.java',
  '.c',
  '.cpp',
  '.h',
  '.css',
  '.html',
  '.xml',
  '.yml',
  '.yaml',
  '.toml',
  '.ini',
  '.log',
  '.sh',
]);
const IMAGE_MIME: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
};

const fail = (error: string): { ok: false; error: string } => ({ ok: false, error });

export function registerIpc(
  windows: WindowManager,
  settings: SettingsStore,
  secrets: SecretStore,
): () => void {
  const isTrusted = (id: number): boolean =>
    id === windows.main?.webContents.id || id === windows.widget?.webContents.id;
  const isMain = (id: number): boolean => id === windows.main?.webContents.id;
  const isWidget = (id: number): boolean => id === windows.widget?.webContents.id;

  const handlers: {
    [C in InvokeChannel]: (
      ...args: InvokeChannels[C]['args']
    ) => Promise<InvokeChannels[C]['result']> | InvokeChannels[C]['result'];
  } = {
    'settings:get': () => settings.get(),
    'settings:update': (patch) => settings.update(patch),
    'secrets:status': (providerId) => secrets.status(String(providerId)),
    'secrets:setKey': (providerId, key) =>
      typeof key === 'string' ? secrets.setKey(String(providerId), key) : fail('Invalid key.'),
    'secrets:clearKey': (providerId) => secrets.clearKey(String(providerId)),
    'fs:pickFile': () => pickFile(windows, settings),
    'screen:capture': async () => {
      if (!settings.get().permissions.screen) return fail('Screen access is off.');
      try {
        const primary = screen.getPrimaryDisplay();
        const scale = Math.min(1, 1600 / primary.size.width);
        const sources = await desktopCapturer.getSources({
          types: ['screen'],
          thumbnailSize: {
            width: Math.round(primary.size.width * scale),
            height: Math.round(primary.size.height * scale),
          },
        });
        const source = sources.find((s) => s.display_id === String(primary.id)) ?? sources[0];
        if (!source || source.thumbnail.isEmpty()) {
          return fail('No screen could be captured. Check the OS screen recording permission.');
        }
        const size = source.thumbnail.getSize();
        return {
          ok: true,
          value: {
            dataUrl: source.thumbnail.toDataURL(),
            width: size.width,
            height: size.height,
            sourceName: source.name,
          },
        };
      } catch (error) {
        return fail(`Screen capture failed: ${(error as Error).message}`);
      }
    },
    'system:info': () => {
      if (!settings.get().permissions.system) return fail('System access is off.');
      return {
        ok: true,
        value: {
          platform: process.platform,
          arch: process.arch,
          versions: {
            electron: process.versions.electron ?? '',
            chrome: process.versions.chrome ?? '',
            node: process.versions.node,
          },
          appVersion: app.getVersion(),
          cpus: os.cpus().length,
          memoryGb: Math.round((os.totalmem() / 1024 ** 3) * 10) / 10,
          uptimeMin: Math.round(os.uptime() / 60),
        },
      };
    },
    'window:showMain': () => windows.showMain(),
    'widget:setVisible': (visible) => {
      settings.update({ widgetEnabled: Boolean(visible) });
    },
  };

  for (const channel of Object.keys(handlers) as InvokeChannel[]) {
    ipcMain.handle(channel, (event, ...args: unknown[]) => {
      if (!isTrusted(event.sender.id)) throw new Error('Untrusted sender');
      const fn = handlers[channel] as (...a: unknown[]) => unknown;
      return fn(...args);
    });
  }

  const on = <C extends SendChannel>(
    channel: C,
    fn: (payload: SendChannels[C], senderId: number) => void,
  ): void => {
    ipcMain.on(channel, (event, payload: SendChannels[C]) => {
      if (isTrusted(event.sender.id)) fn(payload, event.sender.id);
    });
  };

  // The main window owns the camera; face samples and eye state are forwarded to the widget.
  on('face:sample', (payload, id) => isMain(id) && windows.send('widget', 'face:sample', payload));
  on('eye:state', (payload, id) => isMain(id) && windows.send('widget', 'eye:state', payload));
  on('mic:state', (payload, id) => {
    if (isMain(id)) windows.micMuted = Boolean(payload?.muted);
  });
  on(
    'widget:dragBy',
    (p, id) => isWidget(id) && windows.dragWidgetBy(Number(p?.dx), Number(p?.dy)),
  );
  on('widget:dragEnd', (_p, id) => isWidget(id) && windows.saveWidgetPosition());
  on('widget:click', (_p, id) => isWidget(id) && windows.showMain());
  on('widget:contextMenu', (_p, id) => {
    if (!isWidget(id)) return;
    windows.popupWidgetMenu((action) => {
      switch (action) {
        case 'open':
          windows.showMain();
          break;
        case 'toggle-mute':
          windows.send('main', 'widget:menu', 'toggle-mute');
          break;
        case 'hide':
          windows.dismissWidget();
          break;
        case 'quit':
          quitApp(windows);
          break;
      }
    });
  });

  return () => {
    for (const channel of Object.keys(handlers)) ipcMain.removeHandler(channel);
    for (const channel of [
      'face:sample',
      'eye:state',
      'mic:state',
      'widget:dragBy',
      'widget:dragEnd',
      'widget:click',
      'widget:contextMenu',
    ] satisfies SendChannel[]) {
      ipcMain.removeAllListeners(channel);
    }
  };
}

async function pickFile(
  windows: WindowManager,
  settings: SettingsStore,
): Promise<Result<PickedFile | null>> {
  if (!settings.get().permissions.filesystem) return fail('File system access is off.');
  const parent = windows.main;
  const options: Electron.OpenDialogOptions = {
    properties: ['openFile'],
    title: 'Attach a file for DOCTOR',
  };
  const picked = parent
    ? await dialog.showOpenDialog(parent, options)
    : await dialog.showOpenDialog(options);
  const path = picked.filePaths[0];
  if (picked.canceled || !path) return { ok: true, value: null };
  try {
    const info = await stat(path);
    const ext = extname(path).toLowerCase();
    const isImage = ext in IMAGE_MIME;
    if (isImage) {
      if (info.size > BINARY_LIMIT) return fail('Images over 4 MB cannot be attached.');
      const data = await readFile(path);
      return {
        ok: true,
        value: {
          name: basename(path),
          size: info.size,
          mime: IMAGE_MIME[ext]!,
          text: null,
          base64: data.toString('base64'),
          truncated: false,
        },
      };
    }
    const handle = await readFile(path);
    const slice = handle.subarray(0, TEXT_LIMIT);
    const looksText = TEXT_EXT.has(ext) || !slice.subarray(0, 4096).includes(0);
    if (!looksText) return fail('Only text files and images can be attached.');
    return {
      ok: true,
      value: {
        name: basename(path),
        size: info.size,
        mime: 'text/plain',
        text: slice.toString('utf8'),
        base64: null,
        truncated: info.size > TEXT_LIMIT,
      },
    };
  } catch (error) {
    return fail(`Could not read the file: ${(error as Error).message}`);
  }
}
