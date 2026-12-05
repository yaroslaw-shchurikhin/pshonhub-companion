import { resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { NativeClient, SERVER_BIN, freePort, serverAvailable, startServer, type RunningServer } from '../tests/integration/server';
import { chromiumPath, launchChromium } from './drivers/chromium';
import { geckoPath, launchGecko } from './drivers/gecko';
import type { Driver, Tab } from './drivers/types';
import { PLAYLIST_ID, PLAYLIST_SIZE, playlistVideoId, startFixtures, type Fixtures } from './fixtures';
import { buttonState, chooseMenu, clickMain, sleep, startIncompatibleServer, waitButton, waitFor } from './helpers';

type Json = Record<string, unknown>;

const BUILD = resolve(__dirname, '../.e2e/build');
const REQUESTED = (process.env.E2E_BROWSERS ?? 'chromium,firefox,zen').split(',').map((b) => b.trim());
const AVAILABLE: Record<string, () => boolean> = {
  chromium: () => !!chromiumPath(),
  firefox: () => !!geckoPath('firefox'),
  zen: () => !!geckoPath('zen'),
};
const BROWSERS = REQUESTED.filter((b) => AVAILABLE[b]?.());

function watchUrl(id: string): string {
  return `https://www.youtube.com/watch?v=${id}`;
}

function lastPlayback(client: NativeClient): Json {
  for (let i = client.inbox.length - 1; i >= 0; i--) {
    const m = client.inbox[i]!;
    if (m.type === 'playback') return m.playback as Json;
    if (m.type === 'joined') return (m.snapshot as Json).playback as Json;
  }
  return {};
}

function currentItem(client: NativeClient): string {
  return String((lastPlayback(client).timeline as Json | undefined)?.item ?? '');
}

function locators(client: NativeClient): string[] {
  return client.lastQueue().map((i) => String(i.locator));
}

if (!serverAvailable()) {
  describe.skip(`E2E (PshonHub server not found at ${SERVER_BIN})`, () => undefined);
}

describe.runIf(serverAvailable()).each(BROWSERS)('%s', (browser) => {
  let fixtures: Fixtures;
  let server: RunningServer;
  let driver: Driver;
  let owner: NativeClient;
  let owner2: NativeClient | null = null;
  let options: Tab;
  let youtube: Tab;
  let twitch: Tab;
  const extras: Tab[] = [];

  const ext = (path: string) => `${driver.extensionOrigin}/${path}`;
  const statusText = (tab: Tab, id: string) => tab.evaluate<string>(`document.getElementById('${id}').textContent`);
  const nav = (tab: Tab, path: string) => tab.evaluate(`(spaNavigate(${JSON.stringify(path)}), true)`);
  const tabId = (pattern: string) =>
    driver.background<number>(`return (await api.tabs.query({ url: ${JSON.stringify(pattern)} }))[0].id;`);
  const companionOf = (client: NativeClient) => client.members().find((m) => m.companion === true);
  const msg = (key: string, ...subs: string[]) =>
    options.evaluate<string>(`(globalThis.browser ?? globalThis.chrome).i18n.getMessage(${JSON.stringify(key)}, ${JSON.stringify(subs)})`);
  const settings = () => driver.background<Json>('return await hooks.hub.settings();');
  const rooms = () => driver.background<Json[]>('return await hooks.hub.rooms();');
  const add = (request: Json) => driver.background<Json>(`return await hooks.operations.add(${JSON.stringify(request)});`);

  async function openTab(url: string): Promise<Tab> {
    const tab = await driver.openTab(url);
    extras.push(tab);
    return tab;
  }

  async function pairWith(input: string, server: string): Promise<string> {
    const working = await msg('working');
    await options.evaluate(`(() => {
      document.getElementById('pair-status').textContent = '';
      document.getElementById('server').value = ${JSON.stringify(server)};
      document.getElementById('code').value = ${JSON.stringify(input)};
      document.getElementById('pair').click();
      return true;
    })()`);
    return waitFor(async () => {
      const text = await statusText(options, 'pair-status');
      return text && text !== working ? text : '';
    }, 'pairing result');
  }

  async function setOption(id: string, value: string): Promise<void> {
    await options.evaluate(`(() => {
      const el = document.getElementById(${JSON.stringify(id)});
      el.value = ${JSON.stringify(value)};
      el.dispatchEvent(new Event('change'));
      return true;
    })()`);
  }

  beforeAll(async () => {
    fixtures = await startFixtures();
    server = await startServer({ rooms: ['main:Main room'] });
    owner = await NativeClient.connect(server.url, 'Owner');
    await owner.join('main');
    const target = browser === 'chromium' ? 'chromium' : 'firefox';
    driver =
      browser === 'chromium'
        ? await launchChromium(`${BUILD}/${target}`, fixtures.proxy)
        : await launchGecko(browser as 'firefox' | 'zen', `${BUILD}/${target}`, fixtures.proxyPort);
    options = await driver.openTab(ext('options.html'));
    await waitFor(() => options.evaluate<boolean>(`document.querySelectorAll('#providers input').length > 0`), 'settings loaded');
  });

  afterAll(async () => {
    owner?.close();
    owner2?.close();
    await driver?.close();
    await server?.dispose();
    await fixtures?.close();
  });

  it('starts unpaired and validates the server address', async () => {
    const popup = await openTab(ext('popup.html'));
    await waitFor(() => popup.evaluate<boolean>(`!document.getElementById('unpaired').hidden`), 'unpaired popup');
    await popup.close();
    await waitFor(() => options.evaluate<boolean>(`!document.getElementById('no-rooms').hidden`), 'empty room list');

    await options.evaluate(`(() => { document.getElementById('server').value = 'ftp://host'; document.getElementById('check-server').click(); return true; })()`);
    await waitFor(async () => (await statusText(options, 'pair-status')).includes(await msg('errorInvalidAddress')), 'invalid address message');

    const closed = await freePort();
    await options.evaluate(`(() => { document.getElementById('server').value = '127.0.0.1:${closed}'; document.getElementById('check-server').click(); return true; })()`);
    await waitFor(async () => (await statusText(options, 'pair-status')).includes(await msg('errorServerUnavailable')), 'unavailable message');

    const old = await startIncompatibleServer();
    try {
      await options.evaluate(`(() => { document.getElementById('server').value = ${JSON.stringify(old.url)}; document.getElementById('check-server').click(); return true; })()`);
      await waitFor(async () => (await statusText(options, 'pair-status')).includes(await msg('errorIncompatibleServer')), 'incompatible message');
    } finally {
      await old.close();
    }

    await options.evaluate(`(() => { document.getElementById('server').value = ${JSON.stringify(server.url)}; document.getElementById('check-server').click(); return true; })()`);
    await waitFor(async () => (await statusText(options, 'pair-status')).includes(await msg('serverCompatible')), 'compatible message');
    expect((await settings()).server).toBe(server.url);
  });

  it('pairs with a single-use code', async () => {
    expect(await pairWith('ZZZZ-ZZZZ', server.url)).toBe(await msg('errorBadCode'));
    const code = await owner.pairingCode();
    expect(await pairWith(code, server.url)).toBe(await msg('paired', 'Main room'));
    await waitFor(() => companionOf(owner), 'companion member');
    expect(companionOf(owner)).toMatchObject({ connected: false, companion: true });
    expect(await pairWith(code, server.url)).toBe(await msg('errorBadCode'));
    const list = await options.evaluate<string>(`document.getElementById('rooms').textContent`);
    expect(list).toContain('Main room');
    const stored = await rooms();
    expect(stored).toHaveLength(1);
    expect(JSON.stringify(stored)).not.toContain('token');
  });

  it('adds the video from the YouTube watch page button', async () => {
    youtube = await driver.openTab(watchUrl('aaaaaaaaaa1'));
    const state = await waitButton(youtube, 'inline');
    expect(state.closedShadow).toBe(true);
    await clickMain(youtube);
    await waitFor(() => owner.lastQueue().length === 1, 'first queue item');
    expect(owner.lastQueue()[0]).toMatchObject({
      source: 'youtube',
      locator: watchUrl('aaaaaaaaaa1'),
      title: 'Fixture video one',
      author: 'Fixture Channel',
      duration: 101,
    });
    await waitFor(() => currentItem(owner) === owner.lastQueue()[0]!.id, 'first item playing');
  });

  it('keeps exactly one button across SPA navigation and re-rendering', async () => {
    await nav(youtube, '/watch?v=aaaaaaaaaa2');
    await waitButton(youtube, 'inline');
    await youtube.evaluate('(rerender(), true)');
    await waitButton(youtube, 'inline');
    await nav(youtube, '/');
    await waitFor(async () => (await buttonState(youtube)).count === 0, 'button removed on the home page');
    await youtube.evaluate('(history.back(), true)');
    await waitButton(youtube, 'inline');
    expect(await youtube.evaluate<string>('location.search')).toBe('?v=aaaaaaaaaa2');
    await clickMain(youtube);
    await waitFor(() => owner.lastQueue().length === 2, 'second queue item');
    expect(locators(owner)).toEqual([watchUrl('aaaaaaaaaa1'), watchUrl('aaaaaaaaaa2')]);

    await nav(youtube, '/watch?v=aaaaaaaaaa3&delay=1500');
    await sleep(300);
    expect((await buttonState(youtube)).count).toBe(0);
    await waitButton(youtube, 'inline');
  });

  it('inserts after the current item and plays now from the button menu', async () => {
    await chooseMenu(youtube, 1);
    await waitFor(() => owner.lastQueue().length === 3, 'third queue item');
    expect(locators(owner)).toEqual([watchUrl('aaaaaaaaaa1'), watchUrl('aaaaaaaaaa3'), watchUrl('aaaaaaaaaa2')]);

    await nav(youtube, '/watch?v=aaaaaaaaaa4');
    await waitButton(youtube, 'inline');
    await chooseMenu(youtube, 2);
    await waitFor(() => owner.lastQueue().length === 4, 'fourth queue item');
    const added = owner.lastQueue().find((i) => i.locator === watchUrl('aaaaaaaaaa4'))!;
    await waitFor(() => currentItem(owner) === added.id, 'play now');
  });

  it('does not add a duplicate when the button is clicked again', async () => {
    await clickMain(youtube);
    await clickMain(youtube);
    await sleep(2000);
    expect(owner.lastQueue()).toHaveLength(4);
    expect(await add({ url: watchUrl('aaaaaaaaaa4') })).toMatchObject({ ok: false, code: 'duplicate' });
  });

  it('adds a Short from the compact button', async () => {
    await youtube.navigate('https://www.youtube.com/shorts/shortshort1');
    await waitButton(youtube, 'compact');
    await chooseMenu(youtube, 0, 'compact');
    await waitFor(() => locators(owner).includes(watchUrl('shortshort1')), 'short in the queue');
    expect(owner.lastQueue().find((i) => i.locator === watchUrl('shortshort1'))).toMatchObject({ title: 'Fixture short' });
  });

  it('adds a whole playlist from the playlist page', async () => {
    const before = owner.lastQueue().length;
    await youtube.navigate(`https://www.youtube.com/playlist?list=${PLAYLIST_ID}`);
    await waitButton(youtube, 'inline');
    await clickMain(youtube);
    await waitFor(() => owner.lastQueue().length === before + PLAYLIST_SIZE, 'playlist items');
    expect(locators(owner).slice(before)).toEqual(Array.from({ length: PLAYLIST_SIZE }, (_, i) => watchUrl(playlistVideoId(i))));
  });

  it('adds Twitch live channels and videos', async () => {
    twitch = await driver.openTab('https://www.twitch.tv/fixturechannel');
    const state = await waitButton(twitch, 'inline');
    expect(state.theme).toBe('dark');
    await clickMain(twitch);
    await waitFor(() => locators(owner).includes('https://www.twitch.tv/fixturechannel'), 'twitch live item');
    expect(owner.lastQueue().at(-1)).toMatchObject({ source: 'twitch', live: true, title: 'fixturechannel — Fixture stream' });

    await twitch.navigate('https://www.twitch.tv/videos/123456789');
    await waitButton(twitch, 'inline');
    await clickMain(twitch);
    await waitFor(() => locators(owner).includes('https://www.twitch.tv/videos/123456789'), 'twitch video item');
    expect(owner.lastQueue().at(-1)).toMatchObject({ source: 'twitch', live: false, title: 'vodchannel — Fixture VOD' });
  });

  it('creates context menus and adds links and pages from them', async () => {
    const ids = await driver.background<string[]>(`
            const created = [];
      const original = api.contextMenus.create;
      api.contextMenus.create = function (props, cb) { created.push(props.id); return original.call(this, props, cb); };
      try { await hooks.refreshMenus(); } finally { api.contextMenus.create = original; }
      return created;`);
    expect(ids).toEqual(['link-end', 'link-next', 'link-play', 'link-playlist', 'page-end', 'page-next', 'page-play', 'page-playlist']);

    const click = (info: Json, tab?: string) =>
      driver.background<Json>(`
                const tab = ${tab ? `(await api.tabs.query({ url: ${JSON.stringify(tab)} }))[0]` : 'undefined'};
        return await hooks.onMenuClick(Object.assign(${JSON.stringify(info)}, tab ? { pageUrl: tab.url } : {}), tab);`);

    expect(await click({ menuItemId: 'link-end', linkUrl: 'https://youtu.be/aaaaaaaaaa5', pageUrl: 'https://example.test/' })).toMatchObject({ ok: true, added: 1 });
    expect(owner.lastQueue().at(-1)).toMatchObject({ locator: watchUrl('aaaaaaaaaa5'), title: 'Fixture video five' });

    expect(await click({ menuItemId: 'link-next', linkUrl: 'https://cdn.example.test/media/clip.mp4', pageUrl: 'https://example.test/' })).toMatchObject({ ok: true, mode: 'next' });
    await waitFor(() => locators(owner).includes('https://cdn.example.test/media/clip.mp4'), 'direct media item');
    const queue = owner.lastQueue();
    const current = queue.findIndex((i) => i.id === currentItem(owner));
    expect(queue[current + 1]).toMatchObject({ source: 'direct', title: 'clip.mp4' });

    expect(await click({ menuItemId: 'link-end', linkUrl: 'https://example.test/other', pageUrl: 'https://example.test/' })).toMatchObject({ ok: false, code: 'unsupported_url' });

    await twitch.navigate('https://www.twitch.tv/otherchannel');
    await waitButton(twitch, 'inline');
    expect(await click({ menuItemId: 'page-end' }, '*://www.twitch.tv/*')).toMatchObject({ ok: true, added: 1 });
    expect(owner.lastQueue().at(-1)).toMatchObject({ locator: 'https://www.twitch.tv/otherchannel', title: 'otherchannel — Fixture stream' });
  });

  it('shows the room, playback and queue in the popup and controls them', async () => {
    await youtube.navigate(watchUrl('aaaaaaaaaa1'));
    await waitButton(youtube, 'inline');
    const id = await tabId('*://www.youtube.com/*');
    const popup = await openTab(ext(`popup.html?tab=${id}`));
    const playing = owner.lastQueue().find((i) => i.id === currentItem(owner))!;
    await waitFor(async () => (await statusText(popup, 'now-title')) === playing.title, 'current title in the popup');
    expect(await statusText(popup, 'viewers')).toBe(await msg('viewers', '1'));
    expect(await popup.evaluate<string>(`document.getElementById('room-select').selectedOptions[0].textContent`)).toBe('Main room');
    await waitFor(async () => (await popup.evaluate<number>(`document.querySelectorAll('#queue li').length`)) === owner.lastQueue().length, 'queue list');
    expect(await statusText(popup, 'tab-title')).toBe('Fixture video one');

    await popup.evaluate(`(document.getElementById('add-default').click(), true)`);
    await waitFor(async () => (await statusText(popup, 'status')).startsWith(await msg('errorDuplicate')), 'duplicate message');
    const length = owner.lastQueue().length;
    await popup.evaluate(`(document.querySelector('#status button').click(), true)`);
    await waitFor(() => owner.lastQueue().length === length + 1, 'added again');

    for (let i = 0; i < 2; i++) {
      const rev = Number(lastPlayback(owner).rev);
      const playing = lastPlayback(owner).hold === 'none' && (lastPlayback(owner).timeline as Json).paused === false;
      await popup.evaluate(`(document.getElementById('ctl-toggle').click(), true)`);
      await waitFor(() => Number(lastPlayback(owner).rev) > rev, 'playback command');
      const after = lastPlayback(owner);
      if (playing) {
        expect((after.timeline as Json).paused).toBe(true);
      } else {
        expect(after.hold !== 'none' || (after.timeline as Json).paused === false).toBe(true);
      }
      await sleep(300);
    }

    const before = currentItem(owner);
    await popup.evaluate(`(document.getElementById('ctl-next').click(), true)`);
    await waitFor(() => currentItem(owner) !== before, 'next item');

    const order = locators(owner);
    const down = await msg('moveDown');
    await popup.evaluate(`(document.querySelector('#queue li:first-child button[aria-label="${down}"]').click(), true)`);
    await waitFor(() => locators(owner)[0] === order[1] && locators(owner)[1] === order[0], 'moved item');
    const count = owner.lastQueue().length;
    const remove = await msg('removeItem');
    await popup.evaluate(`(document.querySelector('#queue li:last-child button[aria-label="${remove}"]').click(), true)`);
    await waitFor(() => owner.lastQueue().length === count - 1, 'removed item');
    await waitFor(async () => (await popup.evaluate<number>(`document.querySelectorAll('#queue li').length`)) === count - 1, 'popup queue update');

    await setOption('theme', 'light');
    await waitFor(async () => (await settings()).theme === 'light', 'light theme saved');
    await popup.navigate(ext(`popup.html?tab=${id}`));
    await waitFor(() => popup.evaluate<boolean>(`document.documentElement.dataset.theme === 'light'`), 'light popup');
    await waitFor(async () => (await buttonState(youtube)).theme === 'light', 'light page button');
    await setOption('theme', 'system');
    await popup.close();
    extras.splice(extras.indexOf(popup), 1);
  });

  it('follows permission changes made by the owner', async () => {
    const companion = companionOf(owner)!;
    owner.send({ type: 'set_permissions', member: companion.id, perms: { control: false, queue: false } });
    await waitFor(() => companionOf(owner)?.perms && (companionOf(owner)!.perms as Json).queue === false, 'restricted permissions');
    const length = owner.lastQueue().length;
    await youtube.navigate(watchUrl('aaaaaaaaaa3'));
    await clickMain(youtube);
    await sleep(1500);
    expect(owner.lastQueue()).toHaveLength(length);
    expect(await add({ url: 'https://cdn.example.test/a.mp4' })).toMatchObject({ ok: false, code: 'permission_denied' });

    owner.send({ type: 'set_permissions', member: companion.id, perms: { control: false, queue: true } });
    await waitFor(() => (companionOf(owner)!.perms as Json).queue === true, 'queue permission');
    expect(await add({ url: 'https://cdn.example.test/a.mp4', mode: 'play' })).toMatchObject({ ok: false, code: 'permission_denied' });
    expect(await add({ url: 'https://cdn.example.test/a.mp4' })).toMatchObject({ ok: true, added: 1 });
    owner.send({ type: 'set_permissions', member: companion.id, perms: { control: true, queue: true } });
    await waitFor(() => (companionOf(owner)!.perms as Json).control === true, 'full permissions');
  });

  it('selects between several rooms and revokes access when a room is removed', async () => {
    owner2 = await NativeClient.connect(server.url, 'Second owner');
    await owner2.createRoom({ name: 'Second room' });
    const link = `pshonhub://pair?server=${encodeURIComponent(server.url)}&code=${await owner2.pairingCode()}`;
    expect(await pairWith(link, '')).toBe(await msg('paired', 'Second room'));
    expect(await rooms()).toHaveLength(2);

    const ids = await driver.background<string[]>(`
            const created = [];
      const original = api.contextMenus.create;
      api.contextMenus.create = function (props, cb) { created.push(props.id); return original.call(this, props, cb); };
      try { await hooks.refreshMenus(); } finally { api.contextMenus.create = original; }
      return created;`);
    expect(ids.filter((i) => i.startsWith('room-link:'))).toHaveLength(2);
    expect(ids.filter((i) => i.startsWith('room-page:'))).toHaveLength(2);

    await youtube.navigate(watchUrl('aaaaaaaaaa2'));
    await waitButton(youtube, 'inline');
    await chooseMenu(youtube, 4);
    const second = (await rooms()).find((r) => r.name === 'Second room')!;
    await waitFor(async () => (await settings()).defaultRoom === second.key, 'second room selected');
    await clickMain(youtube);
    await waitFor(() => owner2!.lastQueue().length === 1, 'item in the second room');
    expect(owner2.lastQueue()[0]).toMatchObject({ locator: watchUrl('aaaaaaaaaa2') });

    await options.navigate(ext('options.html'));
    await waitFor(async () => (await options.evaluate<number>(`document.querySelectorAll('#rooms li').length`)) === 2, 'two rooms listed');
    await options.evaluate(`(() => {
      const item = [...document.querySelectorAll('#rooms li')].find((li) => li.textContent.includes('Main room'));
      item.querySelector('input[type=radio]').click();
      return true;
    })()`);
    await waitFor(async () => (await settings()).defaultRoom !== second.key, 'main room selected again');

    await waitFor(() => companionOf(owner2!), 'second companion');
    await options.evaluate(`(() => {
      const item = [...document.querySelectorAll('#rooms li')].find((li) => li.textContent.includes('Second room'));
      item.querySelector('button').click();
      return true;
    })()`);
    await waitFor(() => !companionOf(owner2!), 'companion revoked in the second room');
    await waitFor(async () => (await rooms()).length === 1, 'one room left');
  });

  it('works after the background is suspended', async () => {
    const started = await driver.background<number>('return hooks.startedAt;');
    for (const tab of extras.splice(0)) await tab.close().catch(() => undefined);
    await driver.suspendBackground();
    const length = owner.lastQueue().length;
    await youtube.navigate('https://www.youtube.com/shorts/aaaaaaaaaa5');
    await chooseMenu(youtube, 2, 'compact');
    await waitFor(() => owner.lastQueue().length === length + 1 || currentItem(owner) === owner.lastQueue().find((i) => i.locator === watchUrl('aaaaaaaaaa5'))?.id, 'add after suspension');
    expect(await driver.background<number>('return hooks.startedAt;')).not.toBe(started);
  });

  it('reports an unavailable server and recovers after a restart', async () => {
    await server.stop();
    expect(await add({ url: 'https://cdn.example.test/b.mp4' })).toMatchObject({ ok: false, code: 'server_unavailable' });
    await server.restart();
    owner.close();
    owner = await NativeClient.connect(server.url, 'Owner');
    await owner.join('main');
    await waitFor(async () => (await add({ url: 'https://cdn.example.test/b.mp4' })).ok === true, 'add after restart', 15000);
    await waitFor(() => locators(owner).includes('https://cdn.example.test/b.mp4'), 'item after restart');
    expect(companionOf(owner)).toBeTruthy();
  });

  it('reports revoked access after the owner removes the extension', async () => {
    const companion = companionOf(owner)!;
    owner.send({ type: 'kick', member: companion.id });
    await waitFor(() => !companionOf(owner), 'companion removed');
    expect(await add({ url: 'https://cdn.example.test/c.mp4' })).toMatchObject({ ok: false, code: 'unauthorized' });
    expect((await rooms())[0]).toMatchObject({ invalid: 'unauthorized' });
    const id = await tabId('*://www.youtube.com/*');
    const popup = await openTab(ext(`popup.html?tab=${id}`));
    await waitFor(async () => (await popup.evaluate<string>(`document.getElementById('room-select').textContent`)).includes(await msg('roomAccessLost')), 'access lost in the popup');
    await options.navigate(ext('options.html'));
    await waitFor(async () => (await options.evaluate<string>(`document.getElementById('rooms').textContent`)).includes(await msg('errorUnauthorized')), 'access lost in settings');
  });

  it('hides the button when a provider is disabled and keeps credentials away from pages', async () => {
    await youtube.navigate(watchUrl('aaaaaaaaaa1'));
    await waitButton(youtube, 'inline');
    await options.evaluate(`(() => {
      const label = [...document.querySelectorAll('#providers label')].find((l) => l.textContent === 'YouTube');
      label.querySelector('input').click();
      return true;
    })()`);
    await waitFor(async () => (await buttonState(youtube)).count === 0, 'button hidden');
    await waitFor(async () => !((await settings()).enabledProviders as string[]).includes('youtube'), 'provider disabled');
    await options.evaluate(`(() => {
      const label = [...document.querySelectorAll('#providers label')].find((l) => l.textContent === 'YouTube');
      label.querySelector('input').click();
      return true;
    })()`);
    await waitButton(youtube, 'inline');

    const page = await youtube.evaluate<Json>(`(async () => ({
      closed: document.querySelector('[data-pshonhub-companion]').shadowRoot === null,
      guard: typeof window.__pshonhubCompanion,
      databases: indexedDB.databases ? (await indexedDB.databases()).map((d) => d.name) : [],
    }))()`);
    expect(page).toEqual({ closed: true, guard: 'undefined', databases: [] });
  });
});
