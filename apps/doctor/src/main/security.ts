import { app, session, shell, type WebContents } from 'electron';
import { APP_ORIGIN } from './protocol';

const devUrl = process.env.ELECTRON_RENDERER_URL;

export function isTrustedUrl(url: string): boolean {
  try {
    const origin = new URL(url).origin;
    if (origin === APP_ORIGIN || url.startsWith(`${APP_ORIGIN}/`)) return true;
    return Boolean(devUrl) && origin === new URL(devUrl!).origin;
  } catch {
    return false;
  }
}

/** Session-wide hardening: only our own pages may use the camera and microphone. */
export function hardenSession(): void {
  const ses = session.defaultSession;
  // Otherwise Chromium downloads a spelling dictionary from Google at startup.
  ses.setSpellCheckerEnabled(false);
  ses.setSpellCheckerLanguages([]);

  ses.setPermissionRequestHandler((webContents, permission, callback, details) => {
    const trusted = isTrustedUrl(details.requestingUrl || webContents.getURL());
    if (permission === 'media' && trusted) {
      const types = (details as { mediaTypes?: string[] }).mediaTypes ?? [];
      callback(types.every((t) => t === 'video' || t === 'audio'));
      return;
    }
    callback(false);
  });

  ses.setPermissionCheckHandler((_wc, permission, requestingOrigin) => {
    return permission === 'media' && isTrustedUrl(requestingOrigin);
  });

  if (devUrl) {
    // Dev server pages are not served by our protocol, so give them a CSP here.
    // React Fast Refresh needs inline scripts and the HMR websocket in development.
    ses.webRequest.onHeadersReceived((details, callback) => {
      if (!isTrustedUrl(details.url)) return callback({});
      callback({
        responseHeaders: {
          ...details.responseHeaders,
          'Content-Security-Policy': [
            "default-src 'self'; script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'; worker-src 'self' blob:; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob: mediastream:; font-src 'self' data:; connect-src 'self' ws://localhost:* ws://127.0.0.1:*; object-src 'none'",
          ],
        },
      });
    });
  }

  app.on('web-contents-created', (_event, contents) => guardContents(contents));
}

function guardContents(contents: WebContents): void {
  contents.setWindowOpenHandler(({ url }) => {
    if (/^https:\/\//.test(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  contents.on('will-navigate', (event, url) => {
    if (!isTrustedUrl(url)) event.preventDefault();
  });
  contents.on('will-attach-webview', (event) => event.preventDefault());
}
