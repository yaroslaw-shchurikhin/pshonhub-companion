import type { MediaItem } from '../../core/protocol';
import type { MountPoint, PageHints, ProviderAdapter } from '../types';

const HOSTS = ['www.twitch.tv', 'twitch.tv', 'm.twitch.tv', 'clips.twitch.tv'] as const;
const NAME = /^[A-Za-z0-9_-]{1,100}$/;
const RESERVED = new Set([
  'directory',
  'settings',
  'search',
  'p',
  'downloads',
  'jobs',
  'subscriptions',
  'inventory',
  'wallet',
  'drops',
  'friends',
  'messages',
  'turbo',
  'prime',
  'store',
  'login',
  'signup',
]);

export function twitchCanonical(url: URL): { locator: string; channel?: string; kind: 'live' | 'video' | 'clip' } | null {
  const host = url.hostname.toLowerCase();
  const parts = url.pathname.split('/').filter((p) => p.length > 0);
  if (host === 'clips.twitch.tv') {
    return parts[0] && NAME.test(parts[0]) ? { locator: `https://clips.twitch.tv/${parts[0]}`, kind: 'clip' } : null;
  }
  if (host !== 'twitch.tv' && host !== 'www.twitch.tv' && host !== 'm.twitch.tv') {
    return null;
  }
  const [first, second, third] = parts;
  if (!first) {
    return null;
  }
  if (first === 'videos' && second && NAME.test(second)) {
    return { locator: `https://www.twitch.tv/videos/${second}`, kind: 'video' };
  }
  if (second === 'clip' && third && NAME.test(third)) {
    return { locator: `https://clips.twitch.tv/${third}`, kind: 'clip' };
  }
  if (RESERVED.has(first.toLowerCase()) || !NAME.test(first)) {
    return null;
  }
  if (second) {
    return null;
  }
  const channel = first.toLowerCase();
  return { locator: `https://www.twitch.tv/${channel}`, channel, kind: 'live' };
}

function text(document: Document, selector: string): string {
  return document.querySelector(selector)?.textContent?.trim() ?? '';
}

function readHints(document: Document): PageHints {
  const hints: PageHints = {};
  const streamTitle = text(document, '[data-a-target="stream-title"]');
  const channel = text(document, '[data-a-target="stream-info-card-component"] h1') || text(document, 'h1.tw-title');
  if (streamTitle) {
    hints.title = channel && !streamTitle.includes(channel) ? `${channel} — ${streamTitle}` : streamTitle;
  }
  if (channel) {
    hints.author = channel;
  }
  if (!hints.title) {
    hints.title = document.title.replace(/\s*-\s*Twitch$/, '');
  }
  const video = document.querySelector<HTMLVideoElement>('video');
  if (video && Number.isFinite(video.duration) && video.duration > 0) {
    hints.duration = Math.round(video.duration);
  }
  return hints;
}

function findMount(document: Document): MountPoint | null {
  const follow =
    document.querySelector('[data-target="channel-header-right"]') ??
    document.querySelector('[data-a-target="follow-button"]')?.closest('div[class]')?.parentElement ??
    document.querySelector('[data-a-target="unfollow-button"]')?.closest('div[class]')?.parentElement;
  return follow ? { parent: follow, before: follow.firstElementChild, variant: 'inline' } : null;
}

export const twitch: ProviderAdapter = {
  id: 'twitch',
  label: 'Twitch',
  hosts: HOSTS,
  parse(url) {
    const canonical = twitchCanonical(url);
    if (!canonical) {
      return null;
    }
    const item: MediaItem = {
      source: 'twitch',
      locator: canonical.locator,
      title: '',
      author: canonical.channel ?? '',
      thumbnail: canonical.channel
        ? `https://static-cdn.jtvnw.net/previews-ttv/live_user_${canonical.channel}-320x180.jpg`
        : '',
      duration: 0,
      live: canonical.kind === 'live',
    };
    return { provider: 'twitch', item };
  },
  page: {
    findMount,
    readHints,
  },
};
