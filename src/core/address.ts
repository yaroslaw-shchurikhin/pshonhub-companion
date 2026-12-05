export interface PairingInput {
  server?: string;
  code: string;
}

const CODE_PATTERN = /^[0-9A-Za-z]{4}[- ]?[0-9A-Za-z]{4}$/;

export function normalizeServerAddress(input: string): string | null {
  let text = input.trim();
  if (!text) {
    return null;
  }
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) {
    text = `ws://${text}`;
  }
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return null;
  }
  const scheme = url.protocol.toLowerCase();
  if (scheme === 'http:') {
    url.protocol = 'ws:';
  } else if (scheme === 'https:') {
    url.protocol = 'wss:';
  } else if (scheme !== 'ws:' && scheme !== 'wss:') {
    return null;
  }
  if (!url.hostname || url.username || url.password) {
    return null;
  }
  const path = url.pathname === '' || url.pathname === '/' ? '/ws' : url.pathname;
  return `${url.protocol}//${url.host}${path}`;
}

export function healthUrl(server: string): string {
  const url = new URL(server);
  url.protocol = url.protocol === 'wss:' ? 'https:' : 'http:';
  url.pathname = '/health';
  url.search = '';
  return url.toString();
}

export function serverOrigin(server: string): string {
  const url = new URL(server);
  return `${url.protocol}//${url.host}`;
}

export function parsePairingInput(input: string): PairingInput | null {
  const text = input.trim();
  if (CODE_PATTERN.test(text)) {
    return { code: text.toUpperCase() };
  }
  if (!text.toLowerCase().startsWith('pshonhub://')) {
    return null;
  }
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return null;
  }
  const code = url.searchParams.get('code') ?? '';
  if (!CODE_PATTERN.test(code)) {
    return null;
  }
  const server = url.searchParams.get('server');
  const normalized = server ? normalizeServerAddress(server) : null;
  return normalized ? { server: normalized, code: code.toUpperCase() } : { code: code.toUpperCase() };
}
