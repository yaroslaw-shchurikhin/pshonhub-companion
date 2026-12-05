import { ext, extensionVersion, t } from '../browser/api';
import type { RoomSummary } from '../background/hub';
import type { ExtensionRequest, Reply } from '../background/messages';
import { normalizeServerAddress, parsePairingInput } from '../core/address';
import { errorMessageKey, type ErrorCode } from '../core/errors';
import { PROVIDERS } from '../providers/registry';
import type { Settings } from '../settings/settings';
import { localize } from '../ui/i18n';
import { applyTheme } from '../ui/theme';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

let settings: Settings | null = null;

function request<T>(message: ExtensionRequest): Promise<T> {
  return ext.runtime.sendMessage(message) as Promise<T>;
}

function status(id: string, text: string, kind: 'ok' | 'error' | '' = ''): void {
  const el = $(id);
  el.className = `ph-status ${kind}`;
  el.textContent = text;
}

function errorText(code: ErrorCode | undefined): string {
  return t(errorMessageKey(code ?? 'connection_lost'));
}

async function save(changes: Partial<Settings>): Promise<void> {
  const reply = await request<Reply<Settings>>({ type: 'settings:set', changes });
  if (reply.ok && reply.value) {
    settings = reply.value;
    applyTheme(settings.theme);
    status('settings-status', t('saved'), 'ok');
  }
}

async function renderRooms(): Promise<void> {
  const reply = await request<Reply<RoomSummary[]>>({ type: 'rooms' });
  const rooms = reply.value ?? [];
  const current = await request<Reply<Settings>>({ type: 'settings:get' });
  settings = current.value ?? settings;
  const list = $('rooms');
  $('no-rooms').hidden = rooms.length > 0;
  list.replaceChildren(
    ...rooms.map((room) => {
      const li = document.createElement('li');
      const radio = document.createElement('input');
      radio.type = 'radio';
      radio.name = 'default-room';
      radio.checked = settings?.defaultRoom === room.key;
      radio.disabled = !!room.invalid;
      radio.title = t('defaultRoom');
      radio.setAttribute('aria-label', `${t('defaultRoom')}: ${room.name}`);
      radio.addEventListener('change', () => void save({ defaultRoom: room.key }));
      const text = document.createElement('div');
      text.className = 'room-text';
      const name = document.createElement('div');
      name.className = 'room-name';
      name.textContent = room.name;
      const meta = document.createElement('div');
      meta.className = `room-meta ph-small ${room.invalid ? 'error' : 'ph-dim'}`;
      meta.textContent = room.invalid
        ? `${errorText(room.invalid as ErrorCode)} — ${t('pairAgain')}`
        : `${room.memberName} · ${room.server}`;
      text.append(name, meta);
      const remove = document.createElement('button');
      remove.className = 'ph-button danger';
      remove.textContent = t('removeRoom');
      remove.addEventListener('click', async () => {
        remove.disabled = true;
        await request({ type: 'removeRoom', key: room.key });
        await renderRooms();
      });
      li.append(radio, text, remove);
      return li;
    }),
  );
}

function renderSettings(): void {
  if (!settings) {
    return;
  }
  if (document.activeElement !== $('server')) {
    $<HTMLInputElement>('server').value = settings.server;
  }
  $<HTMLSelectElement>('default-mode').value = settings.defaultMode;
  $<HTMLSelectElement>('notifications').value = settings.notifications;
  $<HTMLSelectElement>('theme').value = settings.theme;
  const box = $('providers');
  box.replaceChildren(
    ...PROVIDERS.map((provider) => {
      const label = document.createElement('label');
      const input = document.createElement('input');
      input.type = 'checkbox';
      input.checked = settings!.enabledProviders.includes(provider.id);
      input.addEventListener('change', () => {
        const enabled = PROVIDERS.filter((p) =>
          p.id === provider.id ? input.checked : settings!.enabledProviders.includes(p.id),
        ).map((p) => p.id);
        void save({ enabledProviders: enabled });
      });
      label.append(input, document.createTextNode(t(`provider_${provider.id}`)));
      return label;
    }),
  );
}

async function pair(): Promise<void> {
  const code = $<HTMLInputElement>('code').value;
  const server = $<HTMLInputElement>('server').value;
  const parsed = parsePairingInput(code);
  if (!parsed) {
    status('pair-status', t('errorBadCode'), 'error');
    return;
  }
  if (parsed.server) {
    $<HTMLInputElement>('server').value = parsed.server;
  } else if (!normalizeServerAddress(server)) {
    status('pair-status', t('errorInvalidAddress'), 'error');
    return;
  }
  const button = $<HTMLButtonElement>('pair');
  button.disabled = true;
  status('pair-status', t('working'));
  try {
    const reply = await request<Reply<RoomSummary>>({ type: 'pair', server, code });
    if (reply.ok && reply.value) {
      status('pair-status', t('paired', reply.value.name), 'ok');
      $<HTMLInputElement>('code').value = '';
      const current = await request<Reply<Settings>>({ type: 'settings:get' });
      settings = current.value ?? settings;
      renderSettings();
      await renderRooms();
    } else {
      status('pair-status', reply.code === 'unauthorized' ? t('errorBadCode') : errorText(reply.code), 'error');
    }
  } finally {
    button.disabled = false;
  }
}

async function checkServer(): Promise<void> {
  const server = $<HTMLInputElement>('server').value;
  status('pair-status', t('working'));
  const reply = await request<Reply>({ type: 'checkServer', server });
  status('pair-status', reply.ok ? t('serverCompatible') : errorText(reply.code), reply.ok ? 'ok' : 'error');
  const normalized = normalizeServerAddress(server);
  if (reply.ok && normalized) {
    $<HTMLInputElement>('server').value = normalized;
    await save({ server: normalized });
  }
}

function bind(): void {
  $('pair').addEventListener('click', () => void pair());
  $('code').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      void pair();
    }
  });
  $('check-server').addEventListener('click', () => void checkServer());
  $<HTMLSelectElement>('default-mode').addEventListener('change', (e) =>
    void save({ defaultMode: (e.target as HTMLSelectElement).value as Settings['defaultMode'] }),
  );
  $<HTMLSelectElement>('notifications').addEventListener('change', (e) =>
    void save({ notifications: (e.target as HTMLSelectElement).value as Settings['notifications'] }),
  );
  $<HTMLSelectElement>('theme').addEventListener('change', (e) =>
    void save({ theme: (e.target as HTMLSelectElement).value as Settings['theme'] }),
  );
}

async function main(): Promise<void> {
  localize(document);
  $('version').textContent = `v${extensionVersion()}`;
  bind();
  const fromUrl = new URLSearchParams(location.search).get('pair');
  if (fromUrl) {
    $<HTMLInputElement>('code').value = fromUrl;
  }
  const reply = await request<Reply<Settings>>({ type: 'settings:get' });
  settings = reply.value ?? null;
  applyTheme(settings?.theme ?? 'system');
  renderSettings();
  await renderRooms();
}

void main();
