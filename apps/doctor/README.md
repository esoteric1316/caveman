# DOCTOR

A quiet desktop assistant with a single watching eye. Electron, React, TypeScript (strict), Vite.

DOCTOR talks through **Google Gemini** or **DeepSeek**, whichever has a key (Gemini first when both
do). Without a key it runs on a built-in offline **mock provider**, so the whole UI also works
without a network. A selected real provider is never replaced by the mock: if it fails, you see its
error. It can also [use the computer](#computer-control), [speak first](#proactive-mode) and
[wake on its name](#wake-word); all three are off until you turn them on. Adding another API is one
new file (see [How to connect a real AI API](#how-to-connect-a-real-ai-api)).

## Quick start

```bash
cd apps/doctor
npm install        # fetches the on-device face, wake word and speech models, creates .env
# put a key in .env:   GEMINI_API_KEY=...   or   DEEPSEEK_API_KEY=sk-...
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
| `npm run assets`                  | Re-fetch the on-device models and the MediaPipe wasm                                                |

Configuration lives in `.env`, which `npm install` creates from `.env.example` and git ignores. No key
is ever hardcoded or committed.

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
    tools/                the AI's computer tools: validation, risk policy, execution
    speech/               on-device wake word and speech to text, in its own process
    watcher.ts            proactive mode: thumbnail comparison and idle time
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
      ai/                         AIProvider contract, MockProvider, registry, helpers,
                                  openaiCompatible.ts (any OpenAI-style chat API), emotion inference,
                                  converse.ts (the tool loop shared by all providers)
      ai/providers/               one file per provider, auto-registered (gemini, deepseek, mock)
      personality/doctor.ts       DOCTOR's persona and system prompt: edit here to change its voice
      tools/                      Tools contract, ToolRunner (permission, confirmation, log),
                                  agent.ts (the tools offered to the model)
      audio/                      Recorder (mic), Ears (open mic), SpeechPlayer (word timing)
      components/                 status bar, chat, input, settings, dev menu, dialogs
      widget/                     the desktop widget
```

## How it works

### One state machine drives everything

`idle → listening → thinking → speaking → idle`, with `error` (and its `offline` variant) reachable from
any state. `transition()` in `state/machine.ts` is pure and unit-tested. Only `AssistantController`
dispatches events into it; the eye, the chat panel and the status bar only read it. UI components
call controller methods and never call the provider.

### The eye

The eye is drawn in two WebGL passes (`eye/shader.ts`), matched to the reference frames. The first
pass draws the scene into a texture at about 60% of the canvas resolution:

- a dark navy background with heavy blue-violet mottling and faint drifting specks
- a blotchy, grainy bluish sclera, darker at the corners and under the upper lid
- an indigo iris with radial fibers, a darker outer ring and a faint violet-red rim
- a black pupil with one sharp highlight and a tiny second one
- a soft dark lid outline and a faint crease

The second pass plays that texture back like worn VHS, every frame:

- smear along each line, line wobble and an occasional 1–2 px vertical hop
- red/cyan channel offsets that fringe edges and highlights by a few pixels
- bloom on bright areas, strongest on the glowing crescent
- dense film grain, regenerated each frame and strongest on the sclera
- chroma noise and rare dropouts
- thin, broken magenta/cyan tracking lines now and then
- glitch slices, faint scanlines and a vignette

The VHS slider in Settings scales the tape effects from a floor; they never turn off. Without
WebGL, a Canvas 2D renderer draws the same eye with no VHS pass.

The eye has six poses (`EYE_POSES` in `eye/expression.ts`), plus a slightly narrowed rest and a
nearly shut error pose:

| Pose          | Lids                                                                    | Used for                               |
| ------------- | ----------------------------------------------------------------------- | -------------------------------------- |
| wide          | fully open, with scratchy vibration arcs on the diagonals               | curious, interested, surprised, woken  |
| normal        | relaxed open                                                            | calm, listening                        |
| narrowed      | lowered about 30%, flat upper lid                                       | suspicious, serious, focused, thinking |
| half-lidded   | lowered about 55%                                                       | tired, bored                           |
| crescent      | straight upper edge over a glowing blue-white bowl, violet haze of iris | smug, amused (cold, pleased)           |
| thin crescent | only a thin glowing lower arc remains                                   | faint amusement                        |

The eye moves pose to pose, like damaged tape. `eye/animator.ts` (plain TypeScript, unit-tested)
**holds** a pose, then **cuts** to the next one. Nothing is interpolated:

- Lids, pupil and gaze change only on an irregular clock of 8–12 steps a second. Grain and tape
  noise run at the display's frame rate.
- Every cut tears a band of the picture, hops the frame and flashes.
- The pupil sits in one of five columns and three rows, holds there briefly, then snaps toward its
  target (the cursor, or your face when the camera is on).
- A blink is four film frames, every 3–7 s, sometimes doubled or torn.
- While DOCTOR replies, the eye alternates between the emotion's pose and a second one, and the lids
  flick with the words. A new emotion tag mid-reply takes effect when that sentence is spoken.

Every color and proportion is in `eye/look.ts`, and the shader is generated from it.

The render loop stops while the window is hidden, adapts its resolution to hold the frame rate,
caps the device pixel ratio, and runs the widget at 30 fps. Reduced motion (the system setting or
Settings) turns off tears, hops, flicker, glances and idle pose changes. Plain cuts and blinks stay.

### Face tracking

When the camera is on, `FaceTracker` opens **one** camera stream. It hands a clone of the video track
(same device) to a Web Worker as a `MediaStreamTrackProcessor` stream, or as throttled
`ImageBitmap`s where that API is missing. The worker runs MediaPipe Face Detector locally at about
18 fps. Tracking never sends a frame anywhere, and the model and wasm load from the app
bundle. (Proactive mode may send one small frame; see [below](#proactive-mode).)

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

DOCTOR is always watching. Whenever the main window is minimized, hidden or closed (to the tray), a
140×90 frameless, transparent, always-on-top widget appears in the corner, showing only the eye. It
hides again when the main window comes back. The widget mirrors the main eye's state and emotion over
IPC, keeps blinking and scanning when idle, and follows the cursor (or your face) with the same tape
movement.

- Drag the widget to move it; its position is saved.
- Click it to open the main window.
- Right-click for Open / Mute microphone / Hide widget / Quit. Hide keeps it away until the main
  window has been shown again.
- "Watch from the corner" in Settings and in the tray menu turns the widget off or on.

### Computer control

Off by default: Settings → Computer control → "Let DOCTOR use this computer". While it is on, the
model gets these tools through function calling:

| Runs without asking                                                                               | Asks every time, showing the exact action               |
| ------------------------------------------------------------------------------------------------- | ------------------------------------------------------- |
| `open_app`, `open_file` (documents), `read_file`, `list_folder`, `take_screenshot`, `system_info` | `write_file`, `edit_file`, `delete_file`, `run_command` |

Reading a likely secret (such as `.env` or an SSH key) also asks. Deleting moves to the trash. A
tool also needs its status-bar switch (System, Files, Screen); if that is off, DOCTOR asks to turn it on.

The model never executes anything itself. Each call is validated and prepared in the main process,
which decides whether it needs your yes and hands out a single-use ticket; only an approved ticket
runs. Every request, approval, denial and result is listed with its time and target under Activity.
What a tool reads (file contents, a screenshot, command output) is sent to the AI provider, and text
in a file or on screen could try to steer the model, so read the confirmations.

### Proactive mode

Off by default: Settings → Proactive mode → "Let DOCTOR speak first". A local loop watches for free:
face arrival, absence and movement (camera on), screen changes (Screen access on), voices nearby and
keyboard idle time. It calls no API. Only when something notable happens does it ask the model once, with a
short note and, if the provider can see, one small picture. The model may decline.

The Talkativeness slider goes from silent to chatty. It decides which events count, the minimum gap
(20 minutes down to 90 seconds) and the hourly limit (2 to 18). Each question is listed under
Activity. After a provider error DOCTOR waits 10 minutes.

### Wake word

Off by default: Settings → Wake word. Say "Doctor" or "Harley" (or "Hey Doctor", which is recognized
more reliably). The eye snaps wide and DOCTOR listens; "Harley, open Steam" in one breath works too.
Detection runs entirely on this computer: a small keyword model listens, and a local speech model
confirms each match. The microphone stays open while this is on. What you say after the wake word is
transcribed by Gemini, or on this computer with DeepSeek and the mock. English only.

"Mute microphone" in the widget menu, or a click on the microphone dot, closes the microphone.

### Tools and permissions

Every action that touches the computer is a `ToolDefinition` that names the permission it needs. All
calls go through `ToolRunner.run()`:

1. The call is logged in the activity log.
2. If the permission is off, a dialog asks to turn it on.
3. Sensitive tools need a confirmation for **every** use.
4. The approval, denial, result or error is logged.

The main process checks the same permissions again. The buttons in the UI use `fs.pickFile`, `screen.capture`
and `system.info`; the model uses the separate tools under [Computer control](#computer-control).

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

A provider error shows its status code and message on the AI dot, in the conversation and in the
console. Click the dot to try again. Denied permissions, missing devices, a lost network and API errors show in the status bar (dim amber
dot), put the eye in the error or offline state, and add a line to the conversation. A missing or
rejected key, an exhausted balance, rate limits and server errors all mark the AI dot. A
missing key shows on the AI dot at startup, before the first message. Each part of the UI has its
own React error boundary. Type `/fail` or `/offline` to the mock provider to see it.

## How to connect a real AI API

### Google Gemini (built in)

Get a key at [aistudio.google.com](https://aistudio.google.com/apikey) and set `GEMINI_API_KEY` in
`apps/doctor/.env`, or paste it in Settings. The default model is `gemini-2.5-flash`, streamed.
Gemini can also see (screenshots, attachments, camera frames) and transcribe speech.

If Gemini or DeepSeek answers that the model no longer exists, DOCTOR looks up the provider's current
models, switches to a similar one and tells you. Set the model in Settings to choose yourself.

### DeepSeek (built in)

1. Get a key at [platform.deepseek.com](https://platform.deepseek.com/api_keys).
2. Put it in `apps/doctor/.env`, which `npm install` creates and git ignores:

   ```bash
   DEEPSEEK_API_KEY=sk-your-key
   ```

   Or open Settings, choose DeepSeek and paste the key. Settings stores it encrypted with the OS
   keychain (Electron `safeStorage`). A stored key wins over `.env`.

3. Run `npm run dev`. With a key present, DOCTOR uses DeepSeek (`https://api.deepseek.com`, model
   `deepseek-chat`, streamed) unless a Gemini key is present too or you pick another provider. `DOCTOR_DEFAULT_PROVIDER`, `DOCTOR_PROVIDER_BASE_URL` and `DOCTOR_PROVIDER_MODEL` in `.env`
   override the choice, the base URL and the model.

The key stays in the main process. The renderer only sends `Authorization: Bearer {{API_KEY}}`, and
the main process fills in the selected provider's key, only for that provider's base URL. DeepSeek is
text only: speech is transcribed on this computer, and image analysis says it is not available. Replies stay silent (no voice
yet); the eye still follows their rhythm.

DOCTOR's personality is the system prompt in `src/renderer/src/personality/doctor.ts`. Edit `PERSONA`
to change how it talks. `buildSystemPrompt()` appends the emotion instruction: the model starts each
reply with `[emotion: smug 0.8]`, and may add a new tag before a later sentence when its mood
shifts. Tags are stripped from the text. If a reply has no tag, `ai/emotion.ts` infers an emotion from
the text.

### Another OpenAI-compatible API (OpenRouter, a local server…)

One entry in `src/shared/providers.ts`:

```ts
openrouter: {
  id: 'openrouter',
  name: 'OpenRouter',
  baseUrl: 'https://openrouter.ai/api/v1',
  model: 'deepseek/deepseek-chat',
},
```

and one file, `src/renderer/src/ai/providers/openrouter.ts`, shaped like `deepseek.ts`:

```ts
import { PROVIDER_PRESETS } from '@shared/providers';
import { buildSystemPrompt } from '../../personality/doctor';
import { createOpenAICompatibleProvider } from '../openaiCompatible';
import type { ProviderDescriptor } from '../types';

const preset = PROVIDER_PRESETS.openrouter;

export const provider: ProviderDescriptor = {
  id: preset.id,
  name: preset.name,
  description: `Streams replies from ${preset.model} through OpenRouter.`,
  needsApiKey: true,
  needsBaseUrl: true,
  defaultBaseUrl: preset.baseUrl,
  defaultModel: preset.model,
  create: (ctx) =>
    createOpenAICompatibleProvider(ctx, {
      id: preset.id,
      label: preset.name,
      systemPrompt: buildSystemPrompt,
    }),
};
```

Its key is read from `OPENROUTER_API_KEY` (the id in capitals plus `_API_KEY`), or from Settings.

### Any other API

1. **Create one file** in `src/renderer/src/ai/providers/`, for example `myApi.ts`. Every file there
   that exports `provider` is registered automatically. Nothing else needs editing.
2. Implement `AIProvider` from `src/renderer/src/ai/types.ts`:

   | Method                             | Returns                                                                                                                                            |
   | ---------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
   | `sendMessage(history, { signal })` | An async iterable of `{type:'emotion'}`, `{type:'text', delta}` and a final `{type:'done', text, emotion, intensity}`                              |
   | `transcribe(audio)`                | The text of a recorded utterance (`audio` is a 16 kHz mono WAV `Blob`)                                                                             |
   | `speak(text)`                      | `{ audio, words, durationMs }`. `audio` is any format `decodeAudioData` plays, or `null` for silent. `words` are the timings the eye's lids follow |
   | `analyzeImage(image, prompt)`      | A text description                                                                                                                                 |
   | `onPush(listener)` (optional)      | Lets the provider speak unprompted: the eye looks at the user, blinks, then speaks                                                                 |
   | `listVoices()` (optional)          | Voices for the Settings menu                                                                                                                       |

3. Make every HTTP call through `ctx.fetch(...)`. It streams through the main process and
   puts the stored key wherever a header says `{{API_KEY}}`. Requests can only go to the base URL set
   in Settings, and only while Network and AI API are on. Throw `ProviderError` with a `kind`
   (`network` makes the eye show offline).
4. Run `npm run dev`, open Settings, choose your provider, set the base URL and model, and paste the
   key. It is stored encrypted. For local development you can set `<ID>_API_KEY` (for example
   `MY_API_API_KEY`) or `DOCTOR_API_KEY` in `.env` instead.

`ai/helpers.ts` has `readSSE()` for Server-Sent Event streams, `EmotionTagParser` for streamed
`[emotion: curious 0.7]` tags, and `EMOTION_INSTRUCTION` for asking a model to write them.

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

The emotions DOCTOR understands are `neutral`, `calm`, `curious`, `interested`, `surprised`,
`suspicious`, `serious`, `focused`, `tired`, `bored`, `amused` and `smug` (`src/shared/types.ts`).

## Developer menu

Ctrl/⌘ + Shift + D opens it. With "override the eye" on, it can set the state, any of the six poses
(wide, normal, narrowed, half-lidded, crescent, thin crescent) and any emotion. Choosing an emotion makes
the eye speak, since emotions show while speaking. It can also set intensity, lid openness, pupil
size and gaze, and it shows the face tracking debug view. Its buttons trigger a blink, a word twitch,
the wake word alert, an incoming (unprompted) message, the error and offline states, recovery, and analysis of one
camera frame.

To see the crescent with the mock provider, say "thanks" or "haha".

## Notes

- The face model is downloaded by `npm install` from Google's MediaPipe model storage and bundled
  with the app. If the download fails, DOCTOR follows the mouse and `npm run assets` retries.
- The app enables Chromium's software WebGL fallback so the shader eye also works without GPU
  acceleration. This is safe because DOCTOR only renders its own local pages.
- The wake word and speech models (sherpa-onnx, about 50 MB) are downloaded by `npm install` with
  checksums and are not committed. `DOCTOR_SKIP_SPEECH_MODELS=1` skips them; the wake word is then
  unavailable. `npm run assets` retries.
- Launch on startup applies to the packaged app only.
