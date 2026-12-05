import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { KEY_CODES, type Driver, type Tab } from './types';

const GECKO_ID = 'pshonhub-companion@pshonhub';

const BROWSERS: Record<string, string[]> = {
  firefox: [
    process.env.FIREFOX_PATH ?? '',
    '/Applications/Firefox.app/Contents/MacOS/firefox',
    '/Applications/Firefox Nightly.app/Contents/MacOS/firefox',
    '/usr/bin/firefox',
    '/usr/lib/firefox/firefox',
  ],
  zen: [process.env.ZEN_PATH ?? '', '/Applications/Zen.app/Contents/MacOS/zen', '/usr/bin/zen-browser'],
};

export function geckoPath(kind: 'firefox' | 'zen'): string | undefined {
  return BROWSERS[kind]!.find((p) => p && existsSync(p));
}

type Json = Record<string, unknown>;

class Bidi {
  private id = 0;
  private readonly pending = new Map<number, { resolve: (v: Json) => void; reject: (e: Error) => void }>();

  constructor(private readonly socket: WebSocket) {
    socket.onmessage = (event) => {
      const message = JSON.parse(String(event.data)) as Json;
      if (typeof message.id !== 'number') {
        return;
      }
      const waiter = this.pending.get(message.id);
      this.pending.delete(message.id);
      if (message.type === 'error') {
        waiter?.reject(new Error(`${String(message.error)}: ${String(message.message)}`));
      } else {
        waiter?.resolve((message.result ?? {}) as Json);
      }
    };
  }

  static async connect(url: string): Promise<Bidi> {
    const socket = new WebSocket(url);
    await new Promise((resolve, reject) => {
      socket.onopen = resolve;
      socket.onerror = () => reject(new Error(`Cannot connect to ${url}`));
    });
    return new Bidi(socket);
  }

  send(method: string, params: Json = {}): Promise<Json> {
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.socket.send(JSON.stringify({ id, method, params }));
    });
  }

  close(): void {
    this.socket.close();
  }
}

class GeckoTab implements Tab {
  constructor(
    private readonly bidi: Bidi,
    readonly id: string,
  ) {}

  async navigate(url: string): Promise<void> {
    if (!url.startsWith('moz-extension://')) {
      await this.bidi.send('browsingContext.navigate', { context: this.id, url, wait: 'complete' });
      return;
    }
    await this.evaluate(`(location.href = ${JSON.stringify(url)}, true)`);
    const deadline = Date.now() + 10000;
    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 100));
      const ready = await this.evaluate<boolean>(`location.href === ${JSON.stringify(url)} && document.readyState === 'complete'`).catch(() => false);
      if (ready) {
        return;
      }
    }
    throw new Error(`Navigation to ${url} did not complete`);
  }

  async evaluate<T>(expression: string): Promise<T> {
    const result = await this.bidi.send('script.evaluate', {
      expression: `(async () => JSON.stringify(await (${expression}) ?? null))()`,
      target: { context: this.id },
      awaitPromise: true,
      resultOwnership: 'none',
    });
    if (result.type === 'exception') {
      const details = result.exceptionDetails as Json;
      throw new Error(`Evaluation failed: ${String(details?.text)}`);
    }
    const value = (result.result as Json)?.value;
    return (typeof value === 'string' ? JSON.parse(value) : null) as T;
  }

  async click(x: number, y: number): Promise<void> {
    await this.bidi.send('browsingContext.activate', { context: this.id });
    await this.bidi.send('input.performActions', {
      context: this.id,
      actions: [
        {
          type: 'pointer',
          id: 'mouse',
          parameters: { pointerType: 'mouse' },
          actions: [
            { type: 'pointerMove', x: Math.round(x), y: Math.round(y) },
            { type: 'pointerDown', button: 0 },
            { type: 'pointerUp', button: 0 },
          ],
        },
      ],
    });
    await this.bidi.send('input.releaseActions', { context: this.id });
  }

  async press(key: string): Promise<void> {
    const value = KEY_CODES[key] ?? key;
    await this.bidi.send('input.performActions', {
      context: this.id,
      actions: [{ type: 'key', id: 'keyboard', actions: [{ type: 'keyDown', value }, { type: 'keyUp', value }] }],
    });
  }

  async close(): Promise<void> {
    await this.bidi.send('browsingContext.close', { context: this.id });
  }
}

function prefs(proxyPort: number, uuid: string): string {
  const values: Record<string, unknown> = {
    'extensions.webextensions.uuids': JSON.stringify({ [GECKO_ID]: uuid }),
    'extensions.background.idle.timeout': 4000,
    'browser.shell.checkDefaultBrowser': false,
    'browser.startup.homepage_override.mstone': 'ignore',
    'browser.aboutwelcome.enabled': false,
    'datareporting.policy.dataSubmissionEnabled': false,
    'toolkit.telemetry.reportingpolicy.firstRun': false,
    'app.update.enabled': false,
    'intl.locale.requested': 'en-US',
    'intl.accept_languages': 'en-US, en',
    'remote.prefs.recommended': true,
    'zen.welcome-screen.seen': true,
  };
  if (proxyPort > 0) {
    Object.assign(values, {
      'network.proxy.type': 1,
      'network.proxy.http': '127.0.0.1',
      'network.proxy.http_port': proxyPort,
      'network.proxy.ssl': '127.0.0.1',
      'network.proxy.ssl_port': proxyPort,
      'network.proxy.no_proxies_on': '',
      'network.proxy.allow_hijacking_localhost': false,
    });
  }
  return Object.entries(values)
    .map(([key, value]) => `user_pref(${JSON.stringify(key)}, ${JSON.stringify(value)});`)
    .join('\n');
}

