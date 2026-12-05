import { LIMITS, type MediaItem } from '../../core/protocol';
import { extractJsonAfter, textOf, walk } from '../json';
import { truncate, type PlaylistRef, type ProviderAdapter, type ProviderContext } from '../types';
import { youtubePage } from './page';

const HOSTS = [
  'www.youtube.com',
  'youtube.com',
  'm.youtube.com',
  'music.youtube.com',
  'youtu.be',
  'www.youtube-nocookie.com',
] as const;

const ID_CHARS = /^[A-Za-z0-9_-]+$/;
const PATH_PREFIXES = ['/shorts/', '/live/', '/embed/', '/v/'];

function isVideoId(id: string | null | undefined): id is string {
  return !!id && id.length === 11 && ID_CHARS.test(id);
}

function isYoutubeHost(host: string): boolean {
  const h = host.toLowerCase();
  return (HOSTS as readonly string[]).includes(h) || h === 'youtube-nocookie.com';
}

export function youtubeVideoId(url: URL): string | null {
  if (!isYoutubeHost(url.hostname)) {
    return null;
  }
  if (url.hostname.toLowerCase() === 'youtu.be') {
    const id = url.pathname.slice(1, 12);
    return isVideoId(id) ? id : null;
  }
  const v = url.searchParams.get('v');
  if (isVideoId(v)) {
    return v;
  }
  for (const prefix of PATH_PREFIXES) {
    if (url.pathname.startsWith(prefix)) {
      const id = url.pathname.slice(prefix.length, prefix.length + 11);
      return isVideoId(id) ? id : null;
    }
  }
  return null;
}

export function youtubePlaylistId(url: URL): string | null {
  if (!isYoutubeHost(url.hostname)) {
    return null;
  }
  const list = url.searchParams.get('list');
  return list && list.length <= 64 && ID_CHARS.test(list) ? list : null;
}

export function canonicalUrl(id: string): string {
  return `https://www.youtube.com/watch?v=${id}`;
}

export function thumbnailFor(id: string): string {
  return `https://i.ytimg.com/vi/${id}/mqdefault.jpg`;
}

function videoItem(id: string, title = '', author = '', duration = 0, live = false): MediaItem {
  return {
    source: 'youtube',
    locator: canonicalUrl(id),
    title: truncate(title, LIMITS.title),
    author: truncate(author, LIMITS.author),
    thumbnail: thumbnailFor(id),
    duration,
    live,
  };
}

function idFromLocator(locator: string): string | null {
  try {
    return youtubeVideoId(new URL(locator));
  } catch {
    return null;
  }
}

async function fetchText(context: ProviderContext, url: string, init?: RequestInit): Promise<string> {
  const response = await context.fetch(url, { credentials: 'include', signal: context.signal, ...init });
  if (!response.ok) {
    throw new Error(`HTTP ${response.status}`);
  }
  return response.text();
}

export function parseVideoDetails(html: string): Partial<MediaItem> | null {
  const player = extractJsonAfter(html, 'ytInitialPlayerResponse');
  const details =
    player && typeof player === 'object' ? (player as Record<string, unknown>).videoDetails : undefined;
  if (!details || typeof details !== 'object') {
    return null;
  }
  const d = details as Record<string, unknown>;
  const seconds = Number(d.lengthSeconds);
  return {
    title: typeof d.title === 'string' ? d.title : '',
    author: typeof d.author === 'string' ? d.author : '',
    duration: d.isLive === true || !Number.isFinite(seconds) ? 0 : seconds,
    live: d.isLive === true,
  };
}

async function describe(item: MediaItem, context: ProviderContext): Promise<MediaItem> {
  const id = idFromLocator(item.locator);
  if (!id) {
    return item;
  }
  try {
    const details = parseVideoDetails(await fetchText(context, canonicalUrl(id)));
    if (details?.title) {
      return videoItem(id, details.title, details.author, details.duration, details.live);
    }
  } catch {
    if (context.signal?.aborted) {
      throw new Error('aborted');
    }
  }
  const oembed = `https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(canonicalUrl(id))}`;
  const response = await context.fetch(oembed, { credentials: 'omit', signal: context.signal });
  if (!response.ok) {
    throw new Error(`HTTP ${response.status}`);
  }
  const data = (await response.json()) as Record<string, unknown>;
  return videoItem(id, String(data.title ?? ''), String(data.author_name ?? ''), item.duration, item.live);
}

