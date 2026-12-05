import { IndexedDbCredentialStore } from '../auth/credentials';
import { ext, extensionVersion, t } from '../browser/api';
import { RoomConnection } from '../core/connection';
import { normalizeServerAddress } from '../core/address';
import { toCompanionError } from '../core/errors';
import { SETTINGS_KEY, type SettingsStorage } from '../settings/settings';
import { resultMessage } from '../ui/format';
import { Hub } from './hub';
import { parseMenuId, rebuildMenus } from './menus';
import {
  PAGE_TYPES,
  POPUP_PORT,
  type ExtensionRequest,
  type PageContext,
  type PopupInbound,
  type Reply,
  type TabRequest,
} from './messages';
import { Operations, failure, type OperationResult } from './operations';
import type { PageHints } from '../providers/types';

const storage: SettingsStorage = {
  get: (key) => ext.storage.local.get(key) as Promise<Record<string, unknown>>,
  set: (items) => ext.storage.local.set(items),
};

const ports = new Set<chrome.runtime.Port>();
let menuTimer: ReturnType<typeof setTimeout> | null = null;

function roomsChanged(): void {
  if (menuTimer) {
    clearTimeout(menuTimer);
  }
  menuTimer = setTimeout(() => {
    menuTimer = null;
    void refreshMenus();
    void broadcastRooms();
  }, 50);
}

const hub = new Hub({
  credentials: new IndexedDbCredentialStore(),
  settings: storage,
  version: extensionVersion(),
  onRoomsChanged: roomsChanged,
});

const operations = new Operations({ hub, fetch: (url, init) => fetch(url, init) });

async function refreshMenus(): Promise<void> {
  await rebuildMenus(await hub.settings(), await hub.rooms());
}

async function broadcastRooms(): Promise<void> {
  if (ports.size === 0) {
    return;
  }
  const rooms = await hub.rooms();
  const settings = await hub.settings();
  for (const port of ports) {
    port.postMessage({ type: 'rooms', rooms, settings });
  }
}

async function notify(result: OperationResult): Promise<void> {
  const level = (await hub.settings()).notifications;
  if (level === 'off' || (level === 'errors' && result.ok)) {
    return;
  }
  await ext.notifications.create(`pshonhub-${Date.now()}`, {
    type: 'basic',
    iconUrl: ext.runtime.getURL('icons/icon-128.png'),
    title: result.ok ? t('notifySuccessTitle') : t('notifyErrorTitle'),
    message: resultMessage(result),
  });
}

async function tabHints(tabId: number | undefined): Promise<PageHints | undefined> {
  if (tabId === undefined || tabId < 0) {
    return undefined;
  }
  const request: TabRequest = { type: 'tab:hints' };
  const timeout = new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), 700));
  const reply = ext.tabs.sendMessage(tabId, request).catch(() => undefined) as Promise<PageHints | undefined>;
  return Promise.race([reply, timeout]);
}

async function onMenuClick(info: chrome.contextMenus.OnClickData, tab?: chrome.tabs.Tab): Promise<OperationResult | null> {
  const action = parseMenuId(info.menuItemId);
  if (!action) {
    return null;
  }
  if (action.kind === 'room') {
    await hub.updateSettings({ defaultRoom: action.key });
    return null;
  }
  const url = action.target === 'link' ? info.linkUrl : (info.pageUrl ?? tab?.url);
  const hints = action.target === 'page' ? await tabHints(tab?.id) : undefined;
  const result = await operations.add({ url: url ?? '', mode: action.mode, playlist: action.playlist, hints });
  await notify(result);
  return result;
}

async function pageContext(): Promise<PageContext> {
  const settings = await hub.settings();
  const rooms = await hub.rooms();
  const usable = rooms.filter((r) => !r.invalid);
  const defaultRoom = usable.some((r) => r.key === settings.defaultRoom) ? settings.defaultRoom : (usable[0]?.key ?? '');
  return {
    paired: rooms.length > 0,
    rooms: rooms.map(({ key, name, perms, invalid }) => ({ key, name, perms, invalid })),
    defaultRoom,
    defaultMode: settings.defaultMode,
    enabledProviders: settings.enabledProviders,
    theme: settings.theme,
  };
}

