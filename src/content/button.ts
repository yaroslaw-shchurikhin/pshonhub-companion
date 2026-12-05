import { ext, t } from '../browser/api';
import type { OperationResult, PageContext, PageRequest } from '../background/messages';
import type { InsertMode } from '../core/protocol';
import type { ParsedMedia, PageHints } from '../providers/types';
import { resultMessage } from '../ui/format';
import styles from './button.css?inline';

export type Variant = 'inline' | 'compact' | 'floating';

const CARET = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 10l5 5 5-5z"/></svg>';
const MARK = '<span class="mark">Pshon<b>Hub</b></span>';
const MODE_LABELS: Record<InsertMode, string> = { end: 'actionEnd', next: 'actionNext', play: 'actionPlay' };

interface ButtonDeps {
  hints: () => PageHints;
  currentUrl: () => string;
  pageTheme: () => 'dark' | 'light' | null;
}

function send<T>(request: PageRequest): Promise<T> {
  return ext.runtime.sendMessage(request) as Promise<T>;
}

export class CompanionButton {
  readonly host: HTMLElement;
  private readonly root: ShadowRoot;
  private readonly deps: ButtonDeps;
  private parsed: ParsedMedia | null = null;
  private context: PageContext | null = null;
  private variant: Variant = 'inline';
  private menu!: HTMLDivElement;
  private toast!: HTMLDivElement;
  private toastTimer: ReturnType<typeof setTimeout> | null = null;
  private busy = false;
  private readonly onOutside = (event: Event) => {
    if (!event.composedPath().includes(this.host)) {
      this.closeMenu();
    }
  };
  private readonly onKey = (event: KeyboardEvent) => {
    if (event.key === 'Escape') {
      this.closeMenu();
      return;
    }
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') {
      return;
    }
    const items = [...this.menu.querySelectorAll<HTMLButtonElement>('button:not([aria-disabled="true"])')];
    if (items.length === 0) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    const index = items.indexOf(this.root.activeElement as HTMLButtonElement);
    const step = event.key === 'ArrowDown' ? 1 : -1;
    items[(index + step + items.length) % items.length]!.focus();
  };

  constructor(deps: ButtonDeps) {
    this.deps = deps;
    this.host = document.createElement('pshonhub-companion');
    this.host.setAttribute('data-pshonhub-companion', '');
    this.root = this.host.attachShadow({ mode: 'closed' });
    this.render();
  }

  setVariant(variant: Variant): void {
    if (variant !== this.variant) {
      this.variant = variant;
      this.render();
    }
    this.host.dataset.variant = variant;
  }

  update(parsed: ParsedMedia, context: PageContext): void {
    this.parsed = parsed;
    this.context = context;
    this.applyTheme();
    this.render();
  }

  private applyTheme(): void {
    const setting = this.context?.theme ?? 'system';
    const page = this.deps.pageTheme();
    const system = globalThis.matchMedia?.('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
    this.host.dataset.theme = setting === 'system' ? (page ?? system) : setting;
  }

  private render(): void {
    const mode = this.context?.defaultMode ?? 'end';
    const title = this.context?.paired ? t(MODE_LABELS[mode]) : t('connectPrompt');
    const body =
      this.variant === 'compact'
        ? `<div class="compact"><button class="round" data-action="menu" title="${title}" aria-haspopup="menu">${MARK.replace('Pshon', 'P').replace('Hub', 'H')}</button><span class="caption">PshonHub</span></div>`
        : `<div class="split"><button class="main" data-action="default" title="${title}">${MARK}</button><button class="more" data-action="menu" aria-haspopup="menu" aria-label="${t('moreActions')}">${CARET}</button></div>`;
    this.root.innerHTML = `<style>${styles}</style>${body}<div class="menu" role="menu" hidden></div><div class="toast" role="status" aria-live="polite" hidden></div>`;
    this.menu = this.root.querySelector('.menu')!;
    this.toast = this.root.querySelector('.toast')!;
    this.root.querySelector('[data-action="default"]')?.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      void this.runDefault();
    });
    this.root.querySelector('[data-action="menu"]')?.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      void this.toggleMenu();
    });
  }

  private async refreshContext(): Promise<PageContext | null> {
    try {
      this.context = await send<PageContext>({ type: 'page:context' });
    } catch {
      this.context = null;
    }
    return this.context;
  }

  private async runDefault(): Promise<void> {
    const context = await this.refreshContext();
    if (!context?.paired) {
      await send({ type: 'page:openOptions' });
      return;
    }
    await this.add(context.defaultMode, !this.parsed?.item && !!this.parsed?.playlist);
  }

  private async add(mode: InsertMode, playlist: boolean): Promise<void> {
    if (this.busy) {
      return;
    }
    this.closeMenu();
    this.busy = true;
    this.root.querySelector('.split, .compact')?.classList.add('busy');
    try {
      const result = await send<OperationResult>({
        type: 'page:add',
        url: this.deps.currentUrl(),
        mode,
        playlist,
        room: this.context?.defaultRoom || undefined,
        hints: playlist ? undefined : this.deps.hints(),
      });
      this.showToast(resultMessage(result), !result.ok);
    } catch {
      this.showToast(t('errorConnectionLost'), true);
    } finally {
      this.busy = false;
      this.root.querySelector('.split, .compact')?.classList.remove('busy');
    }
  }

  private async toggleMenu(): Promise<void> {
    if (!this.menu.hidden) {
      this.closeMenu();
      return;
    }
    const context = await this.refreshContext();
    this.fillMenu(context);
    this.menu.hidden = false;
    this.position(this.menu);
    document.addEventListener('pointerdown', this.onOutside, true);
    document.addEventListener('keydown', this.onKey, true);
    (this.menu.querySelector('button:not([aria-disabled="true"])') as HTMLButtonElement | null)?.focus();
  }

  private closeMenu(): void {
    if (this.menu && !this.menu.hidden) {
      this.menu.hidden = true;
      document.removeEventListener('pointerdown', this.onOutside, true);
      document.removeEventListener('keydown', this.onKey, true);
    }
  }

  private item(label: string, onClick: () => void, options: { disabled?: boolean; bold?: boolean; check?: boolean } = {}): HTMLButtonElement {
    const button = document.createElement('button');
    button.className = `item${options.bold ? ' default' : ''}`;
    button.setAttribute('role', options.check === undefined ? 'menuitem' : 'menuitemradio');
    if (options.check !== undefined) {
      const check = document.createElement('span');
      check.className = 'check';
      check.textContent = options.check ? '✓' : '';
      button.append(check);
      button.setAttribute('aria-checked', String(options.check));
    }
    button.append(document.createTextNode(label));
    if (options.disabled) {
      button.setAttribute('aria-disabled', 'true');
    } else {
      button.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        onClick();
      });
    }
    return button;
  }

  private fillMenu(context: PageContext | null): void {
    this.menu.replaceChildren();
    if (!context?.paired) {
      this.menu.append(this.item(t('connectPrompt'), () => void send({ type: 'page:openOptions' })));
      return;
    }
    const room = context.rooms.find((r) => r.key === context.defaultRoom);
    const perms = room?.perms;
    const canQueue = !room?.invalid && perms?.queue !== false;
    const canPlay = canQueue && perms?.control !== false;
    const parsed = this.parsed;
    if (parsed?.item) {
      for (const mode of ['end', 'next', 'play'] as InsertMode[]) {
        const allowed = mode === 'play' ? canPlay : canQueue;
        this.menu.append(
          this.item(t(MODE_LABELS[mode]), () => void this.add(mode, false), {
            disabled: !allowed,
            bold: mode === context.defaultMode,
          }),
        );
      }
    }
    if (parsed?.playlist) {
      this.menu.append(this.item(t('actionPlaylist'), () => void this.add('end', true), { disabled: !canQueue }));
      this.menu.append(this.item(t('actionPlaylistNext'), () => void this.add('next', true), { disabled: !canQueue }));
    }
    if (room?.invalid) {
      const note = document.createElement('div');
      note.className = 'heading';
      note.textContent = t('roomAccessLost');
      this.menu.append(note);
    }
    if (context.rooms.length > 1) {
      const sep = document.createElement('div');
      sep.className = 'sep';
      const heading = document.createElement('div');
      heading.className = 'heading';
      heading.textContent = t('destinationRoom');
      this.menu.append(sep, heading);
      for (const r of context.rooms) {
        this.menu.append(
          this.item(
            r.name,
            () => {
              void send({ type: 'page:setRoom', room: r.key }).then(() => this.closeMenu());
            },
            { check: r.key === context.defaultRoom, disabled: !!r.invalid },
          ),
        );
      }
    } else if (room) {
      const heading = document.createElement('div');
      heading.className = 'heading';
      heading.textContent = t('roomLabel', room.name);
      this.menu.prepend(heading);
    }
    const sep = document.createElement('div');
    sep.className = 'sep';
    this.menu.append(sep, this.item(t('openSettings'), () => void send({ type: 'page:openOptions' })));
  }

  private position(element: HTMLElement): void {
    const anchor = this.host.getBoundingClientRect();
    const box = element.getBoundingClientRect();
    const margin = 8;
    let left = this.variant === 'compact' ? anchor.left - box.width - margin : anchor.left;
    let top = anchor.bottom + 6;
    if (left + box.width > window.innerWidth - margin) {
      left = window.innerWidth - box.width - margin;
    }
    if (top + box.height > window.innerHeight - margin) {
      top = Math.max(margin, anchor.top - box.height - 6);
    }
    element.style.left = `${Math.max(margin, left)}px`;
    element.style.top = `${top}px`;
  }

  showToast(message: string, error: boolean): void {
    this.toast.textContent = message;
    this.toast.classList.toggle('error', error);
    this.toast.hidden = false;
    this.position(this.toast);
    if (this.toastTimer) {
      clearTimeout(this.toastTimer);
    }
    this.toastTimer = setTimeout(() => {
      this.toast.hidden = true;
    }, error ? 6000 : 3500);
  }
}
