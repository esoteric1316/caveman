import { join } from 'node:path';
import { app } from 'electron';
import { DEFAULT_SETTINGS, mergeSettings, sanitizeSettings } from '@shared/defaults';
import type { Settings } from '@shared/types';
import { env } from './env';
import { readJson, writeJson } from './jsonFile';

type Listener = (settings: Settings) => void;

export class SettingsStore {
  private settings: Settings;
  private readonly path = join(app.getPath('userData'), 'settings.json');
  private readonly listeners = new Set<Listener>();

  constructor() {
    const stored = readJson(this.path);
    const base: Settings = {
      ...DEFAULT_SETTINGS,
      provider: { id: env.defaultProvider, baseUrl: env.baseUrl, model: env.model },
    };
    this.settings = stored === undefined ? base : sanitizeSettings(stored, base);
  }

  get(): Settings {
    return this.settings;
  }

  update(patch: unknown): Settings {
    this.settings = mergeSettings(this.settings, patch);
    writeJson(this.path, this.settings);
    for (const listener of this.listeners) listener(this.settings);
    return this.settings;
  }

  onChange(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
}

export interface WidgetBounds {
  x: number;
  y: number;
}

export class WindowStateStore {
  private readonly path = join(app.getPath('userData'), 'window-state.json');
  private saveTimer: NodeJS.Timeout | null = null;

  readWidget(): WidgetBounds | null {
    const raw = readJson(this.path) as { widget?: Partial<WidgetBounds> } | undefined;
    const w = raw?.widget;
    if (w && Number.isFinite(w.x) && Number.isFinite(w.y)) return { x: w.x!, y: w.y! };
    return null;
  }

  saveWidget(bounds: WidgetBounds): void {
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      writeJson(this.path, { widget: bounds });
    }, 250);
  }
}
