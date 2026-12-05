import { describe, expect, it } from 'vitest';
import { healthUrl, normalizeServerAddress, parsePairingInput, serverOrigin } from '../../src/core/address';

describe('normalizeServerAddress', () => {
  it.each([
    ['example.org:8787', 'ws://example.org:8787/ws'],
    ['  ws://example.org:8787  ', 'ws://example.org:8787/ws'],
    ['https://hub.example.org', 'wss://hub.example.org/ws'],
    ['http://127.0.0.1:8787/', 'ws://127.0.0.1:8787/ws'],
    ['wss://hub.example.org/custom/ws', 'wss://hub.example.org/custom/ws'],
    ['[::1]:8787', 'ws://[::1]:8787/ws'],
  ])('normalizes %s', (input, expected) => {
    expect(normalizeServerAddress(input)).toBe(expected);
  });

  it.each(['', '   ', 'ftp://example.org', 'ws://user:pass@example.org', 'javascript:alert(1)', 'ws://'])(
    'rejects %j',
    (input) => {
      expect(normalizeServerAddress(input)).toBeNull();
    },
  );
});

describe('server helpers', () => {
  it('builds the health URL and origin', () => {
    expect(healthUrl('wss://hub.example.org/ws')).toBe('https://hub.example.org/health');
    expect(healthUrl('ws://127.0.0.1:8787/ws')).toBe('http://127.0.0.1:8787/health');
    expect(serverOrigin('ws://127.0.0.1:8787/ws')).toBe('ws://127.0.0.1:8787');
  });
});

describe('parsePairingInput', () => {
  it('accepts a raw code in different forms', () => {
    expect(parsePairingInput('abcd-1234')).toEqual({ code: 'ABCD-1234' });
    expect(parsePairingInput(' ABCD1234 ')).toEqual({ code: 'ABCD1234' });
    expect(parsePairingInput('ABCD 1234')).toEqual({ code: 'ABCD 1234' });
  });

  it('accepts a pairing link with a server', () => {
    const link = `pshonhub://pair?server=${encodeURIComponent('ws://192.168.1.5:8787/ws')}&code=K7QM-2XPA`;
    expect(parsePairingInput(link)).toEqual({ server: 'ws://192.168.1.5:8787/ws', code: 'K7QM-2XPA' });
  });

  it('keeps the code when the link server is not valid', () => {
    expect(parsePairingInput('pshonhub://pair?server=ftp%3A%2F%2Fx&code=K7QM2XPA')).toEqual({ code: 'K7QM2XPA' });
  });

  it.each(['', 'ABC', 'ABCD-12345', 'https://example.org/?code=ABCD1234', 'pshonhub://pair?code=bad'])('rejects %j', (input) => {
    expect(parsePairingInput(input)).toBeNull();
  });
});
