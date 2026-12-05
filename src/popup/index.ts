import { ext, t } from '../browser/api';
import type { LiveView, RoomSummary } from '../background/hub';
import { POPUP_PORT, type ExtensionRequest, type OperationResult, type Reply } from '../background/messages';
import { errorMessageKey, type ErrorCode } from '../core/errors';
import { positionAt, viewerCount, type InsertMode, type MediaItem } from '../core/protocol';
import { parseMedia } from '../providers/registry';
import type { PageHints, ParsedMedia } from '../providers/types';
import type { Settings } from '../settings/settings';
import { formatTime, resultMessage } from '../ui/format';
import { localize } from '../ui/i18n';
import { applyTheme, icon } from '../ui/theme';

type AddChoice = InsertMode | 'playlist' | 'playlist-next';

interface TabInfo {
  id?: number;
  url: string;
  title: string;
  parsed: ParsedMedia | null;
  hints?: PageHints;
}

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

const state: {
  settings: Settings | null;
  rooms: RoomSummary[];
  room: string;
  view: LiveView | null;
  tab: TabInfo | null;
  choice: AddChoice;
  lastAdd: Parameters<typeof addFromTab>[0] | null;
} = { settings: null, rooms: [], room: '', view: null, tab: null, choice: 'end', lastAdd: null };

let port: chrome.runtime.Port | null = null;
let ticker: ReturnType<typeof setInterval> | null = null;
let dragId: string | null = null;

function request<T>(message: ExtensionRequest): Promise<T> {
  return ext.runtime.sendMessage(message) as Promise<T>;
}

function setStatus(text: string, kind: 'ok' | 'error' | '' = '', action?: { label: string; run: () => void }): void {
  const status = $('status');
  status.className = `ph-status ${kind}`;
  status.textContent = text;
  if (action) {
    const link = document.createElement('button');
    link.className = 'ph-button';
    link.style.marginLeft = '8px';
    link.style.height = '22px';
    link.textContent = action.label;
    link.addEventListener('click', action.run);
    status.append(link);
  }
}

function errorText(code: ErrorCode | undefined): string {
  return t(errorMessageKey(code ?? 'connection_lost'));
}

function current(): MediaItem | undefined {
  const snapshot = state.view?.snapshot;
  const id = snapshot?.playback.timeline.item;
  return id ? snapshot?.queue.items.find((i) => i.id === id) : undefined;
}

function memberName(id: string | undefined): string {
  return state.view?.snapshot?.members.find((m) => m.id === id)?.name ?? '';
}

function renderConnection(): void {
  const dot = $('conn-dot');
  const text = $('conn-text');
  const view = state.view;
  const room = state.rooms.find((r) => r.key === state.room);
  if (room?.invalid) {
    dot.className = 'ph-dot offline';
    text.textContent = errorText(room.invalid as ErrorCode);
    return;
  }
  const status = view?.status ?? 'connecting';
  dot.className = `ph-dot ${status}`;
  if (status === 'online') {
    text.textContent = t('statusOnline');
  } else if (status === 'connecting') {
    text.textContent = t('statusConnecting');
  } else {
    text.textContent = errorText(view?.error);
  }
  text.title = text.textContent ?? '';
}

function renderRooms(): void {
  const select = $<HTMLSelectElement>('room-select');
  select.replaceChildren(
    ...state.rooms.map((r) => {
      const option = document.createElement('option');
      option.value = r.key;
      option.textContent = r.invalid ? `${r.name} — ${t('roomAccessLost')}` : r.name;
      option.selected = r.key === state.room;
      return option;
    }),
  );
  $('unpaired').hidden = state.rooms.length > 0;
  $('main').hidden = state.rooms.length === 0;
}

function renderNow(): void {
  const snapshot = state.view?.snapshot;
  const item = current();
  const perms = state.view?.perms;
  const online = state.view?.status === 'online';
  $('viewers').textContent = snapshot ? t('viewers', String(viewerCount(snapshot.members))) : '';
  const thumb = $<HTMLImageElement>('now-thumb');
  if (item?.thumbnail?.startsWith('https://')) {
    if (thumb.src !== item.thumbnail) {
      thumb.src = item.thumbnail;
    }
    thumb.hidden = false;
  } else {
    thumb.hidden = true;
  }
  $('now-title').textContent = item ? item.title || item.locator : t('nothingPlaying');
  const meta = [item?.author, item?.live ? t('live') : '', memberName(item?.added_by)].filter(Boolean);
  $('now-meta').textContent = meta.join(' · ');
  const control = online && !!item && !!perms?.control;
  const seekable = control && !item?.live && !!item && item.duration > 0;
  $<HTMLButtonElement>('ctl-toggle').disabled = !control;
  $<HTMLButtonElement>('ctl-back').disabled = !seekable;
  $<HTMLButtonElement>('ctl-fwd').disabled = !seekable;
  $<HTMLButtonElement>('ctl-next').disabled = !(online && !!item && perms?.control && perms.queue);
  $('progress').classList.toggle('disabled', !seekable);
  const paused = !snapshot || snapshot.playback.timeline.paused;
  $('ctl-toggle').innerHTML = icon(paused ? 'play' : 'pause');
  tick();
  if (ticker) {
    clearInterval(ticker);
    ticker = null;
  }
  if (!paused && item) {
    ticker = setInterval(tick, 500);
  }
}

