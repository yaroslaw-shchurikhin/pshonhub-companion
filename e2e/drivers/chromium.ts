import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, type BrowserContext, type Page, type Worker } from 'playwright-core';
import type { Driver, Tab } from './types';

const CANDIDATES = [
  process.env.CHROME_PATH,
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
  '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
  '/usr/bin/google-chrome',
  '/usr/bin/google-chrome-stable',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
];

export function chromiumPath(): string | undefined {
  return CANDIDATES.find((p): p is string => !!p && existsSync(p));
}

class ChromiumTab implements Tab {
  constructor(
    readonly page: Page,
    readonly id: string,
  ) {}

  async navigate(url: string): Promise<void> {
    await this.page.goto(url, { waitUntil: 'load' });
  }

  evaluate<T>(expression: string): Promise<T> {
    return this.page.evaluate(`(async () => (${expression}))()`) as Promise<T>;
  }

  async click(x: number, y: number): Promise<void> {
    await this.page.bringToFront();
    await this.page.mouse.click(x, y);
  }

  async press(key: string): Promise<void> {
    await this.page.keyboard.press(key);
  }

  async close(): Promise<void> {
    await this.page.close();
  }
}

export async function launchChromium(extensionPath: string, proxy?: string): Promise<Driver> {
  const executablePath = chromiumPath();
  if (!executablePath) {
    throw new Error('No Chromium-based browser found. Set CHROME_PATH.');
  }
  const profile = mkdtempSync(join(tmpdir(), 'ph-chromium-'));
  const context: BrowserContext = await chromium.launchPersistentContext(profile, {
    executablePath,
    headless: process.env.E2E_HEADED !== '1',
    ignoreHTTPSErrors: !!proxy,
    ignoreDefaultArgs: ['--disable-extensions'],
    viewport: { width: 1280, height: 900 },
    args: [
      '--enable-unsafe-extension-debugging',
      ...(proxy ? [`--proxy-server=http://${proxy}`, '--ignore-certificate-errors'] : []),
      '--no-first-run',
      '--no-default-browser-check',
    ],
  });
  const browser = context.browser();
  if (!browser) {
    throw new Error('No browser handle');
  }
  const cdp = await browser.newBrowserCDPSession();
  const { id } = (await cdp.send('Extensions.loadUnpacked' as never, { path: extensionPath } as never)) as { id: string };
  const origin = `chrome-extension://${id}`;
  const worker = async (): Promise<Worker> => {
    const found = context.serviceWorkers().find((w) => w.url().startsWith(origin));
    if (found) {
      return found;
    }
    const page = await context.newPage();
    const waiting = context.waitForEvent('serviceworker', { predicate: (w) => w.url().startsWith(origin), timeout: 10000 });
    await page.goto(`${origin}/options.html`).catch(() => undefined);
    const w = await waiting.catch(() => context.serviceWorkers().find((s) => s.url().startsWith(origin)));
    await page.close();
    if (!w) {
      throw new Error('Service worker did not start');
    }
    return w;
  };
  await worker();
  let counter = 0;
  return {
    name: 'chromium',
    extensionOrigin: origin,
    async openTab(url) {
      const page = await context.newPage();
      await page.goto(url, { waitUntil: 'load' });
      return new ChromiumTab(page, String(++counter));
    },
    async background<T>(body: string): Promise<T> {
      const w = await worker();
      return w.evaluate(`(async (hooks, api) => { ${body} })(globalThis.__pshonhub, globalThis.chrome)`) as Promise<T>;
    },
    async suspendBackground() {
      const targets = (await cdp.send('Target.getTargets')).targetInfos.filter(
        (t) => t.type === 'service_worker' && t.url.startsWith(origin),
      );
      for (const target of targets) {
        const { sessionId } = await cdp.send('Target.attachToTarget', { targetId: target.targetId, flatten: true });
        await cdp.send('Target.closeTarget', { targetId: target.targetId }).catch(() => undefined);
        void sessionId;
      }
      const deadline = Date.now() + 5000;
      while (Date.now() < deadline && context.serviceWorkers().some((w) => w.url().startsWith(origin))) {
        await new Promise((r) => setTimeout(r, 50));
      }
    },
    async close() {
      await context.close();
      rmSync(profile, { recursive: true, force: true });
    },
  };
}
