# DOCTOR

A quiet desktop assistant with a single watching eye. Electron, React, TypeScript (strict), Vite.

The UI is complete and runs on a built-in **mock AI provider**, so everything works offline today.
Connecting a real API is one new file (see [How to connect a real AI API](#how-to-connect-a-real-ai-api)).

## Quick start

```bash
cd apps/doctor
npm install        # also copies the MediaPipe runtime and downloads the face model (about 230 KB)
npm run dev        # Electron with hot reload
```

| Script                            | What it does                                                                                        |
| --------------------------------- | --------------------------------------------------------------------------------------------------- |
| `npm run dev`                     | Run the app in development                                                                          |
| `npm run build`                   | Typecheck, then build main, preload and renderer into `out/`                                        |
| `npm run preview`                 | Run the built app                                                                                   |
| `npm test`                        | Unit tests (Vitest)                                                                                 |
| `npm run lint` / `npm run format` | ESLint / Prettier                                                                                   |
| `npm run dist`                    | Installers for the current OS (`dist:win`, `dist:mac`, `dist:linux` for one target) into `release/` |
| `npm run assets`                  | Re-fetch the MediaPipe wasm and the face model                                                      |

Configuration lives in `.env` (copy `.env.example`). No key is ever hardcoded.

### Keyboard

| Keys                                  | Action                                        |
| ------------------------------------- | --------------------------------------------- |
| Enter / Shift+Enter                   | Send / new line                               |
| Ctrl/⌘ + J                            | Show or hide the conversation panel           |
| Ctrl/⌘ + ,                            | Settings                                      |
| Ctrl/⌘ + Shift + D                    | Developer menu                                |
| Hold `` ` `` (outside the text field) | Push-to-talk                                  |
| Esc                                   | Stop DOCTOR speaking or thinking, close menus |

Click the mic button to toggle listening. Hold it to push-to-talk.

## What is where

```
src/
  shared/                 types, settings validation and the typed IPC contract (main + renderer)
  main/                   Electron main process
    index.ts              app lifecycle, single instance, protocol, windows, tray
    windows.ts            main window, desktop widget, cursor polling, visibility events
    ipcHandlers.ts        every invoke/send handler, sender-checked
    secureFetch.ts        streaming HTTP for providers; injects the API key (MessagePort)
    secrets.ts            API key in safeStorage (never plain text)
    protocol.ts           app://doctor/ for the built renderer, with a strict CSP
    security.ts           permission handlers, navigation and window-open guards
  preload/index.ts        the minimal window.doctor bridge (allow-listed channels only)
  renderer/
    index.html, widget.html
    src/
      state/machine.ts            the central state machine (pure)
      state/store.ts              Zustand store
      state/AssistantController.ts  the only code that touches the provider, mic, camera and tools
      eye/                        animator (pure), shader, WebGL and Canvas 2D renderers, look.ts
      tracking/                   face worker (MediaPipe), FaceTracker, One Euro filter, gaze logic
      ai/                         AIProvider contract, MockProvider, registry, helpers
      ai/providers/               one file per provider, auto-registered
      tools/                      Tools contract, ToolRunner (permission, confirmation, log)
      audio/                      Recorder (mic) and SpeechPlayer (audio + word timing)
      components/                 status bar, chat, input, subtitles, settings, dev menu, dialogs
      widget/                     the desktop widget
```

## How it works

### One state machine drives everything

`idle → listening → thinking → speaking → idle`, with `error` (and its `offline` variant) reachable from
any state. `transition()` in `state/machine.ts` is pure and unit-tested. Only `AssistantController`
dispatches events into it; the eye, the subtitles and the status bar only read it. UI components
call controller methods and never call the provider.

### The eye

The eye is one WebGL fragment shader (`eye/shader.ts`). It draws the almond lids, the shaded
off-white sclera, the textured charcoal iris, the pupil and its single highlight, the lid outline and
the faint crease, then a subtle VHS pass: scanlines, a cool chromatic split, blue-violet grain, an
occasional thin tracking streak and light flicker. Without WebGL, a Canvas 2D renderer draws the same
eye with no VHS pass.

`eye/animator.ts` is plain TypeScript and turns state + emotion + gaze into per-frame values. It
handles blinks every 3–7 s, small idle glances, and eased 300–600 ms transitions. It also adds lid
twitches on stressed words, a sideways drift while thinking, and the near-closed, noisy error eye.
`eye/expression.ts` holds the table of states and emotions. Speaking interpolates from neutral toward
the reply's emotion by its intensity (0–1).

**To match the reference GIF**, tune `eye/look.ts`. Every color and proportion is there, and the
shader is generated from it.

The render loop stops while the window is hidden, caps the device pixel ratio, and runs the widget at
30 fps. Reduced motion (system setting or Settings) turns off glances, streaks and flicker. Blinks
stay.

### Face tracking

When the camera is on, `FaceTracker` opens **one** camera stream. It hands a clone of the video track
(same device) to a Web Worker as a `MediaStreamTrackProcessor` stream, or as throttled
`ImageBitmap`s where that API is missing. The worker runs MediaPipe Face Detector locally at about
18 fps. No frame leaves the computer, and the model and wasm load from the app bundle.

- The largest face wins. Its center maps to a mirrored gaze target, so when you move left the eye
  looks to your left. A One Euro filter removes jitter.
- A closer face dilates the pupil; a farther one contracts it. The whole eye shifts and tilts slightly
  toward you.
- With no face for 2 s, the eye slowly looks around. When a face returns, it blinks and locks back on.
- Camera off, permission denied, no device or a missing model all fall back to mouse tracking.
- Detection pauses when both the main window and the widget are hidden.
- The main window sends face samples and eye state to the widget over IPC. Without a face, the widget
  follows the global cursor, which the main process polls only while the widget is visible.
- The camera icon in the status bar reads `tracking` while detection runs. The dev menu draws the face
  box and the target point.

### Desktop widget

A 140×90 frameless, transparent, always-on-top window that shows only the eye, with the same states.
Drag it to move it (its position is saved). Click it to open the main window. Right-click for
Open / Mute microphone / Hide widget / Quit. The tray menu toggles the widget and launch on startup.
Closing the main window hides it to the tray.

### Tools and permissions

Every action that touches the computer is a `ToolDefinition` that names the permission it needs. All
calls go through `ToolRunner.run()`:

1. The call is logged in the activity log.
2. If the permission is off, a dialog asks to turn it on.
3. Sensitive tools need a confirmation for **every** use.
4. The approval, denial, result or error is logged.

The main process checks the same permissions again. Built-in tools: `fs.pickFile`, `screen.capture`
and `system.info`. The `source` argument (`user` or `ai`) is in place for when a model asks for tools.

### Security

- `contextIsolation` on, `nodeIntegration` off, `sandbox` on. The preload exposes `invoke`, `send` and
  `on` for allow-listed, typed channels only. Main-process handlers check the sender.
- The built UI loads from `app://doctor/` with a strict CSP. Navigation and new windows are blocked.
  Only DOCTOR's own pages may request the camera and microphone.
- The API key is stored with Electron `safeStorage`. If the OS has no secure store (for example Linux
  without a keyring), the key is **refused**, not saved in plain text. The renderer never sees it:
  providers put `{{API_KEY}}` in a header, and the main process fills it in, only for the origin
  configured in Settings.
- Media tracks, workers, animation frames, observers, listeners and AudioContexts are released when no
  longer needed.

### Errors never crash

Denied permissions, missing devices, a lost network and API errors show in the status bar (dim amber
dot), put the eye in the error or offline state, and add a line to the conversation. Each part of the
UI has its own React error boundary. Type `/fail` or `/offline` to the mock provider to see it.

## How to connect a real AI API

1. **Create one file** in `src/renderer/src/ai/providers/`, for example `myApi.ts`. Every file there
   that exports `provider` is registered automatically. Nothing else needs editing.
2. Implement `AIProvider` from `src/renderer/src/ai/types.ts`:

   | Method                             | Returns                                                                                                                                               |
   | ---------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
   | `sendMessage(history, { signal })` | An async iterable of `{type:'emotion'}`, `{type:'text', delta}` and a final `{type:'done', text, emotion, intensity}`                                 |
   | `transcribe(audio)`                | The text of a recorded utterance (`audio` is a webm/opus `Blob`)                                                                                      |
   | `speak(text)`                      | `{ audio, words, durationMs }`. `audio` is any format `decodeAudioData` plays, or `null` for silent. `words` are the timings that drive the subtitles |
   | `analyzeImage(image, prompt)`      | A text description                                                                                                                                    |
   | `onPush(listener)` (optional)      | Lets the provider speak unprompted: the eye looks at the user, blinks, then speaks                                                                    |
   | `listVoices()` (optional)          | Voices for the Settings menu                                                                                                                          |

3. Make every HTTP call through `ctx.fetch(...)`. It streams through the main process and
   puts the stored key wherever a header says `{{API_KEY}}`. Requests can only go to the base URL set
   in Settings, and only while Network and AI API are on. Throw `ProviderError` with a `kind`
   (`network` makes the eye show offline).
4. Run `npm run dev`, open Settings, choose your provider, set the base URL and model, and paste the
   key. It is stored encrypted. For local development you can set `DOCTOR_API_KEY` in `.env` instead.

`ai/helpers.ts` has `readSSE()` for Server-Sent Event streams, plus `extractEmotionTag()` and
`EMOTION_INSTRUCTION` for asking a model to begin each reply with `[emotion: curious 0.7]`.

A complete example for an API that streams SSE events shaped like `{"delta": "..."}`
(adapt the URL, body and parsing to your API):

```ts
import type { Emotion } from '@shared/types';
import { EMOTION_INSTRUCTION, extractEmotionTag, readSSE } from '../helpers';
import { estimateWordTimings, timingsDuration } from '../text';
import {
  ProviderError,
  type AIProvider,
  type ProviderContext,
  type ProviderDescriptor,
  type StreamEvent,
} from '../types';

function createMyApi(ctx: ProviderContext): AIProvider {
  const url = (path: string) => new URL(path, ctx.settings.baseUrl).toString();
  const headers = { 'Content-Type': 'application/json', Authorization: 'Bearer {{API_KEY}}' };

  return {
    id: 'my-api',
    requiresNetwork: true,

    async *sendMessage(history, { signal }): AsyncIterable<StreamEvent> {
      const res = await ctx.fetch(
        {
          url: url('/v1/chat'),
          method: 'POST',
          headers,
          body: JSON.stringify({
            model: ctx.settings.model,
            stream: true,
            messages: [
              { role: 'system', content: `You are DOCTOR. ${EMOTION_INSTRUCTION}` },
              ...history.map((m) => ({ role: m.role, content: m.content })),
            ],
          }),
        },
        signal,
      );
      if (res.status === 401) throw new ProviderError('The API key was rejected.', 'auth');
      if (!res.ok) throw new ProviderError(`The API answered ${res.status}.`, 'server');

      let raw = '';
      let start = -1; // where the reply starts, after the emotion tag
      let emotion: Emotion = 'neutral';
      let intensity = 0.5;
      let sent = 0;
      for await (const data of readSSE(res.body)) {
        raw += (JSON.parse(data) as { delta?: string }).delta ?? '';
        if (start < 0) {
          const tag = extractEmotionTag(raw);
          // Wait briefly while a tag may still be arriving.
          if (!tag && raw.length < 40 && raw.trimStart().startsWith('[')) continue;
          start = tag ? raw.length - tag.rest.length : 0;
          if (tag) ({ emotion, intensity } = tag);
          yield { type: 'emotion', emotion, intensity };
          sent = start;
        }
        if (raw.length > sent) yield { type: 'text', delta: raw.slice(sent) };
        sent = raw.length;
      }
      yield { type: 'done', text: raw.slice(Math.max(start, 0)), emotion, intensity };
    },

    async transcribe() {
      throw new ProviderError('Speech input is not set up for this API yet.', 'server');
    },

    async speak(text) {
      // Silent speech with estimated timings; return real audio and timings when the API has TTS.
      const words = estimateWordTimings(text);
      return { audio: null, words, durationMs: timingsDuration(words) };
    },

    async analyzeImage() {
      throw new ProviderError('Image input is not set up for this API yet.', 'server');
    },

    dispose() {},
  };
}

export const provider: ProviderDescriptor = {
  id: 'my-api',
  name: 'My API',
  description: 'Streams replies from my own HTTP API.',
  needsApiKey: true,
  needsBaseUrl: true,
  defaultBaseUrl: 'https://api.example.com',
  defaultModel: 'my-model',
  create: createMyApi,
};
```

The emotions DOCTOR understands are `neutral`, `curious`, `interested`, `surprised`, `suspicious`,
`serious`, `focused`, `tired` and `bored` (`src/shared/types.ts`).

## Developer menu

Ctrl/⌘ + Shift + D opens it. It can override the eye's state, emotion, intensity, lid openness, pupil
size and gaze, and it shows the face tracking debug view. It can also trigger a blink, an incoming
(unprompted) message, error and offline states, recovery, and analysis of one camera frame.

## Notes

- The face model is downloaded by `npm install` from Google's MediaPipe model storage and bundled
  with the app. If the download fails, DOCTOR follows the mouse and `npm run assets` retries.
- The app enables Chromium's software WebGL fallback so the shader eye also works without GPU
  acceleration. This is safe because DOCTOR only renders its own local pages.
- Launch on startup applies to the packaged app only.
