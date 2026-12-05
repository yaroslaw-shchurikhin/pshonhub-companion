import { createHash } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo, Socket } from 'node:net';
import type { Tab } from './drivers/types';

export function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

export async function waitFor<T>(check: () => T | Promise<T>, what: string, timeoutMs = 10000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  let last: unknown;
  while (Date.now() < deadline) {
    try {
      const value = await check();
      if (value) {
        return value;
      }
      last = value;
    } catch (error) {
      last = error;
    }
    await sleep(100);
  }
  throw new Error(`Timed out waiting for ${what}; last value: ${last instanceof Error ? last.message : JSON.stringify(last)}`);
}

export interface ButtonState {
  count: number;
  variant: string;
  theme: string;
  x: number;
  y: number;
  width: number;
  height: number;
  closedShadow: boolean;
}

export function buttonState(tab: Tab): Promise<ButtonState> {
  return tab.evaluate<ButtonState>(`(async () => {
    const all = document.querySelectorAll('[data-pshonhub-companion]');
    const host = all[0];
    if (!host || !host.isConnected) return { count: all.length, variant: '', theme: '', x: 0, y: 0, width: 0, height: 0, closedShadow: true };
    const before = host.getBoundingClientRect();
    if (before.top < 0 || before.bottom > innerHeight) {
      host.scrollIntoView({ block: 'center', behavior: 'instant' });
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    }
    const r = host.getBoundingClientRect();
    return { count: all.length, variant: host.dataset.variant || '', theme: host.dataset.theme || '', x: r.x, y: r.y, width: r.width, height: r.height, closedShadow: host.shadowRoot === null };
  })()`);
}

export async function waitButton(tab: Tab, variant: string): Promise<ButtonState> {
  let previous: ButtonState | null = null;
  const state = await waitFor(async () => {
    const current = await buttonState(tab);
    if (current.count !== 1 || current.variant !== variant || current.width <= 0) {
      previous = null;
      return null;
    }
    const stable = previous && previous.x === current.x && previous.y === current.y && previous.width === current.width;
    previous = current;
    if (!stable) {
      await sleep(250);
    }
    return stable ? current : null;
  }, `one stable ${variant} button`, 20000);
  return state!;
}

export async function clickMain(tab: Tab, variant = 'inline'): Promise<void> {
  const s = await waitButton(tab, variant);
  if (variant === 'compact') {
    await tab.click(s.x + s.width / 2, s.y + 24);
  } else {
    await tab.click(s.x + 30, s.y + s.height / 2);
  }
}

export async function chooseMenu(tab: Tab, steps: number, variant = 'inline'): Promise<void> {
  const s = await waitButton(tab, variant);
  if (variant === 'compact') {
    await tab.click(s.x + s.width / 2, s.y + 24);
  } else {
    await tab.click(s.x + s.width - 12, s.y + s.height / 2);
  }
  await sleep(400);
  for (let i = 0; i < steps; i++) {
    await tab.press('ArrowDown');
  }
  await tab.press('Enter');
}

export interface FakeServer {
  url: string;
  close(): Promise<void>;
}

function frame(text: string): Buffer {
  const payload = Buffer.from(text);
  const header = payload.length < 126 ? Buffer.from([0x81, payload.length]) : Buffer.from([0x81, 126, payload.length >> 8, payload.length & 255]);
  return Buffer.concat([header, payload]);
}

export async function startIncompatibleServer(): Promise<FakeServer> {
  const sockets = new Set<Socket>();
  const server: Server = createServer((_, res) => res.end('ok'));
  server.on('upgrade', (req, socket: Socket) => {
    sockets.add(socket);
    const key = String(req.headers['sec-websocket-key']);
    const accept = createHash('sha1').update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64');
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    socket.write(frame(JSON.stringify({ type: 'welcome', protocol: 1, server: 'old', features: ['resume'] })));
    socket.on('error', () => undefined);
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as AddressInfo).port;
  return {
    url: `ws://127.0.0.1:${port}/ws`,
    async close() {
      for (const s of sockets) s.destroy();
      await new Promise((r) => server.close(r));
    },
  };
}
