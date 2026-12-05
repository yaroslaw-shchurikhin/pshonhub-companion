import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { MemoryCredentialStore } from '../../src/auth/credentials';
import { Hub, type LiveView } from '../../src/background/hub';
import { Operations } from '../../src/background/operations';
import { CompanionError } from '../../src/core/errors';
import type { SettingsStorage } from '../../src/settings/settings';
import { NativeClient, serverAvailable, startServer, until, type RunningServer } from './server';

class MemorySettings implements SettingsStorage {
  data: Record<string, unknown> = {};
  async get(key: string) {
    return key in this.data ? { [key]: this.data[key] } : {};
  }
  async set(items: Record<string, unknown>) {
    Object.assign(this.data, JSON.parse(JSON.stringify(items)));
  }
}

function playerResponse(id: string, title: string, seconds: number, live = false): string {
  const details = { videoId: id, title, author: 'Channel', lengthSeconds: String(seconds), isLive: live };
  return `<html><script>var ytInitialPlayerResponse = ${JSON.stringify({ videoDetails: details })};</script></html>`;
}

function playlistPage(count: number): string {
  const contents = Array.from({ length: count }, (_, i) => ({
    playlistVideoRenderer: {
      videoId: `vid${String(i).padStart(8, '0')}`,
      title: { runs: [{ text: `Video ${i}` }] },
      lengthSeconds: String(60 + i),
      shortBylineText: { runs: [{ text: 'Author' }] },
    },
  }));
  return `<script>var ytInitialData = ${JSON.stringify({ contents })};</script>`;
}

const fakeFetch = async (url: string): Promise<Response> => {
  const u = new URL(url);
  if (u.pathname === '/watch' && u.searchParams.get('v')) {
    const id = u.searchParams.get('v')!;
    return new Response(playerResponse(id, `Title ${id}`, 635, id === 'liveliveliv'));
  }
  if (u.pathname === '/playlist') {
    return new Response(playlistPage(120));
  }
  return new Response('not found', { status: 404 });
};

function makeHub(extra: Partial<ConstructorParameters<typeof Hub>[0]> = {}) {
  const credentials = new MemoryCredentialStore();
  const settings = new MemorySettings();
  const hub = new Hub({
    credentials,
    settings,
    version: '0.1.0',
    idleMs: 200,
    reconnectDelaysMs: [100, 200],
    ...extra,
  });
  const ops = new Operations({ hub, fetch: fakeFetch as never });
  return { hub, ops, credentials, settings };
}

const run = serverAvailable() ? describe : describe.skip;

