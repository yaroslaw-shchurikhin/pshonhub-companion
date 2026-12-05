import type { MountPoint, PageHints, PageIntegration } from '../types';

function text(document: Document, selector: string): string {
  return document.querySelector(selector)?.textContent?.trim() ?? '';
}

function visible(root: ParentNode, ...selectors: string[]): Element | null {
  for (const selector of selectors) {
    for (const element of root.querySelectorAll(selector)) {
      if (element.getClientRects().length > 0) {
        return element;
      }
    }
  }
  return null;
}

function shortsMount(document: Document): MountPoint | null {
  const active = visible(document, 'ytd-reel-video-renderer[is-active]', 'ytd-shorts');
  const bar = active
    ? visible(active, 'reel-action-bar-view-model', '#actions')
    : visible(document, 'ytd-shorts reel-action-bar-view-model');
  return bar ? { parent: bar, before: bar.firstElementChild, variant: 'compact' } : null;
}

function watchMount(document: Document): MountPoint | null {
  const owner = visible(document, 'ytd-watch-metadata #owner');
  if (owner) {
    return { parent: owner, variant: 'inline' };
  }
  const buttons = visible(document, 'ytd-watch-metadata #top-level-buttons-computed');
  return buttons ? { parent: buttons, before: buttons.firstElementChild, variant: 'inline' } : null;
}

function playlistMount(document: Document): MountPoint | null {
  const header = visible(
    document,
    'ytd-browse[page-subtype="playlist"] yt-page-header-renderer yt-flexible-actions-view-model',
    'yt-page-header-renderer yt-flexible-actions-view-model',
    'ytd-playlist-header-renderer .metadata-action-bar',
    'ytd-playlist-header-renderer #top-level-buttons-computed',
  );
  return header ? { parent: header, variant: 'inline' } : null;
}

function playerLive(document: Document): boolean | undefined {
  const player = document.querySelector('#movie_player');
  if (!player) {
    return undefined;
  }
  return player.classList.contains('ytp-live');
}

export const youtubePage: PageIntegration = {
  navigationEvents: ['yt-navigate-finish'],
  findMount(document, location) {
    if (location.pathname.startsWith('/shorts/')) {
      return shortsMount(document);
    }
    if (location.pathname === '/watch') {
      return watchMount(document);
    }
    if (location.pathname === '/playlist') {
      return playlistMount(document);
    }
    return null;
  },
  readHints(document, location) {
    const hints: PageHints = {};
    if (location.pathname === '/watch') {
      hints.title = text(document, 'ytd-watch-metadata h1');
      hints.author = text(document, 'ytd-watch-metadata #owner #channel-name a');
      hints.live = playerLive(document);
      const video = document.querySelector<HTMLVideoElement>('#movie_player video');
      const ad = document.querySelector('#movie_player.ad-showing');
      if (video && !ad && Number.isFinite(video.duration) && video.duration > 0 && !hints.live) {
        hints.duration = Math.round(video.duration);
      }
    }
    if (!hints.title) {
      hints.title = document.title.replace(/^\(\d+\)\s*/, '').replace(/\s*-\s*YouTube$/, '');
    }
    return hints;
  },
};
