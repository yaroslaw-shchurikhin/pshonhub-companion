import { resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { NativeClient, serverAvailable, startServer, type RunningServer } from '../tests/integration/server';
import { chromiumPath, launchChromium } from './drivers/chromium';
import { geckoPath, launchGecko } from './drivers/gecko';
import type { Driver, Tab } from './drivers/types';
import { clickMain, waitButton, waitFor } from './helpers';

const BUILD = resolve(__dirname, '../.e2e/build');
const LIVE = process.env.E2E_LIVE === '1';
const VIDEO = process.env.E2E_LIVE_VIDEO ?? 'jNQXAC9IVRw';
const SHORT = process.env.E2E_LIVE_SHORT ?? '0v-8MrQLXl8';
const PLAYLIST = process.env.E2E_LIVE_PLAYLIST ?? 'PLCYvO0_kPn2g';
const CHANNEL = process.env.E2E_LIVE_TWITCH ?? 'twitch';
const REQUESTED = (process.env.E2E_BROWSERS ?? 'chromium,firefox').split(',').map((b) => b.trim());
const BROWSERS = REQUESTED.filter((b) => (b === 'chromium' ? !!chromiumPath() : !!geckoPath(b as 'firefox' | 'zen')));

describe.runIf(LIVE && serverAvailable()).each(BROWSERS)('live sites: %s', (browser) => {
  let server: RunningServer;
  let driver: Driver;
  let owner: NativeClient;
  let options: Tab;

  beforeAll(async () => {
    server = await startServer({ rooms: ['live:Live room'] });
    owner = await NativeClient.connect(server.url, 'Owner');
    await owner.join('live');
    driver =
      browser === 'chromium'
        ? await launchChromium(`${BUILD}/chromium`)
        : await launchGecko(browser as 'firefox' | 'zen', `${BUILD}/firefox`, 0);
    options = await driver.openTab(`${driver.extensionOrigin}/options.html`);
    await waitFor(() => options.evaluate<boolean>(`document.querySelectorAll('#providers input').length > 0`), 'settings loaded');
    const code = await owner.pairingCode();
    await options.evaluate(`(() => {
      document.getElementById('server').value = ${JSON.stringify(server.url)};
      document.getElementById('code').value = ${JSON.stringify(code)};
      document.getElementById('pair').click();
      return true;
    })()`);
    await waitFor(() => owner.members().some((m) => m.companion === true), 'paired companion');
  });

  afterAll(async () => {
    owner?.close();
    await driver?.close();
    await server?.dispose();
  });

  it('mounts on a real watch page and reads the video metadata', async () => {
    const tab = await driver.openTab(`https://www.youtube.com/watch?v=${VIDEO}`);
    await waitButton(tab, 'inline');
    await clickMain(tab);
    await waitFor(() => owner.lastQueue().length === 1, 'video in the queue', 20000);
    const item = owner.lastQueue()[0]!;
    expect(item.locator).toBe(`https://www.youtube.com/watch?v=${VIDEO}`);
    expect(String(item.title).length).toBeGreaterThan(0);
    expect(item.title).not.toContain('youtube.com');
    expect(Number(item.duration)).toBeGreaterThan(0);
    await tab.close();
  });

  it('mounts the compact button on a real Short', async () => {
    const tab = await driver.openTab(`https://www.youtube.com/shorts/${SHORT}`);
    await waitButton(tab, 'compact');
    await tab.close();
  });

  it('expands a real playlist', async () => {
    const before = owner.lastQueue().length;
    const tab = await driver.openTab(`https://www.youtube.com/playlist?list=${PLAYLIST}`);
    await waitButton(tab, 'inline');
    await clickMain(tab);
    await waitFor(() => owner.lastQueue().length > before + 1, 'playlist items', 30000).catch(async (e) => {
      const result = await driver.background<unknown>(`return await hooks.operations.add({ url: 'https://www.youtube.com/playlist?list=${PLAYLIST}', playlist: true, room: undefined });`);
      throw new Error(`${e.message}; direct add: ${JSON.stringify(result)}`);
    });
    expect(owner.lastQueue().slice(before).every((i) => String(i.title).length > 0)).toBe(true);
    await tab.close();
  });

  it('mounts on a real Twitch channel page', async () => {
    const tab = await driver.openTab(`https://www.twitch.tv/${CHANNEL}`);
    await waitButton(tab, 'inline');
    await clickMain(tab);
    await waitFor(() => owner.lastQueue().some((i) => i.locator === `https://www.twitch.tv/${CHANNEL}`), 'twitch item', 20000);
    await tab.close();
  });
});