run('extension against the PshonHub server', () => {
  let server: RunningServer;
  const cleanups: (() => void)[] = [];

  beforeAll(async () => {
    server = await startServer({ rooms: ['main:Main room'] });
  });

  afterAll(async () => {
    await server?.dispose();
  });

  afterEach(() => {
    while (cleanups.length > 0) {
      cleanups.pop()!();
    }
  });

  async function native(name: string): Promise<NativeClient> {
    const client = await NativeClient.connect(server.url, name);
    cleanups.push(() => client.close());
    return client;
  }

  it('pairs with a code and adds a video, playlist and duplicate', async () => {
    const owner = await native('Owner');
    const room = await owner.createRoom();
    const { hub, ops } = makeHub();
    cleanups.push(() => hub.shutdown());

    const code = await owner.pairingCode();
    const link = `pshonhub://pair?server=${encodeURIComponent(server.url)}&code=${code}`;
    const summary = await hub.pair('', link);
    expect(summary.room).toBe(room);
    expect((await hub.settings()).defaultRoom).toBe(summary.key);
    await until(() => owner.members().some((m) => m.companion === true && m.name === 'Owner (браузер)'));

    const added = await ops.add({ url: 'https://youtu.be/aqz-KE-bpKQ?t=10' });
    expect(added).toMatchObject({ ok: true, added: 1 });
    await until(() => owner.lastQueue().length === 1);
    const item = owner.lastQueue()[0]!;
    expect(item).toMatchObject({
      source: 'youtube',
      locator: 'https://www.youtube.com/watch?v=aqz-KE-bpKQ',
      title: 'Title aqz-KE-bpKQ',
      duration: 635,
      live: false,
    });

    const duplicate = await ops.add({ url: 'https://www.youtube.com/watch?v=aqz-KE-bpKQ', mode: 'next' });
    expect(duplicate).toMatchObject({ ok: false, code: 'duplicate' });
    const forced = await ops.add({ url: 'https://www.youtube.com/watch?v=aqz-KE-bpKQ', mode: 'end', allowDuplicates: true });
    expect(forced).toMatchObject({ ok: true, added: 1 });

    const playlist = await ops.add({ url: 'https://www.youtube.com/playlist?list=PL0123456789', playlist: true, mode: 'next' });
    expect(playlist).toMatchObject({ ok: true, added: 120 });
    await until(() => owner.lastQueue().length === 122);
    const titles = owner.lastQueue().map((i) => i.title);
    expect(titles[1]).toBe('Video 0');
    expect(titles[50]).toBe('Video 49');
    expect(titles[51]).toBe('Video 50');
    expect(titles[120]).toBe('Video 119');

    const live = await ops.add({ url: 'https://www.youtube.com/live/liveliveliv', mode: 'play' });
    expect(live.ok).toBe(true);
    await until(() => owner.lastQueue().some((i) => i.live === true));
  });

  it('coalesces repeated clicks into one operation', async () => {
    const owner = await native('Owner');
    await owner.createRoom();
    const { hub, ops } = makeHub();
    cleanups.push(() => hub.shutdown());
    await hub.pair(server.url, await owner.pairingCode());
    const results = await Promise.all([
      ops.add({ url: 'https://www.twitch.tv/somechannel' }),
      ops.add({ url: 'https://www.twitch.tv/somechannel' }),
      ops.add({ url: 'https://www.twitch.tv/somechannel' }),
    ]);
    expect(results.every((r) => r.ok)).toBe(true);
    await until(() => owner.lastQueue().length === 1);
    await new Promise((r) => setTimeout(r, 200));
    expect(owner.lastQueue()).toHaveLength(1);
    expect(owner.lastQueue()[0]).toMatchObject({ source: 'twitch', live: true, locator: 'https://www.twitch.tv/somechannel' });
  });

  it('applies room permissions and follows changes by the owner', async () => {
    const owner = await native('Owner');
    const room = await owner.createRoom({ everyone_controls: false });
    const guest = await native('Guest');
    await guest.join(room);
    const { hub, ops } = makeHub();
    cleanups.push(() => hub.shutdown());
    const summary = await hub.pair(server.url, await guest.pairingCode());

    const denied = await ops.add({ url: 'https://vimeo.com/76979871' });
    expect(denied).toMatchObject({ ok: false, code: 'permission_denied' });

    const companion = owner.members().find((m) => m.companion === true)!;
    owner.send({ type: 'set_permissions', member: companion.id, perms: { control: false, queue: true } });
    await until(() => owner.members().some((m) => m.id === companion.id && (m.perms as { queue: boolean }).queue));
    await new Promise((r) => setTimeout(r, 300));
    const allowed = await ops.add({ url: 'https://vimeo.com/76979871' });
    expect(allowed).toMatchObject({ ok: true, added: 1 });
    expect(hub.cachedPermissions(summary.key)).toEqual({ control: false, queue: true });

    const playNow = await ops.add({ url: 'https://vimeo.com/1', mode: 'play' });
    expect(playNow).toMatchObject({ ok: false, code: 'permission_denied' });
    await expect(hub.command(summary.key, { type: 'pause', item: 'i1', pos: 0 })).rejects.toMatchObject({
      code: 'permission_denied',
    });
  });

  it('works without a running native client and after a server restart', async () => {
    const owner = await native('Owner');
    await owner.join('main');
    const { hub, ops } = makeHub();
    cleanups.push(() => hub.shutdown());
    const summary = await hub.pair(server.url, await owner.pairingCode());
    owner.send({ type: 'leave_room' });
    owner.close();

    expect(await ops.add({ url: 'https://example.com/movie.mp4' })).toMatchObject({ ok: true, added: 1 });

    const views: LiveView[] = [];
    const unwatch = hub.watch(summary.key, (view) => views.push(view));
    cleanups.push(unwatch);
    await until(() => views.at(-1)?.status === 'online');
    expect(views.at(-1)?.snapshot?.queue.items.at(-1)?.source).toBe('direct');

    await server.restart();
    await until(() => views.some((v) => v.status === 'offline'), 5000);
    await until(() => views.at(-1)?.status === 'online', 10000);
    expect(await ops.add({ url: 'https://example.com/second.mp4' })).toMatchObject({ ok: true, added: 1 });
    const viewer = await native('Viewer');
    await viewer.join('main');
    expect(viewer.members().filter((m) => m.companion === true)).toHaveLength(1);
    expect(viewer.lastQueue().map((i) => i.locator)).toContain('https://example.com/second.mp4');
  });

  it('reports revoked access and removes the room on request', async () => {
    const owner = await native('Owner');
    await owner.createRoom();
    const { hub, ops, credentials } = makeHub();
    cleanups.push(() => hub.shutdown());
    const first = await hub.pair(server.url, await owner.pairingCode());
    const companion = owner.members().find((m) => m.companion === true)!;

    owner.send({ type: 'kick', member: companion.id });
    await until(() => !owner.members().some((m) => m.id === companion.id));
    expect(await ops.add({ url: 'https://www.twitch.tv/videos/123456' })).toMatchObject({
      ok: false,
      code: 'unauthorized',
    });
    expect((await credentials.get(first.key))?.invalid).toBe('unauthorized');

    const second = await hub.pair(server.url, await owner.pairingCode());
    await until(() => owner.members().some((m) => m.companion === true));
    await hub.removeRoom(second.key);
    await until(() => !owner.members().some((m) => m.companion === true));
    expect(await credentials.get(second.key)).toBeUndefined();
  });

  it('rejects stale playback commands after a concurrent change', async () => {
    const owner = await native('Owner');
    await owner.createRoom();
    const { hub, ops } = makeHub();
    cleanups.push(() => hub.shutdown());
    const summary = await hub.pair(server.url, await owner.pairingCode());
    await ops.add({ url: 'https://example.com/a.mp4' });
    await ops.add({ url: 'https://example.com/b.mp4' });
    await until(() => owner.lastQueue().length === 2);
    const [a, b] = owner.lastQueue();
    owner.send({ type: 'queue_play', item: b!.id });
    await expect(hub.command(summary.key, { type: 'pause', item: a!.id, pos: 1 })).rejects.toMatchObject({
      code: 'stale',
    });
    await hub.command(summary.key, { type: 'queue_move', item: b!.id, index: 0 });
    await until(() => owner.lastQueue()[0]!.id === b!.id);
  });

  it('reports an unavailable server and a wrong code', async () => {
    const { hub } = makeHub({ openTimeoutMs: 2000 });
    await expect(hub.pair('ws://127.0.0.1:9/ws', 'ABCD-EFGH')).rejects.toMatchObject({ code: 'server_unavailable' });
    await expect(hub.pair(server.url, 'ABCD-EFGH')).rejects.toBeInstanceOf(CompanionError);
    await expect(hub.pair(server.url, 'ABCD-EFGH')).rejects.toMatchObject({ code: 'unauthorized' });
  });
});