function tick(): void {
  const snapshot = state.view?.snapshot;
  const item = current();
  if (!snapshot || !item) {
    $('time-pos').textContent = '';
    $('time-dur').textContent = '';
    $('progress-bar').style.width = '0';
    return;
  }
  const now = Date.now() + (state.view?.serverOffsetMs ?? 0);
  const pos = positionAt(snapshot.playback.timeline, now);
  const duration = item.duration;
  $('time-pos').textContent = item.live ? t('live') : formatTime(duration > 0 ? Math.min(pos, duration) : pos);
  $('time-dur').textContent = duration > 0 ? formatTime(duration) : '';
  $('progress-bar').style.width = duration > 0 && !item.live ? `${Math.min(100, (pos / duration) * 100)}%` : item.live ? '100%' : '0';
}

function queueButton(name: string, title: string, disabled: boolean, run: () => void): HTMLButtonElement {
  const button = document.createElement('button');
  button.className = 'ph-icon-button';
  button.innerHTML = icon(name);
  button.title = title;
  button.setAttribute('aria-label', title);
  button.disabled = disabled;
  button.addEventListener('click', (e) => {
    e.stopPropagation();
    run();
  });
  return button;
}

function renderQueue(): void {
  const snapshot = state.view?.snapshot;
  const list = $('queue');
  const items = snapshot?.queue.items ?? [];
  const perms = state.view?.perms;
  const online = state.view?.status === 'online';
  const canQueue = online && !!perms?.queue;
  const canPlay = canQueue && !!perms?.control;
  const currentId = snapshot?.playback.timeline.item;
  $('queue-count').textContent = items.length > 0 ? String(items.length) : '';
  $('queue-empty').hidden = items.length > 0 || !snapshot;
  list.replaceChildren(
    ...items.map((item, index) => {
      const li = document.createElement('li');
      li.dataset.id = item.id;
      li.classList.toggle('current', item.id === currentId);
      li.draggable = canQueue;
      const handle = document.createElement('span');
      handle.className = 'q-handle';
      handle.innerHTML = canQueue ? icon('drag') : '';
      const text = document.createElement('div');
      text.className = 'q-text';
      const title = document.createElement('div');
      title.className = 'q-title';
      title.textContent = item.title || item.locator;
      title.title = title.textContent;
      const meta = document.createElement('div');
      meta.className = 'q-meta ph-dim ph-small';
      meta.textContent = [item.live ? t('live') : item.duration > 0 ? formatTime(item.duration) : '', memberName(item.added_by)]
        .filter(Boolean)
        .join(' · ');
      text.append(title, meta);
      const actions = document.createElement('span');
      actions.className = 'q-actions';
      actions.append(
        queueButton('play', t('playItem'), !canPlay || item.id === currentId, () =>
          void command({ type: 'queue_play', item: item.id }),
        ),
        queueButton('up', t('moveUp'), !canQueue || index === 0, () =>
          void command({ type: 'queue_move', item: item.id, index: index - 1 }),
        ),
        queueButton('down', t('moveDown'), !canQueue || index === items.length - 1, () =>
          void command({ type: 'queue_move', item: item.id, index: index + 1 }),
        ),
        queueButton('remove', t('removeItem'), !canQueue, () => void command({ type: 'queue_remove', item: item.id })),
      );
      li.append(handle, text, actions);
      li.addEventListener('dragstart', (e) => {
        dragId = item.id ?? null;
        li.classList.add('dragging');
        e.dataTransfer?.setData('text/plain', item.id ?? '');
      });
      li.addEventListener('dragend', () => {
        dragId = null;
        li.classList.remove('dragging');
        for (const el of list.querySelectorAll('.drop-above, .drop-below')) {
          el.classList.remove('drop-above', 'drop-below');
        }
      });
      li.addEventListener('dragover', (e) => {
        if (!dragId || dragId === item.id) {
          return;
        }
        e.preventDefault();
        const rect = li.getBoundingClientRect();
        const below = e.clientY > rect.top + rect.height / 2;
        li.classList.toggle('drop-below', below);
        li.classList.toggle('drop-above', !below);
      });
      li.addEventListener('dragleave', () => li.classList.remove('drop-above', 'drop-below'));
      li.addEventListener('drop', (e) => {
        e.preventDefault();
        const from = items.findIndex((i) => i.id === dragId);
        if (!dragId || from < 0) {
          return;
        }
        const below = li.classList.contains('drop-below');
        let to = index + (below ? 1 : 0);
        if (from < to) {
          to--;
        }
        li.classList.remove('drop-above', 'drop-below');
        if (to !== from) {
          void command({ type: 'queue_move', item: dragId, index: to });
        }
      });
      return li;
    }),
  );
}