export async function launchGecko(kind: 'firefox' | 'zen', extensionPath: string, proxyPort: number): Promise<Driver> {
  const binary = geckoPath(kind);
  if (!binary) {
    throw new Error(`${kind} not found`);
  }
  const profile = mkdtempSync(join(tmpdir(), `ph-${kind}-`));
  const uuid = randomUUID();
  writeFileSync(join(profile, 'user.js'), prefs(proxyPort, uuid));
  const args = ['--no-remote', '--profile', profile, '--remote-debugging-port', '0', '--remote-allow-system-access'];
  if (process.env.E2E_HEADED !== '1') {
    args.unshift('--headless');
  }
  const child: ChildProcess = spawn(binary, args, { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, MOZ_CRASHREPORTER_DISABLE: '1', MOZ_REMOTE_ALLOW_SYSTEM_ACCESS: '1' } });
  const endpoint = await new Promise<string>((resolve, reject) => {
    let output = '';
    const timer = setTimeout(() => reject(new Error(`${kind} did not start: ${output.slice(-2000)}`)), 30000);
    const onData = (chunk: Buffer) => {
      output += chunk.toString();
      const match = /WebDriver BiDi listening on (ws:\/\/[^\s]+)/.exec(output);
      if (match) {
        clearTimeout(timer);
        resolve(match[1]!);
      }
    };
    child.stderr?.on('data', onData);
    child.stdout?.on('data', onData);
    child.once('exit', (code) => reject(new Error(`${kind} exited with ${code}: ${output.slice(-2000)}`)));
  });
  child.stderr?.resume();
  child.stdout?.resume();
  const bidi = await Bidi.connect(`${endpoint}/session`);
  await bidi.send('session.new', { capabilities: { alwaysMatch: { acceptInsecureCerts: proxyPort > 0 } } });
  await bidi.send('webExtension.install', { extensionData: { type: 'path', path: extensionPath } });
  const origin = `moz-extension://${uuid}`;
  const contexts = async (): Promise<Json[]> => (await bidi.send('browsingContext.getTree', {})).contexts as Json[];
  const findContext = async (prefix: string, exclude: Set<string> = new Set()): Promise<string> => {
    const deadline = Date.now() + 15000;
    while (Date.now() < deadline) {
      const found = (await contexts()).find((c) => String(c.url).startsWith(prefix) && !exclude.has(String(c.context)));
      if (found) {
        return String(found.context);
      }
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error(`No browsing context for ${prefix}`);
  };
  const helperTab = async (): Promise<GeckoTab> => new GeckoTab(bidi, await findContext(origin));
  await helperTab();
  const driver: Driver = {
    name: kind,
    extensionOrigin: origin,
    async openTab(url) {
      if (url.startsWith(origin)) {
        const helper = await helperTab();
        const known = new Set((await contexts()).map((c) => String(c.context)));
        await helper.evaluate(`browser.tabs.create({ url: ${JSON.stringify(url)}, active: true }).then(() => true)`);
        const tab = new GeckoTab(bidi, await findContext(url, known));
        const deadline = Date.now() + 10000;
        while (Date.now() < deadline && !(await tab.evaluate<boolean>(`document.readyState === 'complete'`).catch(() => false))) {
          await new Promise((r) => setTimeout(r, 100));
        }
        return tab;
      }
      const created = await bidi.send('browsingContext.create', { type: 'tab' });
      const tab = new GeckoTab(bidi, String(created.context));
      await bidi.send('browsingContext.activate', { context: tab.id });
      await tab.navigate(url);
      return tab;
    },
    async background<T>(body: string): Promise<T> {
      const tab = await helperTab();
      return tab.evaluate<T>(
        `(async () => { const bg = await browser.runtime.getBackgroundPage(); return await (async (hooks, api) => { ${body} })(bg.__pshonhub, bg.browser); })()`,
      );
    },
    async suspendBackground() {
      await new Promise((r) => setTimeout(r, 9000));
    },
    async close() {
      bidi.send('session.end', {}).catch(() => undefined);
      bidi.close();
      if (child.exitCode === null) {
        const exited = new Promise((r) => child.once('exit', r));
        child.kill('SIGTERM');
        await Promise.race([exited, new Promise((r) => setTimeout(r, 5000))]);
        if (child.exitCode === null) child.kill('SIGKILL');
      }
      rmSync(profile, { recursive: true, force: true });
    },
  };
  return driver;
}
