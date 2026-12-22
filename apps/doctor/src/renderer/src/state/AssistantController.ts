import type { DoctorBridge } from '@shared/ipc';
import type {
  FaceSample,
  PermissionKey,
  PickedFile,
  ScreenCapture,
  Settings,
  SharedEyeState,
} from '@shared/types';
import { findProvider } from '../ai/registry';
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
import { Recorder } from '../audio/Recorder';
import { SpeechPlayer } from '../audio/SpeechPlayer';
import { FaceTracker } from '../tracking/FaceTracker';
import { BUILTIN_TOOLS } from '../tools/builtin';
import { PERMISSION_LABEL, ToolRunner } from '../tools/ToolRunner';
import type { ToolResult, ToolSource } from '../tools/types';
import type { ErrorReason } from './machine';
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
const ATTEND_MS = 700;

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
        if (action === 'toggle-mute') void this.toggleMic();
      }),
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
      if (settings.permissions.ai) setDevice('ai', 'on', `${descriptor.name} ready`);
      if (descriptor.needsApiKey) void this.checkApiKey(descriptor.id, descriptor.name);
    } catch (error) {
      this.provider = findProvider('mock').create(this.providerContext(settings));
      setDevice('ai', 'error', `${descriptor.name} failed to start: ${(error as Error).message}`);
    }
    this.providerKey = JSON.stringify(settings.provider);
    this.unsubscribePush = this.provider.onPush?.((m) => this.onPush(m)) ?? null;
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
    if (key === 'microphone') return on ? this.startRecording('toggle') : this.stopRecording(true);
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
    const status = useApp.getState().devices[key].status;
    // An errored device is retried (turned on) on click.
    const on = key === 'camera' || key === 'microphone' ? status !== 'on' : !this.isGranted(key);
    await this.setPermission(key, on);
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
      for await (const event of this.provider.sendMessage(this.historyForProvider(), { signal })) {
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
        setDevice('ai', 'on', `${findProvider(this.provider.id).name} ready`);
      dispatch({ type: 'SPEAK_END' });
    } catch (error) {
      if (isAbortError(error) || id !== this.turnId) return;
      const err =
        error instanceof ProviderError
          ? error
          : new ProviderError((error as Error)?.message || 'Unknown error');
      // Every provider failure shows on the AI dot; an unreachable network also on its own.
      setDevice('ai', 'error', err.message);
      const offline = err.kind === 'network';
      this.fail(offline ? 'offline' : 'error', err.message, offline ? 'network' : 'ai');
    } finally {
      if (this.turnAbort === abort) this.turnAbort = null;
      if (id === this.turnId) this.drainPush();
    }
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
      useApp.setState((s) => ({ attending: true, blinkToken: s.blinkToken + 1 }));
      await sleep(ATTEND_MS, abort.signal);
      this.setEmotion(message.emotion, message.intensity);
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

  async startRecording(mode: 'toggle' | 'ptt'): Promise<void> {
    if (this.recorder.active || useApp.getState().recording) return;
    this.interrupt(); // barge-in: DOCTOR stops talking when you start
    useApp.setState({ recording: mode });
    setDevice('microphone', 'on', mode === 'ptt' ? 'Push-to-talk' : 'Listening');
    try {
      await this.recorder.start();
    } catch (error) {
      useApp.setState({ recording: null });
      const message = (error as Error).message;
      setDevice('microphone', 'error', message);
      this.fail('error', message, null);
      return;
    }
    if (!useApp.getState().recording) {
      // Released before the device opened.
      this.recorder.cancel();
      return;
    }
    dispatch({ type: 'LISTEN_START' });
    this.bridge.send('mic:state', { muted: false });
  }

  async stopRecording(send: boolean): Promise<void> {
    if (!useApp.getState().recording && !this.recorder.active) return;
    useApp.setState({ recording: null });
    const blob = await this.recorder.stop();
    if (useApp.getState().devices.microphone.status !== 'error')
      setDevice('microphone', 'off', 'Microphone off');
    this.bridge.send('mic:state', { muted: true });
    if (!send || blob.size === 0) {
      dispatch({ type: 'LISTEN_END' });
      return;
    }
    if (this.provider.capabilities?.transcribe === false) {
      dispatch({ type: 'LISTEN_END' });
      this.notice(
        `${findProvider(this.provider.id).name} cannot listen yet: speech input needs a provider with transcription. Type your message instead.`,
      );
      return;
    }
    this.interrupt();
    const id = this.turnId;
    const abort = new AbortController();
    this.turnAbort = abort;
    dispatch({ type: 'SUBMIT' });
    const reach = this.canReachProvider();
    if (!reach.ok) {
      this.turnAbort = null;
      this.fail(reach.reason, reach.message, reach.device);
      return;
    }
    let text: string;
    try {
      text = (await this.provider.transcribe(blob, { signal: abort.signal })).trim();
    } catch (error) {
      if (this.turnAbort === abort) this.turnAbort = null;
      if (isAbortError(error) || id !== this.turnId) return;
      this.fail('error', `Transcription failed: ${(error as Error).message}`, 'ai');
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
        detail: 'Camera turned on (frames stay on this device)',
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
    const video = document.createElement('video');
    try {
      video.muted = true;
      video.srcObject = new MediaStream([track]);
      await video.play();
      const canvas = document.createElement('canvas');
      canvas.width = video.videoWidth;
      canvas.height = video.videoHeight;
      canvas.getContext('2d')?.drawImage(video, 0, 0);
      const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, 'image/jpeg', 0.8));
      if (!blob) throw new Error('Could not encode the frame');
      const text = await this.provider.analyzeImage(blob, 'Describe what you see.');
      addMessage({
        role: 'assistant',
        origin: 'reply',
        content: text,
        emotion: 'interested',
        intensity: 0.5,
      });
    } catch (error) {
      this.notice(`Frame analysis failed: ${(error as Error).message}`, true);
    } finally {
      video.pause();
      video.srcObject = null;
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
