import { afterWakeWord } from '@shared/wakeWords';
import type { DoctorBridge } from '@shared/ipc';
import type {
  FaceSample,
  PermissionKey,
  PickedFile,
  ScreenCapture,
  Settings,
  SharedEyeState,
} from '@shared/types';
import { findProvider, unavailableProvider } from '../ai/registry';
import { secureFetch } from '../ai/secureFetch';
import { SentenceBuffer, estimateWordTimings, timingsDuration } from '../ai/text';
import {
  ProviderError,
  isAbortError,
  type AIProvider,
  type Attachment,
  type ChatMessage,
  type PushMessage,
  type SpeechResult,
} from '../ai/types';
import { EARS_RATE, Ears, Endpointer, VoiceActivity, decodeTo16k, encodeWav } from '../audio/Ears';
import { Recorder } from '../audio/Recorder';
import { SpeechPlayer } from '../audio/SpeechPlayer';
import { dataUrlToBlob, grabFrame, shrinkImage } from '../lib/image';
import { FaceTracker } from '../tracking/FaceTracker';
import { createAgentToolset } from '../tools/agent';
import { BUILTIN_TOOLS } from '../tools/builtin';
import { PERMISSION_LABEL, ToolRunner } from '../tools/ToolRunner';
import type { ToolResult, ToolSource } from '../tools/types';
import type { ErrorReason } from './machine';
import {
  Observer,
  ProactiveGate,
  parseProactiveReply,
  proactivePrompt,
  type ProactiveEvent,
} from './proactive';
import {
  addMessage,
  declineAllConfirms,
  dispatch,
  eyeExpression,
  logActivity,
  newId,
  patchMessage,
  reducedMotion,
  requestConfirm,
  setDevice,
  useApp,
} from './store';

const PERSISTED: ReadonlySet<PermissionKey> = new Set([
  'screen',
  'filesystem',
  'network',
  'system',
  'ai',
]);
const AUTO_RECOVER_MS = 6000;
const ATTEND_MS = 900;
/** How often proactive mode compares thumbnails of the screen. */
const WATCH_MS = 3000;
/** Audio kept from just before the wake word was recognized (100 ms blocks). */
const PREROLL_BLOCKS = 20;

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(new ProviderError('Aborted', 'aborted'));
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(new ProviderError('Aborted', 'aborted'));
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

function joinBlocks(blocks: readonly Float32Array[]): Float32Array {
  const out = new Float32Array(blocks.reduce((n, b) => n + b.length, 0));
  let at = 0;
  for (const b of blocks) {
    out.set(b, at);
    at += b.length;
  }
  return out;
}

/**
 * The only place that talks to the AI provider, the microphone, the camera and
 * tools. UI components call these methods; visuals follow the store.
 */
export class AssistantController {
  private provider: AIProvider;
  private providerKey = '';
  private turnAbort: AbortController | null = null;
  private turnId = 0;
  private readonly speech = new SpeechPlayer();
  private readonly recorder = new Recorder();
  private tracker: FaceTracker | null = null;
  readonly tools: ToolRunner;
  private readonly pushQueue: PushMessage[] = [];
  private readonly disposers: Array<() => void> = [];
  private unsubscribePush: (() => void) | null = null;
  private recoverTimer: number | null = null;
  private visible = { main: true, widget: false };
  private lastShared = '';
  private disposed = false;

  private readonly ears = new Ears(
    (samples) => this.onEars(samples),
    (reason) => this.onEarsLost(reason),
  );
  private earsMuted = false;
  private earsError = '';
  private wakeReady = false;
  private earsSync: Promise<void> = Promise.resolve();
  private voice = new VoiceActivity();
  private endpointer = new Endpointer();
  private readonly preroll: Float32Array[] = [];
  private utterance: Float32Array[] = [];
  private wokeBy = '';

  private observer = new Observer();
  private readonly gate = new ProactiveGate();
  private watchTimer: number | null = null;
  private considering: AbortController | null = null;

  constructor(private readonly bridge: DoctorBridge) {
    this.provider = findProvider('mock').create(this.providerContext(useApp.getState().settings));
    this.tools = new ToolRunner({
      isGranted: (p) => this.isGranted(p),
      grant: (p) => this.setPermission(p, true),
      confirm: requestConfirm,
      log: logActivity,
      context: { bridge },
    });
    for (const tool of BUILTIN_TOOLS) this.tools.register(tool);
  }

  async init(): Promise<void> {
    const media = window.matchMedia('(prefers-reduced-motion: reduce)');
    const onMedia = (): void => useApp.setState({ systemReducedMotion: media.matches });
    onMedia();
    media.addEventListener('change', onMedia);
    this.disposers.push(() => media.removeEventListener('change', onMedia));

    const onOnline = (): void => this.onNetworkChange(true);
    const onOffline = (): void => this.onNetworkChange(false);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    this.disposers.push(() => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    });

    const onHidden = (): void => {
      // Without Electron visibility events, fall back to the document's own.
      if (this.bridge.platform === 'browser')
        this.applyVisibility({ main: !document.hidden, widget: false });
    };
    document.addEventListener('visibilitychange', onHidden);
    this.disposers.push(() => document.removeEventListener('visibilitychange', onHidden));

