import { LIMITS, type MediaItem } from '../../core/protocol';
import { truncate, type ProviderAdapter } from '../types';

export const MEDIA_EXTENSIONS = [
  '.mp4',
  '.m4v',
  '.mkv',
  '.webm',
  '.mov',
  '.avi',
  '.ts',
  '.m3u8',
  '.m3u',
  '.mpd',
  '.mp3',
  '.m4a',
  '.aac',
  '.ogg',
  '.opus',
  '.flac',
  '.wav',
] as const;

const SITES = [
  'vimeo.com',
  'x.com',
  'twitter.com',
  'vk.com',
  'vk.ru',
  'vkvideo.ru',
  'rutube.ru',
  'ok.ru',
  'dailymotion.com',
  'reddit.com',
  'kick.com',
  'bilibili.com',
  'tiktok.com',
  'streamable.com',
  'soundcloud.com',
  'bandcamp.com',
  'nicovideo.jp',
  'coub.com',
] as const;

const HOSTS = SITES.flatMap((site) => [site, `*.${site}`]);

function hostMatches(host: string): boolean {
  const h = host.toLowerCase();
  return SITES.some((site) => h === site || h.endsWith(`.${site}`));
}

export function isMediaFile(url: URL): boolean {
  const path = url.pathname.toLowerCase();
  return MEDIA_EXTENSIONS.some((ext) => path.endsWith(ext));
}

function fileTitle(url: URL): string {
  const parts = url.pathname.split('/').filter((p) => p.length > 0);
  const last = parts[parts.length - 1];
  if (!last) {
    return url.hostname;
  }
  try {
    return decodeURIComponent(last);
  } catch {
    return last;
  }
}

function pageTitle(url: URL): string {
  const path = url.pathname === '/' ? '' : url.pathname;
  return `${url.hostname.replace(/^www\./, '')}${path}`;
}

function isHttp(url: URL): boolean {
  return url.protocol === 'http:' || url.protocol === 'https:';
}

export function webItem(url: URL): MediaItem {
  const locator = url.toString().split('#')[0]!;
  if (isMediaFile(url)) {
    return { source: 'direct', locator, title: truncate(fileTitle(url), LIMITS.title), duration: 0, live: false };
  }
  return { source: 'web', locator, title: truncate(pageTitle(url), LIMITS.title), duration: 0, live: false };
}

export const web: ProviderAdapter = {
  id: 'web',
  label: 'Other sites',
  hosts: HOSTS,
  linkPatterns: MEDIA_EXTENSIONS.flatMap((ext) => [`*://*/*${ext}`, `*://*/*${ext}?*`]),
  parse(url) {
    if (!isHttp(url) || url.username || url.password) {
      return null;
    }
    if (!isMediaFile(url) && !hostMatches(url.hostname)) {
      return null;
    }
    if (!isMediaFile(url) && (url.pathname === '/' || url.pathname === '')) {
      return null;
    }
    return { provider: 'web', item: webItem(url) };
  },
};
