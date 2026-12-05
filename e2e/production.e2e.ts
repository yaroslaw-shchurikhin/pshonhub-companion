import { resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { NativeClient, serverAvailable, startServer, type RunningServer } from '../tests/integration/server';
import { chromiumPath, launchChromium } from './drivers/chromium';
import { geckoPath, launchGecko } from './drivers/gecko';
import type { Driver } from './drivers/types';
import { startFixtures, type Fixtures } from './fixtures';
import { chooseMenu, clickMain, waitButton, waitFor } from './helpers';

const BUILD = resolve(__dirname, '../.e2e/prod');
const REQUESTED = (process.env.E2E_BROWSERS ?? 'chromium,firefox,zen').split(',').map((b) => b.trim());
const BROWSERS = REQUESTED.filter((b) => (b === 'chromium' ? !!chromiumPath() : !!geckoPath(b as 'firefox' | 'zen')));

describe.runIf(serverAvailable()).each(BROWSERS)('production package: %s', (browser) => {
  let fixtures: Fixtures;
  let server: RunningServer;
  let driver: Driver;
  let owner: NativeClient;

  beforeAll(async () => {
    fixtures = await startFixtures();
    server = await startServer();
    owner = await NativeClient.connect(server.url, 'Owner');
    await owner.createRoom({ name: 'Production room' });
    driver =
      browser === 'chromium'
        ? await launchChromium(`${BUILD}/chromium`, fixtures.proxy)
        : await launchGecko(browser as 'firefox' | 'zen', `${BUILD}/firefox`, fixtures.proxyPort);
  });

  afterAll(async () => {
    owner?.close();
    await driver?.close();
    await server?.dispose();
    await fixtures?.close();
  });

  it('opens settings on install, pairs, and adds media from the page', async () => {
    expect(await driver.background<string>('return typeof hooks;')).toBe('undefined');
    const options = await driver.openTab(`${driver.extensionOrigin}/options.html`);
    await waitFor(() => options.evaluate<boolean>(`document.querySelectorAll('#providers input').length > 0`), 'settings loaded');
    const code = await owner.pairingCode();
    await options.evaluate(`(() => {
      document.getElementById('server').value = ${JSON.stringify(server.url)};
      document.getElementById('code').value = ${JSON.stringify(code)};
      document.getElementById('pair').click();
      return true;
    })()`);
    await waitFor(() => owner.members().some((m) => m.companion === true), 'paired companion').catch(async (e) => {
      throw new Error(`${e.message}: ${await options.evaluate<string>(`document.getElementById('pair-status').textContent + ' | ' + location.href + ' | ' + document.readyState`)}`);
    });
    await waitFor(async () => (await options.evaluate<string>(`document.getElementById('rooms').textContent`)).includes('Production room'), 'room listed');

    const page = await driver.openTab('https://www.youtube.com/watch?v=aaaaaaaaaa1');
    await clickMain(page);
    await waitFor(() => owner.lastQueue().length === 1, 'video added');
    expect(owner.lastQueue()[0]).toMatchObject({ locator: 'https://www.youtube.com/watch?v=aaaaaaaaaa1', title: 'Fixture video one' });

    await page.navigate('https://www.twitch.tv/fixturechannel');
    await waitButton(page, 'inline');
    await chooseMenu(page, 1);
    await waitFor(() => owner.lastQueue().length === 2, 'stream added next');
    expect(owner.lastQueue()[1]).toMatchObject({ locator: 'https://www.twitch.tv/fixturechannel', live: true });
  });
});