function durationOf(text: string): number {
  const parts = text.split(':').map((p) => Number(p));
  if (parts.length === 0 || parts.some((p) => !Number.isFinite(p))) {
    return 0;
  }
  return parts.reduce((total, p) => total * 60 + p, 0);
}

interface PlaylistPage {
  items: MediaItem[];
  continuation: string | null;
}

function lockupItem(id: string, node: Record<string, unknown>): MediaItem {
  const metadata = (node.metadata as Record<string, unknown> | undefined)?.lockupMetadataViewModel as
    | Record<string, unknown>
    | undefined;
  let author = '';
  walk(metadata?.metadata, (key, child) => {
    if (key === 'text' && !author) {
      author = textOf(child);
    }
    return !author;
  });
  let duration = 0;
  walk(node.contentImage, (key, child) => {
    if (key === 'thumbnailBadgeViewModel' && !duration) {
      const text = textOf(child.text);
      duration = /^\d+(:\d{2}){1,2}$/.test(text) ? durationOf(text) : 0;
    }
    return true;
  });
  return videoItem(id, textOf(metadata?.title), author, duration, false);
}

export function parsePlaylistData(data: unknown): PlaylistPage {
  const items: MediaItem[] = [];
  const seen = new Set<string>();
  let continuation: string | null = null;
  walk(data, (key, node) => {
    if (key === 'playlistVideoRenderer' || key === 'playlistPanelVideoRenderer') {
      const id = node.videoId;
      if (isVideoId(typeof id === 'string' ? id : null) && !seen.has(id as string)) {
        seen.add(id as string);
        const seconds = Number(node.lengthSeconds);
        const duration = Number.isFinite(seconds) && seconds > 0 ? seconds : durationOf(textOf(node.lengthText));
        const author = textOf(node.shortBylineText) || textOf(node.longBylineText);
        items.push(videoItem(id as string, textOf(node.title), author, duration, false));
      }
      return false;
    }
    if (key === 'lockupViewModel') {
      const id = node.contentId;
      if (node.contentType === 'LOCKUP_CONTENT_TYPE_VIDEO' && isVideoId(typeof id === 'string' ? id : null) && !seen.has(id as string)) {
        seen.add(id as string);
        items.push(lockupItem(id as string, node));
      }
      return false;
    }
    if (key === 'continuationCommand' && typeof node.token === 'string' && !continuation) {
      continuation = node.token;
    }
    return true;
  });
  return { items, continuation };
}

function config(html: string, name: string): string | null {
  const match = new RegExp(`"${name}":"([^"]+)"`).exec(html);
  return match ? match[1]! : null;
}

async function expandPlaylist(playlist: PlaylistRef, context: ProviderContext, limit: number): Promise<MediaItem[]> {
  const html = await fetchText(context, `https://www.youtube.com/playlist?list=${playlist.id}`);
  let page = parsePlaylistData(extractJsonAfter(html, 'ytInitialData'));
  const items = [...page.items];
  const key = config(html, 'INNERTUBE_API_KEY');
  const clientVersion = config(html, 'INNERTUBE_CLIENT_VERSION');
  while (items.length < limit && page.continuation && key && clientVersion) {
    const response = await context.fetch(`https://www.youtube.com/youtubei/v1/browse?key=${key}&prettyPrint=false`, {
      method: 'POST',
      credentials: 'include',
      signal: context.signal,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        context: { client: { clientName: 'WEB', clientVersion } },
        continuation: page.continuation,
      }),
    });
    if (!response.ok) {
      break;
    }
    page = parsePlaylistData(await response.json());
    const known = new Set(items.map((i) => i.locator));
    const fresh = page.items.filter((i) => !known.has(i.locator));
    if (fresh.length === 0) {
      break;
    }
    items.push(...fresh);
  }
  if (items.length === 0) {
    const watch = await fetchText(context, `https://www.youtube.com/watch?list=${playlist.id}`);
    items.push(...parsePlaylistData(extractJsonAfter(watch, 'ytInitialData')).items);
  }
  return items.slice(0, limit);
}

export const youtube: ProviderAdapter = {
  id: 'youtube',
  label: 'YouTube',
  hosts: HOSTS,
  parse(url) {
    if (!isYoutubeHost(url.hostname)) {
      return null;
    }
    const id = youtubeVideoId(url);
    const list = youtubePlaylistId(url);
    if (!id && !list) {
      return null;
    }
    return {
      provider: 'youtube',
      item: id ? videoItem(id) : undefined,
      playlist: list ? { id: list, url: `https://www.youtube.com/playlist?list=${list}` } : undefined,
    };
  },
  describe,
  expandPlaylist,
  page: youtubePage,
};
