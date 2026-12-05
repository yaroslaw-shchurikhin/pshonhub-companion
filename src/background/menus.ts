import { ext, t } from '../browser/api';
import type { InsertMode } from '../core/protocol';
import { documentPatterns, linkPatterns } from '../providers/registry';
import type { Settings } from '../settings/settings';
import type { RoomSummary } from './hub';

export type MenuAction =
  | { kind: 'add'; target: 'link' | 'page'; mode: InsertMode; playlist: boolean }
  | { kind: 'room'; key: string };

const MODES: { mode: InsertMode; link: string; page: string }[] = [
  { mode: 'end', link: 'menuLinkEnd', page: 'menuPageEnd' },
  { mode: 'next', link: 'menuLinkNext', page: 'menuPageNext' },
  { mode: 'play', link: 'menuLinkPlay', page: 'menuPagePlay' },
];

const PLAYLIST_PATTERNS = ['*://www.youtube.com/*list=*', '*://youtube.com/*list=*', '*://m.youtube.com/*list=*'];

export function parseMenuId(id: string | number): MenuAction | null {
  const text = String(id);
  const room = /^room-(?:link|page):(.+)$/.exec(text);
  if (room) {
    return { kind: 'room', key: room[1]! };
  }
  const add = /^(link|page)-(end|next|play|playlist)$/.exec(text);
  if (!add) {
    return null;
  }
  const playlist = add[2] === 'playlist';
  return { kind: 'add', target: add[1] as 'link' | 'page', mode: playlist ? 'end' : (add[2] as InsertMode), playlist };
}

function create(properties: chrome.contextMenus.CreateProperties): Promise<void> {
  return new Promise((resolve) => {
    ext.contextMenus.create(properties, () => {
      void ext.runtime.lastError;
      resolve();
    });
  });
}

let building: Promise<void> = Promise.resolve();

export function rebuildMenus(settings: Settings, rooms: RoomSummary[]): Promise<void> {
  building = building.then(() => build(settings, rooms)).catch(() => undefined);
  return building;
}

async function build(settings: Settings, rooms: RoomSummary[]): Promise<void> {
  await ext.contextMenus.removeAll();
  const enabled = settings.enabledProviders;
  if (enabled.length === 0) {
    return;
  }
  const links = linkPatterns(enabled);
  const docs = documentPatterns(enabled);
  const youtube = enabled.includes('youtube');
  for (const { mode, link } of MODES) {
    await create({ id: `link-${mode}`, title: t(link), contexts: ['link'], targetUrlPatterns: links });
  }
  if (youtube) {
    await create({ id: 'link-playlist', title: t('menuLinkPlaylist'), contexts: ['link'], targetUrlPatterns: PLAYLIST_PATTERNS });
  }
  for (const { mode, page } of MODES) {
    await create({ id: `page-${mode}`, title: t(page), contexts: ['page', 'video'], documentUrlPatterns: docs });
  }
  if (youtube) {
    await create({
      id: 'page-playlist',
      title: t('menuPagePlaylist'),
      contexts: ['page', 'video'],
      documentUrlPatterns: PLAYLIST_PATTERNS,
    });
  }
  const usable = rooms.filter((r) => !r.invalid);
  if (usable.length < 2) {
    return;
  }
  const current = usable.some((r) => r.key === settings.defaultRoom) ? settings.defaultRoom : usable[0]!.key;
  await create({ id: 'sep-link', type: 'separator', contexts: ['link'], targetUrlPatterns: links });
  for (const room of usable) {
    await create({
      id: `room-link:${room.key}`,
      type: 'radio',
      checked: room.key === current,
      title: t('menuRoom', room.name),
      contexts: ['link'],
      targetUrlPatterns: links,
    });
  }
  await create({ id: 'sep-page', type: 'separator', contexts: ['page', 'video'], documentUrlPatterns: docs });
  for (const room of usable) {
    await create({
      id: `room-page:${room.key}`,
      type: 'radio',
      checked: room.key === current,
      title: t('menuRoom', room.name),
      contexts: ['page', 'video'],
      documentUrlPatterns: docs,
    });
  }
}