function choiceLabel(choice: AddChoice): string {
  switch (choice) {
    case 'end':
      return t('actionEnd');
    case 'next':
      return t('actionNext');
    case 'play':
      return t('actionPlay');
    case 'playlist':
      return t('actionPlaylist');
    case 'playlist-next':
      return t('actionPlaylistNext');
  }
}

function renderTab(): void {
  const tab = state.tab;
  const parsed = tab?.parsed;
  const select = $<HTMLSelectElement>('add-mode');
  const button = $<HTMLButtonElement>('add-default');
  const perms = state.rooms.find((r) => r.key === state.room)?.perms ?? state.view?.perms;
  const choices: AddChoice[] = [];
  if (parsed?.item || !parsed) {
    choices.push('end', 'next', 'play');
  }
  if (parsed?.playlist) {
    choices.push('playlist', 'playlist-next');
  }
  if (!choices.includes(state.choice)) {
    state.choice = choices[0] ?? 'end';
  }
  select.replaceChildren(
    ...choices.map((c) => {
      const option = document.createElement('option');
      option.value = c;
      option.textContent = choiceLabel(c);
      option.selected = c === state.choice;
      option.disabled = perms ? !perms.queue || (c === 'play' && !perms.control) : false;
      return option;
    }),
  );
  $('tab-title').textContent = tab ? tab.hints?.title || tab.title || tab.url : '';
  $('tab-title').title = tab?.url ?? '';
  if (!tab || !/^https?:/.test(tab.url)) {
    button.textContent = t('noMediaInTab');
    button.disabled = true;
    select.disabled = true;
    return;
  }
  select.disabled = false;
  button.disabled = perms ? !perms.queue || (state.choice === 'play' && !perms.control) : false;
  button.textContent = parsed ? choiceLabel(state.choice) : t('addAnyway');
  if (!parsed && !$('status').textContent) {
    setStatus(t('unsupportedPage'));
  }
}

async function command(message: Record<string, unknown>): Promise<void> {
  const reply = await request<Reply>({ type: 'command', key: state.room, message });
  if (!reply.ok) {
    setStatus(errorText(reply.code), 'error');
  }
}

async function addFromTab(options: { allowDuplicates?: boolean } = {}): Promise<void> {
  const tab = state.tab;
  if (!tab) {
    return;
  }
  state.lastAdd = options;
  const choice = state.choice;
  const playlist = choice === 'playlist' || choice === 'playlist-next';
  const mode: InsertMode = choice === 'playlist' ? 'end' : choice === 'playlist-next' ? 'next' : choice;
  const button = $<HTMLButtonElement>('add-default');
  button.disabled = true;
  setStatus(t('working'));
  try {
    const result = await request<OperationResult>({
      type: 'add',
      url: tab.url,
      mode,
      room: state.room,
      playlist,
      hints: playlist ? undefined : tab.hints,
      allowDuplicates: options.allowDuplicates,
      anyPage: !tab.parsed,
    });
    if (!result.ok && result.code === 'duplicate' && !playlist) {
      setStatus(resultMessage(result), 'error', { label: t('addAgain'), run: () => void addFromTab({ allowDuplicates: true }) });
    } else {
      setStatus(resultMessage(result), result.ok ? 'ok' : 'error');
    }
  } finally {
    button.disabled = false;
    renderTab();
  }
}

function watch(): void {
  if (!port) {
    return;
  }
  state.view = null;
  if (state.room) {
    port.postMessage({ type: 'watch', key: state.room });
  }
  render();
}

function render(): void {
  renderRooms();
  renderConnection();
  renderNow();
  renderQueue();
  renderTab();
}

async function activeTab(): Promise<chrome.tabs.Tab | undefined> {
  const forced = __DEV__ ? Number(new URLSearchParams(location.search).get('tab')) : 0;
  if (forced > 0) {
    return ext.tabs.get(forced);
  }
  const [tab] = await ext.tabs.query({ active: true, currentWindow: true });
  return tab;
}