async function checkServer(input: string): Promise<Reply> {
  const server = normalizeServerAddress(input);
  if (!server) {
    return { ok: false, code: 'invalid_address' };
  }
  try {
    const connection = await RoomConnection.open(server, { version: extensionVersion() });
    connection.close();
    return { ok: true };
  } catch (error) {
    return { ok: false, code: toCompanionError(error).code };
  }
}

async function handle(request: ExtensionRequest): Promise<unknown> {
  switch (request.type) {
    case 'page:context':
      return pageContext();
    case 'page:add':
      return operations.add({
        url: request.url,
        mode: request.mode,
        room: request.room,
        playlist: request.playlist,
        hints: request.hints,
      });
    case 'page:setRoom':
      await hub.updateSettings({ defaultRoom: request.room });
      return { ok: true };
    case 'page:openOptions':
      await ext.runtime.openOptionsPage();
      return { ok: true };
    case 'add':
      return operations.add(request);
    case 'pair':
      try {
        return { ok: true, value: await hub.pair(request.server, request.code) };
      } catch (error) {
        return { ok: false, code: toCompanionError(error).code };
      }
    case 'rooms':
      return { ok: true, value: await hub.rooms() };
    case 'removeRoom':
      await hub.removeRoom(request.key);
      return { ok: true };
    case 'settings:get':
      return { ok: true, value: await hub.settings() };
    case 'settings:set':
      return { ok: true, value: await hub.updateSettings(request.changes) };
    case 'command':
      try {
        return { ok: true, value: await hub.command(request.key, request.message) };
      } catch (error) {
        return { ok: false, code: toCompanionError(error).code };
      }
    case 'checkServer':
      return checkServer(request.server);
  }
}

function isExtensionPage(sender: chrome.runtime.MessageSender): boolean {
  return sender.id === ext.runtime.id && !!sender.url?.startsWith(ext.runtime.getURL(''));
}

ext.runtime.onMessage.addListener((message: unknown, sender, sendResponse) => {
  if (!message || typeof message !== 'object' || sender.id !== ext.runtime.id) {
    return false;
  }
  const request = message as ExtensionRequest;
  if (typeof request.type !== 'string' || request.type.startsWith('tab:')) {
    return false;
  }
  if (!isExtensionPage(sender) && !PAGE_TYPES.has(request.type)) {
    sendResponse({ ok: false, code: 'permission_denied' });
    return false;
  }
  handle(request)
    .then(sendResponse)
    .catch((error: unknown) => sendResponse(failure(error)));
  return true;
});

ext.runtime.onConnect.addListener((port) => {
  if (port.name !== POPUP_PORT || !port.sender || !isExtensionPage(port.sender)) {
    port.disconnect();
    return;
  }
  ports.add(port);
  let unwatch: (() => void) | null = null;
  port.onMessage.addListener((message: PopupInbound) => {
    unwatch?.();
    unwatch = null;
    if (message.type === 'watch') {
      unwatch = hub.watch(message.key, (view) => port.postMessage({ type: 'view', view }));
    }
  });
  port.onDisconnect.addListener(() => {
    ports.delete(port);
    unwatch?.();
  });
  void broadcastRooms();
});

ext.contextMenus.onClicked.addListener((info, tab) => {
  void onMenuClick(info, tab);
});

ext.runtime.onInstalled.addListener((details) => {
  void refreshMenus();
  if (details.reason === 'install') {
    void ext.runtime.openOptionsPage();
  }
});

ext.runtime.onStartup.addListener(() => {
  void refreshMenus();
});

ext.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && SETTINGS_KEY in changes) {
    roomsChanged();
  }
});

if (__DEV__) {
  (globalThis as Record<string, unknown>).__pshonhub = { hub, operations, onMenuClick, refreshMenus, startedAt: Date.now() + Math.random() };
}
