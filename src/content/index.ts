import { ext } from '../browser/api';
import type { PageContext, TabRequest } from '../background/messages';
import { PROVIDERS, parseMedia } from '../providers/registry';
import type { MountPoint, PageIntegration, ProviderAdapter } from '../providers/types';
import { SETTINGS_KEY } from '../settings/settings';
import { CompanionButton } from './button';

const WAIT_FOR_MOUNT_MS = 15000;
const MAX_REMOUNTS = 30;

function pageTheme(): 'dark' | 'light' | null {
  const html = document.documentElement;
  if (location.hostname.endsWith('youtube.com')) {
    return html.hasAttribute('dark') ? 'dark' : 'light';
  }
  if (html.classList.contains('tw-root--theme-dark')) {
    return 'dark';
  }
  if (html.classList.contains('tw-root--theme-light')) {
    return 'light';
  }
  return null;
}

class Mounter {
  private readonly provider: ProviderAdapter;
  private readonly page: PageIntegration;
  private readonly button: CompanionButton;
  private context: PageContext | null = null;
  private waiter: MutationObserver | null = null;
  private waitTimer: ReturnType<typeof setTimeout> | null = null;
  private guard: MutationObserver | null = null;
  private scheduled = false;
  private remounts = 0;
  private lastUrl = '';

  constructor(provider: ProviderAdapter, page: PageIntegration) {
    this.provider = provider;
    this.page = page;
    this.button = new CompanionButton({
      hints: () => page.readHints(document, location),
      currentUrl: () => location.href,
      pageTheme,
    });
  }

  async loadContext(): Promise<void> {
    try {
      this.context = (await ext.runtime.sendMessage({ type: 'page:context' })) as PageContext;
    } catch {
      this.context = null;
    }
    this.lastUrl = '';
    this.refresh();
  }

  onNavigation(): void {
    if (location.href !== this.lastUrl) {
      this.refresh();
    }
  }

  private enabled(): boolean {
    return !!this.context && this.context.enabledProviders.includes(this.provider.id);
  }

  refresh(): void {
    this.lastUrl = location.href;
    this.remounts = 0;
    const parsed = this.enabled() ? parseMedia(location.href, [this.provider.id]) : null;
    if (!parsed || !this.context) {
      this.unmount();
      return;
    }
    this.button.update(parsed, this.context);
    this.tryMount();
  }

  private tryMount(): void {
    const mount = this.page.findMount(document, location);
    if (mount) {
      this.place(mount);
      return;
    }
    if (this.waiter) {
      return;
    }
    this.waiter = new MutationObserver(() => this.schedule());
    this.waiter.observe(document.documentElement, { childList: true, subtree: true });
    this.waitTimer = setTimeout(() => {
      this.stopWaiting();
      if (!this.button.host.isConnected && this.lastUrl === location.href) {
        this.place({ parent: document.body, variant: 'floating' });
      }
    }, WAIT_FOR_MOUNT_MS);
  }

  private schedule(): void {
    if (this.scheduled) {
      return;
    }
    this.scheduled = true;
    requestAnimationFrame(() => {
      this.scheduled = false;
      const mount = this.page.findMount(document, location);
      if (mount) {
        this.place(mount);
      }
    });
  }

  private stopWaiting(): void {
    this.waiter?.disconnect();
    this.waiter = null;
    if (this.waitTimer) {
      clearTimeout(this.waitTimer);
      this.waitTimer = null;
    }
  }

  private place(mount: MountPoint): void {
    this.stopWaiting();
    for (const stale of document.querySelectorAll('[data-pshonhub-companion]')) {
      if (stale !== this.button.host) {
        stale.remove();
      }
    }
    const host = this.button.host;
    this.button.setVariant(mount.variant);
    const before = mount.before && mount.before.parentElement === mount.parent ? mount.before : null;
    if (host.parentElement !== mount.parent || (before && host.nextElementSibling !== before && host !== before)) {
      mount.parent.insertBefore(host, before);
    }
    this.guard?.disconnect();
    this.guard = new MutationObserver(() => {
      if (!host.isConnected && this.remounts < MAX_REMOUNTS && this.lastUrl === location.href) {
        this.remounts++;
        this.guard?.disconnect();
        this.guard = null;
        this.tryMount();
      }
    });
    for (let node: Element | null = mount.parent; node && node !== document.documentElement; node = node.parentElement) {
      this.guard.observe(node, { childList: true });
    }
  }

  private unmount(): void {
    this.stopWaiting();
    this.guard?.disconnect();
    this.guard = null;
    this.button.host.remove();
  }
}

function watchTitle(onChange: () => void): void {
  let titleObserver: MutationObserver | null = null;
  const observeTitle = () => {
    titleObserver?.disconnect();
    const title = document.querySelector('head > title');
    if (title) {
      titleObserver = new MutationObserver(onChange);
      titleObserver.observe(title, { childList: true, characterData: true, subtree: true });
    }
  };
  if (document.head) {
    new MutationObserver(() => {
      observeTitle();
      onChange();
    }).observe(document.head, { childList: true });
  }
  observeTitle();
}

function start(): void {
  const provider = PROVIDERS.find((p) => p.page && p.hosts.includes(location.hostname));
  const page = provider?.page;
  if (!provider || !page) {
    return;
  }
  ext.runtime.onMessage.addListener((message: TabRequest, sender, sendResponse) => {
    if (sender.id === ext.runtime.id && message?.type === 'tab:hints') {
      sendResponse(page.readHints(document, location));
    }
    return false;
  });
  const mounter = new Mounter(provider, page);
  const onNavigation = () => mounter.onNavigation();
  for (const event of page.navigationEvents ?? []) {
    document.addEventListener(event, onNavigation);
  }
  window.addEventListener('popstate', onNavigation);
  watchTitle(onNavigation);
  ext.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && SETTINGS_KEY in changes) {
      void mounter.loadContext();
    }
  });
  void mounter.loadContext();
}

const scope = window as unknown as { __pshonhubCompanion?: boolean };
if (!scope.__pshonhubCompanion) {
  scope.__pshonhubCompanion = true;
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', start, { once: true });
  } else {
    start();
  }
}
