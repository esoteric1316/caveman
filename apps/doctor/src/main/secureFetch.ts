import { ipcMain, net, type MessagePortMain } from 'electron';
import { SECURE_FETCH_CHANNEL } from '@shared/ipc';
import type { SecurePortMessage, SecureRequest } from '@shared/types';
import { checkSecureRequest } from './secureRequest';
import type { SecretStore } from './secrets';
import type { SettingsStore } from './settingsStore';

const KEY_TOKEN = '{{API_KEY}}';

/**
 * Streams HTTP responses for AI providers over a MessagePort. The renderer never
 * sees the API key: header values containing {{API_KEY}} are filled in here with
 * the key of the selected provider, and only for the origin configured in Settings.
 */
export function registerSecureFetch(
  settings: SettingsStore,
  secrets: SecretStore,
  isTrustedSender: (senderId: number) => boolean,
): () => void {
  const handler = (event: Electron.IpcMainEvent, req: unknown): void => {
    const port = event.ports[0];
    if (!port) return;
    const post = (msg: SecurePortMessage): void => {
      try {
        port.postMessage(msg);
      } catch {
        /* port closed */
      }
    };
    if (!isTrustedSender(event.sender.id)) {
      post({ type: 'error', message: 'Untrusted sender.', kind: 'config' });
      port.close();
      return;
    }
    const s = settings.get();
    const checked = checkSecureRequest(req, s.provider.baseUrl, s.permissions);
    if (!checked.ok) {
      post({ type: 'error', message: checked.error, kind: 'config' });
      port.close();
      return;
    }
    void run(checked.request, s.provider.id, port, post, secrets);
  };
  ipcMain.on(SECURE_FETCH_CHANNEL, handler);
  return () => ipcMain.off(SECURE_FETCH_CHANNEL, handler);
}

async function run(
  req: SecureRequest,
  providerId: string,
  port: MessagePortMain,
  post: (msg: SecurePortMessage) => void,
  secrets: SecretStore,
): Promise<void> {
  const controller = new AbortController();
  port.on('message', (e) => {
    if ((e.data as { type?: string })?.type === 'abort') controller.abort();
  });
  port.on('close', () => controller.abort());
  port.start();

  const headers: Record<string, string> = {};
  const needsKey = Object.values(req.headers ?? {}).some((v) => v.includes(KEY_TOKEN));
  const key = needsKey ? secrets.getKey(providerId) : '';
  if (needsKey && !key) {
    const envVar = secrets.status(providerId).envVar;
    post({
      type: 'error',
      message: `No API key is set. Put ${envVar} in .env or paste the key in Settings.`,
      kind: 'auth',
    });
    port.close();
    return;
  }
  for (const [k, v] of Object.entries(req.headers ?? {})) headers[k] = v.split(KEY_TOKEN).join(key);

  try {
    const res = await net.fetch(req.url, {
      method: req.method,
      headers,
      body: req.body,
      signal: controller.signal,
    });
    const outHeaders: Record<string, string> = {};
    res.headers.forEach((value, name) => {
      if (!/^set-cookie/i.test(name)) outHeaders[name] = value;
    });
    post({ type: 'head', status: res.status, headers: outHeaders });
    if (res.body) {
      const reader = res.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        post({ type: 'chunk', data: value });
      }
    }
    post({ type: 'end' });
  } catch (error) {
    const aborted = controller.signal.aborted;
    post({
      type: 'error',
      message: aborted ? 'Request aborted.' : (error as Error).message,
      kind: aborted ? 'aborted' : 'network',
    });
  } finally {
    port.close();
  }
}
