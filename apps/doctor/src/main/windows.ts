import { join } from 'node:path';
import { BrowserWindow, Menu, screen, app, type MenuItemConstructorOptions } from 'electron';
import type { EventChannel, EventChannels } from '@shared/ipc';
import type { WidgetMenuAction, WindowVisibility } from '@shared/types';
import { APP_ORIGIN } from './protocol';
import { env } from './env';
import type { WindowStateStore } from './settingsStore';

const WIDGET_SIZE = { width: 140, height: 90 };
const devUrl = process.env.ELECTRON_RENDERER_URL;
const preloadPath = join(import.meta.dirname, '../preload/index.cjs');

function pageUrl(page: 'index' | 'widget'): string {
  return devUrl ? `${devUrl}/${page}.html` : `${APP_ORIGIN}/${page}.html`;
}

const secureWebPreferences = {
  preload: preloadPath,
  contextIsolation: true,
  nodeIntegration: false,
  sandbox: true,
  webSecurity: true,
  spellcheck: false,
} as const;

export class WindowManager {
  main: BrowserWindow | null = null;
  widget: BrowserWindow | null = null;
  quitting = false;
  micMuted = true;
  /** Settings > corner widget: show the widget whenever the main window is out of sight. */
  private widgetEnabled = false;
  /** "Hide" from the widget menu: stays hidden until the main window is shown again. */
  private widgetDismissed = false;
  /** Until the main window has appeared once, startup must not flash the widget. */
  private mainShownOnce = false;
  private cursorTimer: NodeJS.Timeout | null = null;
  private lastCursor = { x: Number.NaN, y: Number.NaN };
  private lastVisibility: WindowVisibility = { main: false, widget: false };

  constructor(private readonly windowState: WindowStateStore) {}

  createMain(): BrowserWindow {
    const win = new BrowserWindow({
      width: 1180,
      height: 760,
      minWidth: 720,
      minHeight: 480,
      show: false,
      backgroundColor: '#05060f',
      title: 'DOCTOR',
      autoHideMenuBar: true,
      webPreferences: {
        ...secureWebPreferences,
        // Face tracking keeps running for the widget while this window is hidden.
        backgroundThrottling: false,
      },
    });
    this.main = win;
    win.once('ready-to-show', () => win.show());
    win.on('close', (event) => {
      if (!this.quitting) {
        event.preventDefault();
        win.hide();
      }
    });
    win.on('closed', () => {
      this.main = null;
    });
    // DOCTOR keeps watching from the corner: the widget appears whenever this
    // window is minimized, hidden or closed (to the tray) and goes away when it returns.
    for (const evt of ['show', 'restore', 'focus'] as const) {
      win.on(evt as 'show', () => {
        this.mainShownOnce = true;
        this.widgetDismissed = false;
        // A focus event can arrive late, after the window was hidden again.
        this.syncWidget(evt === 'focus' ? this.mainOutOfSight() : false);
        this.broadcastVisibility();
      });
    }
    for (const evt of ['hide', 'minimize'] as const) {
      win.on(evt as 'hide', () => {
        this.syncWidget(true);
        this.broadcastVisibility();
      });
    }
    void win.loadURL(pageUrl('index'));
    if (env.devtools) win.webContents.openDevTools({ mode: 'detach' });
    return win;
  }

  createWidget(): BrowserWindow {
    if (this.widget) return this.widget;
    const saved = this.windowState.readWidget();
    const position = saved && this.isOnScreen(saved) ? saved : this.defaultWidgetPosition();
    const win = new BrowserWindow({
      ...WIDGET_SIZE,
      x: position.x,
      y: position.y,
      show: false,
      frame: false,
      transparent: true,
      resizable: false,
      movable: true,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      hasShadow: false,
      alwaysOnTop: true,
      backgroundColor: '#00000000',
      webPreferences: { ...secureWebPreferences, backgroundThrottling: true },
    });
    win.setAlwaysOnTop(true, 'floating');
    win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    this.widget = win;
    win.once('ready-to-show', () => this.syncWidget());
    win.on('closed', () => {
      this.widget = null;
      this.stopCursorPolling();
      this.broadcastVisibility();
    });
    win.on('show', () => {
      this.startCursorPolling();
      this.broadcastVisibility();
    });
    win.on('hide', () => {
      this.stopCursorPolling();
      this.broadcastVisibility();
    });
    void win.loadURL(pageUrl('widget'));
    if (env.devtools) win.webContents.openDevTools({ mode: 'detach' });
    return win;
  }

  /** Turns the automatic corner widget on or off (Settings and tray). */
  setWidgetEnabled(enabled: boolean): void {
    this.widgetEnabled = enabled;
    // Created up front (hidden) so it appears instantly when the main window goes away.
    if (enabled) this.createWidget();
    this.syncWidget();
  }