    this.disposers.push(
      this.bridge.on('settings:changed', (s) => this.applySettings(s)),
      this.bridge.on('app:visibility', (v) => this.applyVisibility(v)),
      this.bridge.on('widget:menu', (action) => {
        if (action === 'toggle-mute') void this.toggleMute();
      }),
      this.bridge.on('speech:wake', ({ word }) => this.onWake(word)),
      useApp.subscribe(() => this.shareEyeState()),
    );

    try {
      this.applySettings(await this.bridge.invoke('settings:get'));
    } catch (error) {
      console.error('[doctor] settings could not be loaded', error);
      useApp.setState({ settingsLoaded: true });
    }
    this.onNetworkChange(navigator.onLine);
    this.bridge.send('mic:state', { muted: true });
  }

  dispose(): void {
    this.disposed = true;
    this.interrupt();
    this.ears.stop();
    if (this.watchTimer !== null) clearInterval(this.watchTimer);
    void this.bridge.invoke('speech:stop').catch(() => undefined);
    this.recorder.cancel();
    this.speech.dispose();
    this.stopCamera();
    this.unsubscribePush?.();
    this.provider.dispose();
    for (const d of this.disposers.splice(0)) d();
    if (this.recoverTimer !== null) clearTimeout(this.recoverTimer);
    declineAllConfirms();
  }

  // ---- Settings & provider ---------------------------------------------

  private applySettings(settings: Settings): void {
    const prev = useApp.getState().settings;
    useApp.setState({ settings, settingsLoaded: true });
    const p = settings.permissions;
    setDevice(
      'screen',
      p.screen ? 'on' : 'off',
      p.screen ? 'Screen capture allowed' : 'Screen access off',
    );
    setDevice(
      'filesystem',
      p.filesystem ? 'on' : 'off',
      p.filesystem ? 'File access allowed' : 'File access off',
    );
    setDevice(
      'system',
      p.system ? 'on' : 'off',
      p.system ? 'System access on' : 'System access off',
    );
    if (!p.ai) setDevice('ai', 'off', 'AI API off');
    else if (useApp.getState().devices.ai.status === 'off') setDevice('ai', 'on', 'AI ready');
    this.onNetworkChange(navigator.onLine);
    this.syncSenses();

    const key = JSON.stringify(settings.provider);
    if (key !== this.providerKey) this.switchProvider(settings);
    if (prev.faceTracking !== settings.faceTracking)
      this.tracker?.setDetection(settings.faceTracking);
    if (!settings.faceTracking) useApp.setState({ faceTrackingActive: false });

    const s = useApp.getState();
    if (
      s.machine.status === 'error' &&
      s.machine.error?.reason === 'offline' &&
      p.ai &&
      (p.network || !this.provider.requiresNetwork)
    ) {
      dispatch({ type: 'RECOVER' });
    }
  }

  private providerContext(
    settings: Settings,
  ): Parameters<ReturnType<typeof findProvider>['create']>[0] {
    return {
      settings: settings.provider,
      voice: settings.voice,
      fetch: (request, signal) => secureFetch(request, signal),
      notice: (message) => {
        console.warn('[doctor]', message);
        logActivity({ kind: 'info', tool: 'ai.model', source: 'system', detail: message });
        this.notice(message);
      },
    };
  }

  private switchProvider(settings: Settings): void {
    this.interrupt();
    this.unsubscribePush?.();
    this.unsubscribePush = null;
    this.provider.dispose();
    const descriptor = findProvider(settings.provider.id);
    try {
      this.provider = descriptor.create(this.providerContext(settings));
      if (settings.permissions.ai) setDevice('ai', 'on', this.readyDetail(settings));
      if (descriptor.needsApiKey) void this.checkApiKey(descriptor.id, descriptor.name);
      if (descriptor.id === 'mock') this.explainMock(settings);
    } catch (error) {
      // Never fall back to mock replies: every request now reports the real reason.
      const message = `${descriptor.name} failed to start: ${(error as Error).message}`;
      console.error('[doctor]', message, error);
      this.provider = unavailableProvider(descriptor.id, message);
      setDevice('ai', 'error', message);
    }
    this.providerKey = JSON.stringify(settings.provider);
    this.unsubscribePush = this.provider.onPush?.((m) => this.onPush(m)) ?? null;
  }

  private readyDetail(settings: Settings): string {
    const { name, id } = findProvider(settings.provider.id);
    return id === 'mock' ? 'Mock: canned replies, no real AI' : `${name} ready`;
  }

  /** Canned replies must never pass for real ones. */
  private explainMock(settings: Settings): void {
    this.notice(
      settings.providerChosen
        ? 'The mock provider is selected, so DOCTOR answers with canned lines. Choose Gemini or DeepSeek in Settings for real replies.'
        : 'No API key was found, so DOCTOR answers with canned lines. Put GEMINI_API_KEY or DEEPSEEK_API_KEY in .env and restart, or choose a provider in Settings and paste a key.',
    );
  }

  /** Shows a missing key on the AI status dot before the first message fails. */
  async checkApiKey(providerId: string, name: string): Promise<void> {
    try {
      const status = await this.bridge.invoke('secrets:status', providerId);
      if (useApp.getState().settings.provider.id !== providerId) return;
      if (!status.hasKey) {
        setDevice(
          'ai',
          'error',
          `No ${name} API key. Put ${status.envVar} in .env or add it in Settings.`,
        );
      } else if (useApp.getState().settings.permissions.ai) {
        setDevice(
          'ai',
          'on',
          `${name} ready${status.fromEnv ? ` (key from ${status.envVar})` : ''}`,
        );
      }
    } catch {
      /* status unavailable: the first request reports it */
    }
  }

  get providerInstance(): AIProvider {
    return this.provider;
  }

  async updateSettings(patch: Partial<Settings>): Promise<void> {
    try {
      this.applySettings(await this.bridge.invoke('settings:update', patch));
    } catch (error) {
      this.notice(`Settings could not be saved: ${(error as Error).message}`, true);
    }
  }

  // ---- Permissions & status bar -----------------------------------------

  isGranted(key: PermissionKey): boolean {
    const s = useApp.getState();
    if (key === 'camera') return s.cameraStream !== null;
    if (key === 'microphone') return s.recording !== null;
    return s.settings.permissions[key];
  }

  async setPermission(key: PermissionKey, on: boolean): Promise<void> {
    if (key === 'camera') return on ? this.startCamera() : this.stopCamera();
    if (key === 'microphone') return on ? this.unmute() : this.mute();
    if (!PERSISTED.has(key)) return;
    await this.updateSettings({
      permissions: { ...useApp.getState().settings.permissions, [key]: on },
    });
    logActivity({
      kind: 'info',
      tool: `permission.${key}`,
      source: 'user',
      detail: `${PERMISSION_LABEL[key]} access turned ${on ? 'on' : 'off'}`,
    });
  }

  async togglePermission(key: PermissionKey): Promise<void> {
    const { status } = useApp.getState().devices[key];
    // Clicking a device in error tries it again; it does not switch it off.
    if (status === 'error' && this.isGranted(key)) return this.retryDevice(key);
    await this.setPermission(key, status !== 'on');
  }

  private async retryDevice(key: PermissionKey): Promise<void> {
    const { settings, machine } = useApp.getState();
    if (key === 'network') return this.onNetworkChange(navigator.onLine);
    if (key === 'ai') {
      if (machine.status === 'error') this.recover();
      setDevice('ai', 'on', this.readyDetail(settings));
      const { needsApiKey, id, name } = findProvider(settings.provider.id);
      if (needsApiKey) await this.checkApiKey(id, name);
      return;
    }
    setDevice(
      key,
      'on',
      `${PERMISSION_LABEL[key]} access on`.replace(/^./, (c) => c.toUpperCase()),
    );
  }

  private onNetworkChange(online: boolean): void {
    const s = useApp.getState();
    if (!s.settings.permissions.network) setDevice('network', 'off', 'Network access off');
    else if (!online) setDevice('network', 'error', 'Offline');
    else setDevice('network', 'on', 'Online');

    if (!online && this.provider.requiresNetwork) {
      this.fail('offline', 'The network is unavailable.', null);
    } else if (online && s.machine.status === 'error' && s.machine.error?.reason === 'offline') {
      dispatch({ type: 'RECOVER' });
    }
  }

  // ---- Conversation -------------------------------------------------------

  /** Stops the current turn: request and speech. */
  interrupt(): void {
    this.turnId++;
    this.turnAbort?.abort();
    this.turnAbort = null;
    this.speech.stop();
    this.considering?.abort();
    this.considering = null;
    useApp.setState({ attending: false });
  }

  cancel(): void {
    this.interrupt();
    if (this.recorder.active) void this.stopRecording(false);
    dispatch({ type: 'CANCEL' });
  }

  async sendText(text: string): Promise<void> {
    const content = text.trim();
    const attachments = useApp.getState().attachments;
    if (!content && attachments.length === 0) return;
    useApp.setState({ attachments: [] });
    addMessage({
      role: 'user',
      origin: 'user',
      content,
      attachments: attachments.length ? attachments : undefined,
    });
    await this.runTurn();
  }

  private historyForProvider(): ChatMessage[] {
    return useApp.getState().messages.filter((m) => m.origin !== 'notice' && !m.error);
  }

  private canReachProvider():
    { ok: true } | { ok: false; reason: ErrorReason; message: string; device: PermissionKey } {
    const p = useApp.getState().settings.permissions;
    if (!p.ai)
      return {
        ok: false,
        reason: 'offline',
        message: 'AI API access is off. Turn it on in the status bar.',
        device: 'ai',
      };
    if (this.provider.requiresNetwork && !p.network) {
      return { ok: false, reason: 'offline', message: 'Network access is off.', device: 'network' };
    }
    if (this.provider.requiresNetwork && !navigator.onLine) {
      return {
        ok: false,
        reason: 'offline',
        message: 'The network is unavailable.',
        device: 'network',
      };
    }
    return { ok: true };
  }

  private async runTurn(): Promise<void> {
    this.interrupt();
    const id = this.turnId;
    const abort = new AbortController();
    this.turnAbort = abort;
    const { signal } = abort;
    this.clearRecoverTimer();
    dispatch({ type: 'SUBMIT' });

    const reach = this.canReachProvider();
    if (!reach.ok) {
      this.fail(reach.reason, reach.message, reach.device);
      return;
    }

    const sentences = new SentenceBuffer();
    let assistantId: string | null = null;
    let chain: Promise<void> = Promise.resolve();
    let queued = 0;
    const enqueue = (sentence: string): void => {
      queued++;
      chain = chain.then(() => this.speakSentence(sentence, signal, id));
    };
    // The eye changes mood when the sentence that carries the change is spoken,
    // not when the text streams in ahead of the speech.
    const moodAt = (emotion: ChatMessage['emotion'], intensity: number): void => {
      if (queued === 0) this.setEmotion(emotion, intensity);
      else
        chain = chain.then(() => {
          if (!signal.aborted && id === this.turnId) this.setEmotion(emotion, intensity);
        });
    };
    const appendText = (delta: string): void => {
      if (!delta) return;
      if (!assistantId) {
        const s = useApp.getState();
        assistantId = addMessage({
          role: 'assistant',
          origin: 'reply',
          content: '',
          emotion: s.emotion,
          intensity: s.intensity,
        });
      }
      const target = assistantId;
      patchMessage(target, (m) => ({ content: m.content + delta }));
      for (const sentence of sentences.push(delta)) enqueue(sentence);
    };

    try {
      for await (const event of this.provider.sendMessage(this.historyForProvider(), {
        signal,
        tools: this.agentTools(signal),
      })) {
        if (signal.aborted || id !== this.turnId) return;
        if (event.type === 'text') {
          appendText(event.delta);
        } else if (event.type === 'emotion') {
          moodAt(event.emotion, event.intensity);
        } else {
          if (!assistantId) appendText(event.text);
          moodAt(event.emotion, event.intensity);
          if (assistantId)
            patchMessage(assistantId, { emotion: event.emotion, intensity: event.intensity });
        }
      }
      const rest = sentences.flush();
      if (rest) enqueue(rest);
      await chain;
      if (signal.aborted || id !== this.turnId) return;
      if (useApp.getState().settings.permissions.ai)
        setDevice('ai', 'on', this.readyDetail(useApp.getState().settings));
      dispatch({ type: 'SPEAK_END' });
    } catch (error) {
      if (isAbortError(error) || id !== this.turnId) return;
      this.failProvider(error);
    } finally {
      if (this.turnAbort === abort) this.turnAbort = null;
      if (id === this.turnId) this.drainPush();
    }
  }

  /** The tools for one turn, or none while computer control is off. */
  private agentTools(signal: AbortSignal): ReturnType<typeof createAgentToolset> | undefined {
    if (!useApp.getState().settings.computerControl) return undefined;
    return createAgentToolset(
      {
        bridge: this.bridge,
        isGranted: (p) => this.isGranted(p),
        grant: (p) => this.setPermission(p, true),
        confirm: (request, s) => {
          // The dialog lives in the main window, so it has to be visible.
          if (!this.visible.main) void this.bridge.invoke('window:showMain');
          return requestConfirm(request, s);
        },
        log: logActivity,
      },
      signal,
    );
  }

  /** Shows a provider failure exactly as it happened: AI dot, chat, console and eye. */
  private failProvider(error: unknown, prefix = ''): void {
    const err =
      error instanceof ProviderError
        ? error
        : new ProviderError((error as Error)?.message || 'Unknown error');
    const message = prefix + err.message;
    console.error(`[doctor] ${this.provider.id} failed (${err.status ?? err.kind}): ${message}`);
    // Every provider failure shows on the AI dot; an unreachable network also on its own.
    setDevice('ai', 'error', message);
    const offline = err.kind === 'network';
    this.fail(offline ? 'offline' : 'error', message, offline ? 'network' : 'ai');
  }

  /** Speaks one sentence; the eye follows its words. Never rejects. */
  private async speakSentence(sentence: string, signal: AbortSignal, id: number): Promise<void> {
    if (signal.aborted || id !== this.turnId) return;
    let speech: SpeechResult;
    try {
      speech = await this.provider.speak(sentence, {
        voice: useApp.getState().settings.voice,
        signal,
      });
    } catch (error) {
      if (isAbortError(error) || signal.aborted) return;
      console.warn('[doctor] speech failed, using estimated timings', error);
      const words = estimateWordTimings(sentence);
      speech = { audio: null, words, durationMs: timingsDuration(words) };
    }
    if (signal.aborted || id !== this.turnId) return;
    if (speech.words.length === 0) {
      const words = estimateWordTimings(sentence);
      speech = {
        ...speech,
        words,
        durationMs: Math.max(speech.durationMs, timingsDuration(words)),
      };
    }
    dispatch({ type: 'SPEAK_START' });
    useApp.setState({ attending: false });
    const words = speech.words;
    await this.speech.play(
      speech,
      {
        onWord: (index) => {
          useApp.setState((s) => ({
            wordToken: s.wordToken + 1,
            stressToken: words[index]?.stress ? s.stressToken + 1 : s.stressToken,
          }));
        },
      },
      signal,
    );
  }

  private setEmotion(emotion: ChatMessage['emotion'], intensity: number): void {
    if (!emotion) return;
    const i = Number.isFinite(intensity) ? Math.min(1, Math.max(0, intensity)) : 0.5;
    useApp.setState({ emotion, intensity: i });
  }

  // ---- Unprompted messages ------------------------------------------------

  private onPush(message: PushMessage): void {
    if (this.disposed) return;
    this.pushQueue.push(message);
    this.drainPush();
  }

  private drainPush(): void {
    const s = useApp.getState();
    const busy =
      s.machine.status === 'thinking' ||
      s.machine.status === 'speaking' ||
      s.recording !== null ||
      this.turnAbort !== null;
    if (busy || this.pushQueue.length === 0) return;
    const next = this.pushQueue.shift()!;
    void this.deliverPush(next);
  }

  /** The eye turns to the user and blinks, then speaks the message. */
  private async deliverPush(message: PushMessage): Promise<void> {
    this.interrupt();
    const id = this.turnId;
    const abort = new AbortController();
    this.turnAbort = abort;
    try {
      dispatch({ type: 'ATTEND' });
      this.setEmotion(message.emotion, message.intensity);
      useApp.setState((s) => ({ attending: true, blinkToken: s.blinkToken + 1 }));
      await sleep(ATTEND_MS, abort.signal);
      addMessage({
        role: 'assistant',
        origin: 'push',
        content: message.text,
        emotion: message.emotion,
        intensity: message.intensity,
      });
      const sentences = new SentenceBuffer();
      const parts = [...sentences.push(`${message.text} `)];
      const rest = sentences.flush();
      if (rest) parts.push(rest);
      for (const part of parts) await this.speakSentence(part, abort.signal, id);
      if (abort.signal.aborted || id !== this.turnId) return;
      dispatch({ type: 'SPEAK_END' });
    } catch (error) {
      if (!isAbortError(error)) console.error('[doctor] push message failed', error);
    } finally {
      if (this.turnAbort === abort) this.turnAbort = null;
      useApp.setState({ attending: false });
      if (id === this.turnId) {
        if (useApp.getState().machine.status === 'listening') dispatch({ type: 'LISTEN_END' });
        this.drainPush();
      }
    }
  }

  /** Dev menu: asks the provider to push a message, if it can. */
  simulatePush(): void {
    const p = this.provider as AIProvider & { simulatePush?: () => void };
    if (p.simulatePush) p.simulatePush();
    else
      this.onPush({
        text: 'This provider cannot push messages yet, so this one is simulated.',
        emotion: 'curious',
        intensity: 0.5,
      });
  }

  // ---- Errors ------------------------------------------------------------

  fail(reason: ErrorReason, message: string, device: PermissionKey | null): void {
    if (device) setDevice(device, 'error', message);
    this.interrupt();
    dispatch({ type: 'FAIL', reason, message });
    this.notice(message, true);
    this.clearRecoverTimer();
    if (reason === 'error') {
      this.recoverTimer = window.setTimeout(() => {
        this.recoverTimer = null;
        if (useApp.getState().machine.status === 'error') dispatch({ type: 'RECOVER' });
      }, AUTO_RECOVER_MS);
    }
  }

  recover(): void {
    this.clearRecoverTimer();
    dispatch({ type: 'RECOVER' });
  }

  private clearRecoverTimer(): void {
    if (this.recoverTimer !== null) clearTimeout(this.recoverTimer);
    this.recoverTimer = null;
  }

  private notice(content: string, error = false): void {
    addMessage({ role: 'system', origin: 'notice', content, error });
  }

  // ---- Microphone ----------------------------------------------------------

  async toggleMic(): Promise<void> {
    if (this.recorder.active || useApp.getState().recording) await this.stopRecording(true);
    else await this.startRecording('toggle');
  }

  /** Stops everything that listens, including the wake word, until unmuted. */
  private async mute(): Promise<void> {
    this.earsMuted = true;
    if (useApp.getState().recording) await this.stopRecording(true);
    this.syncSenses();
    this.showMicState();
  }

  private async unmute(): Promise<void> {
    this.earsMuted = false;
    this.earsError = '';
    if (this.wantsEars()) this.syncSenses();
    else await this.startRecording('toggle');
  }

  private toggleMute(): Promise<void> {
    return this.ears.active || useApp.getState().recording ? this.mute() : this.unmute();
  }

  /** The microphone dot and the widget menu show whenever the microphone is open. */
  private showMicState(): void {
    const { recording, settings } = useApp.getState();
    const open = recording !== null || this.ears.active;
    this.bridge.send('mic:state', { muted: !open });
    if (recording) {
      const label = { ptt: 'Push-to-talk', toggle: 'Listening', wake: 'Listening' }[recording];
      setDevice('microphone', 'on', label);
    } else if (this.earsError) setDevice('microphone', 'error', this.earsError);
    else if (this.ears.active) {
      const parts = [
        ...(settings.wakeWord && this.wakeReady ? ['waiting for "Doctor" or "Harley"'] : []),
        ...(this.wantsSound() ? ['noticing voices'] : []),
      ];
      setDevice('microphone', 'on', `Open on this device: ${parts.join(', ') || 'starting'}`);
    } else setDevice('microphone', 'off', 'Microphone off');
  }

  async startRecording(mode: 'toggle' | 'ptt'): Promise<void> {
    if (this.recorder.active || useApp.getState().recording) return;
    this.interrupt(); // barge-in: DOCTOR stops talking when you start
    useApp.setState({ recording: mode });
    this.showMicState();
    try {
      await this.recorder.start();
    } catch (error) {
      useApp.setState({ recording: null });
      const message = (error as Error).message;
      this.showMicState();
      setDevice('microphone', 'error', message);
      this.fail('error', message, null);
      return;
    }
    if (!useApp.getState().recording) {
      // Released before the device opened.
      this.recorder.cancel();
      this.showMicState();
      return;
    }
    dispatch({ type: 'LISTEN_START' });
  }

  async stopRecording(send: boolean): Promise<void> {
    const { recording } = useApp.getState();
    if (!recording && !this.recorder.active) return;
    useApp.setState({ recording: null });
    let samples: Float32Array;
    try {
      if (recording === 'wake') samples = joinBlocks(this.utterance);
      else {
        const blob = await this.recorder.stop();
        samples = send && blob.size > 0 ? await decodeTo16k(blob) : new Float32Array();
      }
    } catch (error) {
      console.warn('[doctor] recording could not be decoded', error);
      samples = new Float32Array();
    }
    this.utterance = [];
    this.showMicState();
    if (useApp.getState().recording) return; // a new recording started meanwhile
    // Less than 0.2 s is a stray click.
    if (!send || samples.length < EARS_RATE / 5) {
      dispatch({ type: 'LISTEN_END' });
      return;
    }
    this.interrupt();
    const id = this.turnId;
    const abort = new AbortController();
    this.turnAbort = abort;
    dispatch({ type: 'SUBMIT' });
    let text: string;
    try {
      text = (await this.transcribe(samples, abort.signal)).trim();
      if (recording === 'wake') text = afterWakeWord(this.wokeBy, text);
    } catch (error) {
      if (this.turnAbort === abort) this.turnAbort = null;
      if (isAbortError(error) || id !== this.turnId) return;
      this.failProvider(error, 'Transcription failed: ');
      return;
    }
    if (this.turnAbort === abort) this.turnAbort = null;
    if (id !== this.turnId) return;
    if (!text) {
      dispatch({ type: 'CANCEL' });
      this.notice('I did not catch that.');
      return;
    }
    addMessage({ role: 'user', origin: 'voice', content: text });
    await this.runTurn();
  }

  /** Speech to text: the provider when it can, otherwise the engine on this device. */
  private async transcribe(samples: Float32Array, signal: AbortSignal): Promise<string> {
    const { provider } = this;
    if (provider.id !== 'mock' && provider.capabilities?.transcribe !== false) {
      const reach = this.canReachProvider();
      if (!reach.ok) throw new ProviderError(reach.message, 'network');
      return provider.transcribe(encodeWav(samples), { signal });
    }
    const local = await this.bridge.invoke('speech:transcribe', samples);
    if (local.ok) return local.value;
    if (provider.id === 'mock') return provider.transcribe(encodeWav(samples), { signal });
    throw new ProviderError(local.error, 'config');
  }

  // ---- Wake word & proactive senses ----------------------------------------

  private wantsSound(): boolean {
    const { autonomy } = useApp.getState().settings;
    return autonomy.enabled && autonomy.watchSound && autonomy.talkativeness > 0;
  }

  private wantsEars(): boolean {
    return useApp.getState().settings.wakeWord || this.wantsSound();
  }

  /** Starts or stops the open microphone and the watcher to match the settings. */
  private syncSenses(): void {
    const { autonomy } = useApp.getState().settings;
    const watch = autonomy.enabled && autonomy.talkativeness > 0 && !this.disposed;
    if (watch && this.watchTimer === null) {
      this.observer = new Observer();
      this.watchTimer = window.setInterval(() => void this.watch(), WATCH_MS);
    } else if (!watch && this.watchTimer !== null) {
      clearInterval(this.watchTimer);
      this.watchTimer = null;
      this.considering?.abort();
    }
    // One change at a time: opening a microphone takes a moment.
    this.earsSync = this.earsSync.then(() => this.syncEars()).catch(() => undefined);
  }

  private async syncEars(): Promise<void> {
    const { wakeWord } = useApp.getState().settings;
    const want = this.wantsEars() && !this.earsMuted && !this.disposed;
    if (!want || !wakeWord) {
      if (this.wakeReady) void this.bridge.invoke('speech:stop').catch(() => undefined);
      this.wakeReady = false;
    }
    if (!want) {
      this.earsError = '';
      if (this.ears.active) {
        this.ears.stop();
        this.showMicState();
      }
      return;
    }
    const before = this.earsError;
    if (!this.ears.active && !before) {
      try {
        await this.ears.start();
        this.voice = new VoiceActivity();
      } catch (error) {
        this.earsError = (error as Error).message;
      }
    }
    if (wakeWord && !this.wakeReady && this.ears.active) {
      const started = await this.bridge.invoke('speech:start');
      if (started.ok) this.wakeReady = true;
      else {
        console.error('[doctor] wake word unavailable:', started.error);
        this.notice(`The wake word is not available: ${started.error}`, true);
      }
    }
    this.showMicState();
  }

  private onEarsLost(reason: string): void {
    this.earsError = reason;
    if (useApp.getState().recording === 'wake') void this.stopRecording(true);
    this.showMicState();
  }

  /** 100 ms of microphone audio. Stays on this device unless DOCTOR was called. */
  private onEars(samples: Float32Array): void {
    const voice = this.voice.push(samples);
    const { recording, machine } = useApp.getState();
    if (recording === 'wake') {
      this.utterance.push(samples);
      const verdict = this.endpointer.push(voice);
      if (verdict === 'check') void this.checkOneBreath();
      else if (verdict !== 'continue') void this.stopRecording(verdict === 'done');
      return;
    }
    this.preroll.push(samples);
    if (this.preroll.length > PREROLL_BLOCKS) this.preroll.shift();
    if (recording) return;
    if (this.wakeReady) this.bridge.send('speech:audio', samples);
    if (this.wantsSound() && machine.status === 'idle') {
      const event = this.observer.sound(voice);
      if (event) void this.consider(event);
    }
  }

  /** "Harley, open Steam" in one breath: the command is over before listening began. */
  private async checkOneBreath(): Promise<void> {
    const { utterance } = this;
    const heard = await this.bridge.invoke('speech:transcribe', joinBlocks(utterance));
    if (this.utterance !== utterance || useApp.getState().recording !== 'wake') return;
    if (heard.ok && afterWakeWord(this.wokeBy, heard.value).length > 2)
      void this.stopRecording(true);
  }

  /** "Doctor" or "Harley" was heard: snap to attention and listen. */
  private onWake(word: string): void {
    if (useApp.getState().recording || !this.ears.active) return;
    logActivity({ kind: 'info', tool: 'wake word', source: 'system', detail: `Heard "${word}"` });
    this.interrupt();
    if (!this.visible.main) void this.bridge.invoke('window:showMain');
    this.endpointer = new Endpointer();
    this.utterance = this.preroll.splice(0);
    this.wokeBy = word;
    useApp.setState((s) => ({ recording: 'wake', alertToken: s.alertToken + 1 }));
    dispatch({ type: 'LISTEN_START' });
    this.showMicState();
  }

  private async watch(): Promise<void> {
    try {
      const sample = await this.bridge.invoke('watch:sample');
      if (!sample.ok) return;
      const event = this.observer.watch(sample.value);
      if (event) await this.consider(event);
    } catch (error) {
      console.warn('[doctor] watcher failed', error);
    }
  }

  /** Something notable happened: perhaps ask the model whether to say something. */
  private async consider(event: ProactiveEvent): Promise<void> {
    const s = useApp.getState();
    const { autonomy } = s.settings;
    if (!autonomy.enabled || this.disposed || this.considering || this.turnAbort) return;
    if (s.machine.status !== 'idle' || s.recording || s.confirms.length > 0) return;
    if (!this.canReachProvider().ok) return;
    if (!this.gate.allow(event, autonomy.talkativeness, Date.now())) return;
    this.gate.spend(Date.now());

    const abort = new AbortController();
    this.considering = abort;
    const log = (detail: string): void =>
      logActivity({ kind: 'info', tool: 'proactive', source: 'system', detail });
    try {
      if (this.provider.id === 'mock') {
        log(`${event.what} The mock provider answers with a canned line.`);
        this.simulatePush();
        return;
      }
      const image = this.provider.capabilities?.vision ? await this.eventFrame(event) : null;
      if (abort.signal.aborted) return;
      log(
        `${event.what} Asked ${findProvider(this.provider.id).name} whether to speak` +
          (image ? `, with one small ${event.frame} picture.` : '.'),
      );
      const note: ChatMessage = {
        id: newId(),
        role: 'user',
        origin: 'user',
        content: proactivePrompt(
          { ...event, frame: image ? event.frame : null },
          autonomy.talkativeness,
          new Date(),
        ),
        createdAt: Date.now(),
        attachments: image
          ? [
              {
                id: newId('f'),
                kind: 'image',
                name: `${event.frame} frame`,
                mime: 'image/jpeg',
                data: image,
                size: image.length,
              },
            ]
          : undefined,
      };
      // Text only, and just enough history to avoid repeating itself.
      const history = this.historyForProvider()
        .slice(-8)
        .map((m) => ({ ...m, attachments: undefined }));
      for await (const e of this.provider.sendMessage([...history, note], {
        signal: abort.signal,
      })) {
        if (abort.signal.aborted) return;
        if (e.type !== 'done') continue;
        const text = parseProactiveReply(e.text);
        if (!text) return log('DOCTOR chose to stay quiet.');
        this.onPush({ text, emotion: e.emotion, intensity: e.intensity });
      }
    } catch (error) {
      if (isAbortError(error)) return;
      const message = (error as Error).message;
      console.error('[doctor] proactive question failed:', message);
      log(`Failed: ${message} Trying again in 10 minutes at the earliest.`);
      setDevice('ai', 'error', message);
      this.gate.backOff(Date.now());
    } finally {
      if (this.considering === abort) this.considering = null;
    }
  }

  /** The one small picture that goes with an event, or null. */
  private async eventFrame(event: ProactiveEvent): Promise<string | null> {
    try {
      if (event.frame === 'camera') {
        const { cameraStream } = useApp.getState();
        return cameraStream ? await grabFrame(cameraStream, 512) : null;
      }
      if (event.frame === 'screen') {
        const shot = await this.bridge.invoke('screen:capture');
        return shot.ok ? await shrinkImage(shot.value.dataUrl, 768) : null;
      }
    } catch (error) {
      console.warn('[doctor] no picture for the event', error);
    }
    return null;
  }

  // ---- Camera & face tracking ---------------------------------------------

  async startCamera(): Promise<void> {
    if (this.tracker) return;
    const tracker = new FaceTracker({
      onSample: (sample) => this.onFaceSample(sample),
      onDetection: (available, reason) => this.onDetection(tracker, available, reason),
    });
    this.tracker = tracker;
    setDevice('camera', 'on', 'Starting camera…');
    try {
      const stream = await tracker.start(useApp.getState().settings.faceTracking);
      if (this.tracker !== tracker) return;
      tracker.setPaused(!(this.visible.main || this.visible.widget));
      useApp.setState({ cameraStream: stream });
      setDevice(
        'camera',
        'on',
        useApp.getState().settings.faceTracking
          ? 'Camera on · starting face tracking'
          : 'Camera on · face tracking off',
      );
      logActivity({
        kind: 'info',
        tool: 'camera',
        source: 'user',
        detail: 'Camera turned on (tracking runs on this device)',
      });
    } catch (error) {
      if (this.tracker === tracker) this.tracker = null;
      tracker.stop();
      setDevice('camera', 'error', `${(error as Error).message} · following the mouse`);
    }
  }

  stopCamera(): void {
    const tracker = this.tracker;
    this.tracker = null;
    tracker?.stop();
    const was = useApp.getState().cameraStream !== null;
    useApp.setState({ cameraStream: null, faceTrackingActive: false, face: null });
    if (useApp.getState().devices.camera.status !== 'error' || was)
      setDevice('camera', 'off', 'Camera off');
    this.bridge.send('face:sample', {
      present: false,
      x: 0,
      y: 0,
      size: 0,
      box: null,
      count: 0,
      t: performance.now(),
    });
    if (was)
      logActivity({ kind: 'info', tool: 'camera', source: 'user', detail: 'Camera turned off' });
  }

  private onFaceSample(sample: FaceSample): void {
    useApp.setState({ face: sample });
    this.bridge.send('face:sample', sample);
    if (this.watchTimer === null) return;
    const event = this.observer.face(sample, performance.now());
    if (event) void this.consider(event);
  }

  private onDetection(tracker: FaceTracker, available: boolean, reason?: string): void {
    if (this.tracker !== tracker) return;
    useApp.setState({ faceTrackingActive: available });
    if (available) {
      setDevice('camera', 'on', 'Tracking your face (processed locally)');
    } else if (reason === 'Camera disconnected') {
      this.stopCamera();
      setDevice('camera', 'error', 'Camera disconnected · following the mouse');
    } else {
      setDevice(
        'camera',
        'on',
        `Camera on · ${reason ?? 'face tracking unavailable'} · following the mouse`,
      );
    }
  }

  private applyVisibility(v: { main: boolean; widget: boolean }): void {
    this.visible = v;
    this.tracker?.setPaused(!(v.main || v.widget));
    this.lastShared = '';
    this.shareEyeState();
  }

  /** Dev menu: grabs one camera frame and asks the provider to describe it. */
  async analyzeCameraFrame(): Promise<void> {
    const stream = useApp.getState().cameraStream;
    const track = stream?.getVideoTracks()[0];
    if (!track) {
      this.notice('Turn the camera on first.');
      return;
    }
    if (this.provider.capabilities?.vision === false) {
      this.notice(`${findProvider(this.provider.id).name} cannot see images.`);
      return;
    }
    try {
      const frame = await grabFrame(stream!, 1024);
      const blob = dataUrlToBlob(frame);
      const text = await this.provider.analyzeImage(blob, 'Describe what you see.');
      addMessage({
        role: 'assistant',
        origin: 'reply',
        content: text,
        emotion: 'interested',
        intensity: 0.5,
      });
    } catch (error) {
      this.failProvider(error, 'Frame analysis failed: ');
    }
  }

  // ---- Tools ----------------------------------------------------------------

  runTool<O>(name: string, input: unknown, source: ToolSource): Promise<ToolResult<O>> {
    return this.tools.run<O>(name, input, source);
  }

  async attachFile(): Promise<void> {
    const result = await this.runTool<PickedFile | null>('fs.pickFile', undefined, 'user');
    if (result.status === 'error') {
      setDevice('filesystem', 'error', result.error);
      this.notice(result.error, true);
      return;
    }
    if (result.status !== 'ok' || !result.value) return;
    const f = result.value;
    const attachment: Attachment =
      f.text !== null
        ? { id: newId('f'), kind: 'text', name: f.name, mime: f.mime, data: f.text, size: f.size }
        : {
            id: newId('f'),
            kind: 'image',
            name: f.name,
            mime: f.mime,
            data: `data:${f.mime};base64,${f.base64 ?? ''}`,
            size: f.size,
          };
    useApp.setState((s) => ({ attachments: [...s.attachments, attachment].slice(-5) }));
    if (f.truncated) this.notice(`${f.name} is large; only the first 512 KB is attached.`);
  }

  async captureScreen(): Promise<void> {
    const result = await this.runTool<ScreenCapture>('screen.capture', undefined, 'user');
    if (result.status === 'error') {
      setDevice('screen', 'error', result.error);
      this.notice(result.error, true);
      return;
    }
    if (result.status !== 'ok') return;
    const c = result.value;
    const size = Math.round((c.dataUrl.length * 3) / 4);
    useApp.setState((s) => ({
      attachments: [
        ...s.attachments,
        {
          id: newId('f'),
          kind: 'image' as const,
          name: `Screen (${c.width}×${c.height})`,
          mime: 'image/png',
          data: c.dataUrl,
          size,
        },
      ].slice(-5),
    }));
  }

  removeAttachment(id: string): void {
    useApp.setState((s) => ({ attachments: s.attachments.filter((a) => a.id !== id) }));
  }

  // ---- Widget sync ------------------------------------------------------------

  private shareEyeState(): void {
    const s = useApp.getState();
    const e = eyeExpression(s);
    const shared: SharedEyeState = {
      state: e.state,
      emotion: e.emotion,
      intensity: e.intensity,
      stressToken: s.stressToken,
      wordToken: s.wordToken,
      blinkToken: s.blinkToken,
      alertToken: s.alertToken,
      attending: s.attending,
      vhsIntensity: s.settings.vhsIntensity,
      reducedMotion: reducedMotion(s),
      faceTracking: s.faceTrackingActive,
    };
    const key = JSON.stringify(shared);
    if (key === this.lastShared) return;
    this.lastShared = key;
    this.bridge.send('eye:state', shared);
  }
}
