import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer as createHttpServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import { connect, type AddressInfo, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const VIDEOS: Record<string, { title: string; author: string; seconds: number }> = {
  aaaaaaaaaa1: { title: 'Fixture video one', author: 'Fixture Channel', seconds: 101 },
  aaaaaaaaaa2: { title: 'Fixture video two', author: 'Fixture Channel', seconds: 102 },
  aaaaaaaaaa3: { title: 'Fixture video three', author: 'Fixture Channel', seconds: 103 },
  aaaaaaaaaa4: { title: 'Fixture video four', author: 'Fixture Channel', seconds: 104 },
  aaaaaaaaaa5: { title: 'Fixture video five', author: 'Fixture Channel', seconds: 105 },
  shortshort1: { title: 'Fixture short', author: 'Short Channel', seconds: 30 },
};

export const PLAYLIST_ID = 'PLfixture000000000001';
export const PLAYLIST_SIZE = 7;
const PLAYLIST_FIRST_PAGE = 4;
const API_KEY = 'fixture-key';

export function playlistVideoId(index: number): string {
  return `plv${String(index).padStart(8, '0')}`;
}

function videoMeta(id: string) {
  return VIDEOS[id] ?? { title: `Video ${id}`, author: 'Fixture Channel', seconds: 100 };
}

function playlistRenderer(index: number) {
  return {
    playlistVideoRenderer: {
      videoId: playlistVideoId(index),
      title: { runs: [{ text: `Playlist video ${index}` }] },
      lengthSeconds: String(60 + index),
      shortBylineText: { runs: [{ text: 'Playlist Channel' }] },
    },
  };
}

function lockupRenderer(index: number) {
  return {
    lockupViewModel: {
      contentId: playlistVideoId(index),
      contentType: 'LOCKUP_CONTENT_TYPE_VIDEO',
      contentImage: {
        thumbnailViewModel: {
          overlays: [{ thumbnailBottomOverlayViewModel: { badges: [{ thumbnailBadgeViewModel: { text: `1:${String(index).padStart(2, '0')}` } }] } }],
        },
      },
      metadata: {
        lockupMetadataViewModel: {
          title: { content: `Playlist video ${index}` },
          metadata: { contentMetadataViewModel: { metadataRows: [{ metadataParts: [{ text: { content: 'Playlist Channel' } }] }] } },
        },
      },
    },
  };
}

const SPA_SCRIPT = `
const VIDEOS = ${JSON.stringify(VIDEOS)};
function meta(id) { return VIDEOS[id] || { title: 'Video ' + id, author: 'Fixture Channel', seconds: 100 }; }
function render() {
  const app = document.querySelector('ytd-app');
  const params = new URLSearchParams(location.search);
  const path = location.pathname;
  app.replaceChildren();
  if (path === '/watch') {
    const m = meta(params.get('v'));
    document.title = m.title + ' - YouTube';
    const player = document.createElement('div');
    player.id = 'movie_player';
    app.append(player);
    const build = () => {
      const md = document.createElement('ytd-watch-metadata');
      md.innerHTML = '<h1>' + m.title + '</h1><div id="owner"><div id="channel-name"><a href="#">' + m.author + '</a></div><button>Subscribe</button></div>';
      app.append(md);
    };
    const delay = Number(params.get('delay') || 0);
    if (delay > 0) setTimeout(build, delay); else if (!params.has('nomount')) build();
  } else if (path.startsWith('/shorts/')) {
    const m = meta(path.slice(8));
    document.title = m.title + ' - YouTube';
    app.innerHTML = '<ytd-shorts><ytd-reel-video-renderer is-active><reel-action-bar-view-model><button>Like</button><button>Share</button></reel-action-bar-view-model></ytd-reel-video-renderer></ytd-shorts>';
  } else if (path === '/playlist') {
    document.title = 'Fixture playlist - YouTube';
    app.innerHTML = '<ytd-browse page-subtype="playlist"><div id="header" hidden><yt-page-header-renderer><yt-flexible-actions-view-model><button>Hidden</button></yt-flexible-actions-view-model></yt-page-header-renderer></div><yt-page-header-renderer><h1>Fixture playlist</h1><yt-flexible-actions-view-model><button>Play all</button></yt-flexible-actions-view-model></yt-page-header-renderer><ytd-playlist-header-renderer hidden><div class="metadata-action-bar"></div></ytd-playlist-header-renderer></ytd-browse>';
  } else {
    document.title = 'YouTube';
    app.innerHTML = '<div id="home">Home</div>';
  }
}
window.spaNavigate = (url) => {
  history.pushState({}, '', url);
  render();
  document.dispatchEvent(new Event('yt-navigate-finish'));
};
window.rerender = render;
window.addEventListener('popstate', render);
render();
`;

function youtubePage(url: URL): string {
  const id = url.searchParams.get('v');
  const player = id
    ? `<script>var ytInitialPlayerResponse = ${JSON.stringify({
        videoDetails: { videoId: id, title: videoMeta(id).title, author: videoMeta(id).author, lengthSeconds: String(videoMeta(id).seconds), isLive: false },
      })};</script>`
    : '';
  const data =
    url.pathname === '/playlist'
      ? `<script>var ytInitialData = ${JSON.stringify({
          contents: [
            ...Array.from({ length: PLAYLIST_FIRST_PAGE }, (_, i) => lockupRenderer(i)),
            { continuationItemViewModel: { continuationCommand: { token: 'page2' } } },
          ],
        })};</script><script>ytcfg = {"INNERTUBE_API_KEY":"${API_KEY}","INNERTUBE_CLIENT_VERSION":"2.0"}</script>`
      : '';
  return `<!doctype html><html><head><title>YouTube</title></head><body><ytd-app></ytd-app>${player}${data}<script>${SPA_SCRIPT}</script></body></html>`;
}

function twitchPage(url: URL): string {
  const parts = url.pathname.split('/').filter(Boolean);
  const channel = parts[0] === 'videos' ? 'vodchannel' : (parts[0] ?? '');
  const title = parts[0] === 'videos' ? 'Fixture VOD' : 'Fixture stream';
  return `<!doctype html><html class="tw-root--theme-dark"><head><title>${channel} - Twitch</title></head><body>
<div class="channel-root"><h1 class="tw-title">${channel}</h1><p data-a-target="stream-title">${title}</p>
<div data-target="channel-header-right"><button data-a-target="follow-button">Follow</button></div></div></body></html>`;
}

function genericPage(url: URL): string {
  return `<!doctype html><html><head><title>Article on ${url.hostname}</title></head><body><h1>Article</h1>
<a id="yt" href="https://www.youtube.com/watch?v=aaaaaaaaaa4">YouTube link</a>
<a id="file" href="https://cdn.example.test/media/clip.mp4">Media file</a>
<a id="other" href="https://example.test/other">Other</a></body></html>`;
}

function send(res: ServerResponse, status: number, type: string, body: string): void {
  res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store' });
  res.end(body);
}

function app(req: IncomingMessage, res: ServerResponse, scheme: string, log: string[]): void {
  const target = req.url?.startsWith('http') ? new URL(req.url) : new URL(`${scheme}://${req.headers.host}${req.url ?? '/'}`);
  log.push(`${req.method} ${target.protocol}//${target.host}${target.pathname}`);
  const host = target.hostname;
  if (host === 'www.youtube.com' || host === 'youtube.com' || host === 'm.youtube.com') {
    if (target.pathname === '/oembed') {
      const id = new URL(target.searchParams.get('url') ?? '').searchParams.get('v') ?? '';
      send(res, 200, 'application/json', JSON.stringify({ title: videoMeta(id).title, author_name: videoMeta(id).author }));
      return;
    }
    if (target.pathname === '/youtubei/v1/browse' && req.method === 'POST') {
      const contents = Array.from({ length: PLAYLIST_SIZE - PLAYLIST_FIRST_PAGE }, (_, i) => playlistRenderer(PLAYLIST_FIRST_PAGE + i));
      send(res, 200, 'application/json', JSON.stringify({ onResponseReceivedActions: [{ appendContinuationItemsAction: { continuationItems: contents } }] }));
      return;
    }
    send(res, 200, 'text/html; charset=utf-8', youtubePage(target));
    return;
  }
  if (host === 'www.twitch.tv' || host === 'twitch.tv') {
    send(res, 200, 'text/html; charset=utf-8', twitchPage(target));
    return;
  }
  if (host.endsWith('.test')) {
    send(res, 200, 'text/html; charset=utf-8', genericPage(target));
    return;
  }
  send(res, 404, 'text/plain', 'blocked by fixture proxy');
}

const TLS_HOSTS = new Set(['www.youtube.com', 'youtube.com', 'm.youtube.com', 'www.twitch.tv', 'twitch.tv', 'example.test', 'cdn.example.test']);

export interface Fixtures {
  proxy: string;
  proxyPort: number;
  log: string[];
  close(): Promise<void>;
}

export async function startFixtures(): Promise<Fixtures> {
  const dir = mkdtempSync(join(tmpdir(), 'ph-fixtures-'));
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', join(dir, 'key.pem'), '-out', join(dir, 'cert.pem'), '-days', '2', '-subj', '/CN=pshonhub-fixtures'], { stdio: 'ignore' });
  const log: string[] = [];
  const tls = createHttpsServer({ key: readFileSync(join(dir, 'key.pem')), cert: readFileSync(join(dir, 'cert.pem')) }, (req, res) => app(req, res, 'https', log));
  await new Promise<void>((resolve) => tls.listen(0, '127.0.0.1', resolve));
  const tlsPort = (tls.address() as AddressInfo).port;
  const sockets = new Set<Socket>();
  const proxy = createHttpServer((req, res) => app(req, res, 'http', log));
  proxy.on('connection', (socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });
  proxy.on('connect', (req, client: Socket) => {
    const [host, port] = (req.url ?? '').split(':');
    if (!host || port !== '443' || !TLS_HOSTS.has(host)) {
      log.push(`CONNECT refused ${req.url}`);
      client.end('HTTP/1.1 403 Forbidden\r\n\r\n');
      return;
    }
    const upstream = connect(tlsPort, '127.0.0.1', () => {
      client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      upstream.pipe(client);
      client.pipe(upstream);
    });
    sockets.add(upstream);
    upstream.on('close', () => sockets.delete(upstream));
    upstream.on('error', () => client.destroy());
    client.on('error', () => upstream.destroy());
  });
  await new Promise<void>((resolve) => proxy.listen(0, '127.0.0.1', resolve));
  const proxyPort = (proxy.address() as AddressInfo).port;
  return {
    proxy: `127.0.0.1:${proxyPort}`,
    proxyPort,
    log,
    async close() {
      for (const socket of sockets) socket.destroy();
      await new Promise((r) => proxy.close(r));
      await new Promise((r) => tls.close(r));
      rmSync(dir, { recursive: true, force: true });
    },
  };
}
