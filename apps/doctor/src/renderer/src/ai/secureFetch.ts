import { SECURE_FETCH_MESSAGE } from '@shared/ipc';
import type { SecurePortMessage, SecureRequest } from '@shared/types';
import { isElectron } from '../lib/bridge';
import { ProviderError, type SecureResponse } from './types';

/**
 * Streaming HTTP through the main process (which adds the API key). Resolves
 * once headers arrive; the body streams afterwards. Aborting closes the port
 * and cancels the request in the main process.
 */
export function secureFetch(request: SecureRequest, signal?: AbortSignal): Promise<SecureResponse> {
  if (!isElectron) {
    return Promise.reject(new ProviderError('Network providers need the desktop app.', 'network'));
  }
  if (signal?.aborted) return Promise.reject(new ProviderError('Aborted', 'aborted'));

  const channel = new MessageChannel();
  const port = channel.port1;
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  let settled = false;
  let finished = false;

  const body = new ReadableStream<Uint8Array>({
    start(c) {
      controller = c;
    },
    cancel() {
      abort();
    },
  });

  const cleanup = (): void => {
    finished = true;
    signal?.removeEventListener('abort', abort);
    port.onmessage = null;
    port.close();
  };

  function abort(): void {
    if (finished) return;
    try {
      port.postMessage({ type: 'abort' });
    } catch {
      /* closed */
    }
    const err = new ProviderError('Aborted', 'aborted');
    try {
      controller.error(err);
    } catch {
      /* already closed */
    }
    cleanup();
    if (!settled) {
      settled = true;
      rejectHead(err);
    }
  }

  let rejectHead!: (e: Error) => void;
  const head = new Promise<SecureResponse>((resolve, reject) => {
    rejectHead = reject;
    port.onmessage = (event: MessageEvent<SecurePortMessage>) => {
      const msg = event.data;
      switch (msg.type) {
        case 'head': {
          settled = true;
          const response: SecureResponse = {
            status: msg.status,
            ok: msg.status >= 200 && msg.status < 300,
            headers: msg.headers,
            body,
            text: () => new Response(body).text(),
            json: async <T>() => JSON.parse(await new Response(body).text()) as T,
          };
          resolve(response);
          break;
        }
        case 'chunk':
          controller.enqueue(msg.data);
          break;
        case 'end':
          controller.close();
          cleanup();
          break;
        case 'error': {
          const err = new ProviderError(
            msg.message,
            /abort/i.test(msg.message) ? 'aborted' : 'network',
          );
          if (!settled) {
            settled = true;
            reject(err);
          }
          try {
            controller.error(err);
          } catch {
            /* closed */
          }
          cleanup();
          break;
        }
      }
    };
  });

  signal?.addEventListener('abort', abort, { once: true });
  port.start();
  window.postMessage({ type: SECURE_FETCH_MESSAGE, request }, window.location.origin, [
    channel.port2,
  ]);
  return head;
}