  /** "Hide" from the widget menu: gone until the main window has been shown again. */
  dismissWidget(): void {
    this.widgetDismissed = true;
    this.syncWidget();
  }

  private mainOutOfSight(): boolean {
    const m = this.main;
    if (!this.mainShownOnce) return false;
    return !m || m.isDestroyed() || !m.isVisible() || m.isMinimized();
  }

  /**
   * Shows the widget exactly when it is enabled, not dismissed and the main
   * window is out of sight. mainHidden overrides the window's own report for
   * events that fire before the window manager has updated it.
   */
  private syncWidget(mainHidden = this.mainOutOfSight()): void {
    if (this.quitting) return;
    const want = this.widgetEnabled && !this.widgetDismissed && mainHidden;
    const win = want ? this.createWidget() : this.widget;
    if (!win || win.isDestroyed()) return;
    if (want) {
      if (!win.isVisible() && !win.webContents.isLoading()) win.showInactive();
    } else if (win.isVisible()) {
      win.hide();
    }
  }

  showMain(): void {
    const win = this.main ?? this.createMain();
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  }

  dragWidgetBy(dx: number, dy: number): void {
    const win = this.widget;
    if (!win || !Number.isFinite(dx) || !Number.isFinite(dy)) return;
    const [x = 0, y = 0] = win.getPosition();
    win.setPosition(Math.round(x + dx), Math.round(y + dy));
  }

  saveWidgetPosition(): void {
    const win = this.widget;
    if (!win) return;
    const [x = 0, y = 0] = win.getPosition();
    this.windowState.saveWidget({ x, y });
  }

  popupWidgetMenu(onAction: (action: WidgetMenuAction) => void): void {
    const win = this.widget;
    if (!win) return;
    const template: MenuItemConstructorOptions[] = [
      { label: 'Open DOCTOR', click: () => onAction('open') },
      {
        label: 'Mute microphone',
        type: 'checkbox',
        checked: this.micMuted,
        click: () => onAction('toggle-mute'),
      },
      { type: 'separator' },
      { label: 'Hide widget', click: () => onAction('hide') },
      { label: 'Quit', click: () => onAction('quit') },
    ];
    Menu.buildFromTemplate(template).popup({ window: win });
  }

  send<C extends EventChannel>(
    target: 'main' | 'widget' | 'all',
    channel: C,
    payload: EventChannels[C],
  ): void {
    const wins =
      target === 'all' ? [this.main, this.widget] : [target === 'main' ? this.main : this.widget];
    for (const win of wins) {
      if (win && !win.isDestroyed() && !win.webContents.isLoading())
        win.webContents.send(channel, payload);
    }
  }

  visibility(): WindowVisibility {
    const main = Boolean(this.main && this.main.isVisible() && !this.main.isMinimized());
    const widget = Boolean(this.widget && this.widget.isVisible());
    return { main, widget };
  }

  broadcastVisibility(): void {
    const v = this.visibility();
    this.lastVisibility = v;
    this.send('all', 'app:visibility', v);
  }

  /** Re-sends the current visibility to a window that just finished loading. */
  resendVisibility(): void {
    this.send('all', 'app:visibility', this.lastVisibility);
  }

  dispose(): void {
    this.stopCursorPolling();
  }

  private startCursorPolling(): void {
    if (this.cursorTimer) return;
    this.cursorTimer = setInterval(() => {
      const win = this.widget;
      if (!win || win.isDestroyed() || !win.isVisible()) return;
      const p = screen.getCursorScreenPoint();
      if (p.x === this.lastCursor.x && p.y === this.lastCursor.y) return;
      this.lastCursor = p;
      const b = win.getBounds();
      this.send('widget', 'cursor:sample', {
        dx: p.x - (b.x + b.width / 2),
        dy: p.y - (b.y + b.height / 2),
      });
    }, 33);
  }

  private stopCursorPolling(): void {
    if (this.cursorTimer) clearInterval(this.cursorTimer);
    this.cursorTimer = null;
  }

  private defaultWidgetPosition(): { x: number; y: number } {
    const area = screen.getPrimaryDisplay().workArea;
    return {
      x: area.x + area.width - WIDGET_SIZE.width - 24,
      y: area.y + area.height - WIDGET_SIZE.height - 24,
    };
  }

  private isOnScreen(p: { x: number; y: number }): boolean {
    return screen.getAllDisplays().some(({ workArea: a }) => {
      return (
        p.x + WIDGET_SIZE.width / 2 >= a.x &&
        p.x + WIDGET_SIZE.width / 2 <= a.x + a.width &&
        p.y + WIDGET_SIZE.height / 2 >= a.y &&
        p.y + WIDGET_SIZE.height / 2 <= a.y + a.height
      );
    });
  }
}

export function quitApp(windows: WindowManager): void {
  windows.quitting = true;
  app.quit();
}