async function loadTab(): Promise<void> {
  const tab = await activeTab();
  if (!tab?.url) {
    state.tab = null;
    return;
  }
  const enabled = state.settings?.enabledProviders;
  state.tab = { id: tab.id, url: tab.url, title: tab.title ?? '', parsed: parseMedia(tab.url, enabled) };
  if (tab.id !== undefined && state.tab.parsed) {
    try {
      const hints = (await Promise.race([
        ext.tabs.sendMessage(tab.id, { type: 'tab:hints' }),
        new Promise((resolve) => setTimeout(() => resolve(undefined), 500)),
      ])) as PageHints | undefined;
      state.tab.hints = hints;
    } catch {
      state.tab.hints = undefined;
    }
  }
}

function bindStatic(): void {
  $('open-settings').innerHTML = icon('settings');
  $('ctl-back').innerHTML = icon('back10');
  $('ctl-fwd').innerHTML = icon('fwd10');
  $('ctl-next').innerHTML = icon('next');
  $('open-settings').addEventListener('click', () => void ext.runtime.openOptionsPage().then(() => window.close()));
  $('pair-button').addEventListener('click', () => void ext.runtime.openOptionsPage().then(() => window.close()));
  $<HTMLSelectElement>('room-select').addEventListener('change', (e) => {
    state.room = (e.target as HTMLSelectElement).value;
    void request({ type: 'settings:set', changes: { defaultRoom: state.room } });
    setStatus('');
    watch();
  });
  $<HTMLSelectElement>('add-mode').addEventListener('change', (e) => {
    state.choice = (e.target as HTMLSelectElement).value as AddChoice;
    renderTab();
  });
  $('add-default').addEventListener('click', () => void addFromTab());
  $('ctl-toggle').addEventListener('click', () => {
    const item = current();
    const snapshot = state.view?.snapshot;
    if (!item || !snapshot) {
      return;
    }
    if (snapshot.playback.timeline.paused) {
      void command({ type: 'play', item: item.id });
    } else {
      const pos = positionAt(snapshot.playback.timeline, Date.now() + (state.view?.serverOffsetMs ?? 0));
      void command({ type: 'pause', item: item.id, pos });
    }
  });
  const seekBy = (delta: number) => {
    const item = current();
    const snapshot = state.view?.snapshot;
    if (!item || !snapshot) {
      return;
    }
    const pos = positionAt(snapshot.playback.timeline, Date.now() + (state.view?.serverOffsetMs ?? 0));
    void command({ type: 'seek', item: item.id, pos: Math.max(0, Math.min(item.duration, pos + delta)) });
  };
  $('ctl-back').addEventListener('click', () => seekBy(-10));
  $('ctl-fwd').addEventListener('click', () => seekBy(10));
  $('ctl-next').addEventListener('click', () => {
    const item = current();
    if (item) {
      void command({ type: 'queue_next', from: item.id });
    }
  });
  $('progress').addEventListener('click', (e) => {
    const item = current();
    if (!item || item.live || item.duration <= 0 || $('progress').classList.contains('disabled')) {
      return;
    }
    const rect = $('progress').getBoundingClientRect();
    const fraction = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
    void command({ type: 'seek', item: item.id, pos: fraction * item.duration });
  });
}

async function main(): Promise<void> {
  localize(document);
  bindStatic();
  const settings = await request<Reply<Settings>>({ type: 'settings:get' });
  state.settings = settings.value ?? null;
  applyTheme(state.settings?.theme ?? 'system');
  state.choice = state.settings?.defaultMode ?? 'end';
  const rooms = await request<Reply<RoomSummary[]>>({ type: 'rooms' });
  state.rooms = rooms.value ?? [];
  const usable = state.rooms.filter((r) => !r.invalid);
  state.room = state.rooms.some((r) => r.key === state.settings?.defaultRoom)
    ? state.settings!.defaultRoom
    : (usable[0]?.key ?? state.rooms[0]?.key ?? '');
  await loadTab();
  port = ext.runtime.connect({ name: POPUP_PORT });
  port.onMessage.addListener((message: { type: string; view?: LiveView; rooms?: RoomSummary[]; settings?: Settings }) => {
    if (message.type === 'view' && message.view && message.view.key === state.room) {
      state.view = message.view;
      renderConnection();
      renderNow();
      renderQueue();
      renderTab();
    } else if (message.type === 'rooms' && message.rooms) {
      state.rooms = message.rooms;
      if (message.settings) {
        state.settings = message.settings;
      }
      if (!state.rooms.some((r) => r.key === state.room)) {
        state.room = state.rooms[0]?.key ?? '';
        watch();
        return;
      }
      renderRooms();
      renderConnection();
      renderTab();
    }
  });
  watch();
}

void main();
