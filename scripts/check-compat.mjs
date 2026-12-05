import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const dist = resolve(root, process.argv[2] ?? 'dist');
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const errors = [];

const ALLOWED_PERMISSIONS = new Set(['storage', 'contextMenus', 'notifications', 'activeTab']);
const ALLOWED_HOSTS = /^\*:\/\/(www\.|m\.|music\.|clips\.)?(youtube\.com|youtu\.be|youtube-nocookie\.com|twitch\.tv)\/\*$/;
const FORBIDDEN_FILES = /(\.map|\.pem|\.key|\.p12|\.env|\.npmrc|\.git\b|id_rsa|credentials)/i;
const FORBIDDEN_TEXT = [/ghp_[A-Za-z0-9]{20,}/, /github_pat_[A-Za-z0-9_]{20,}/, /-----BEGIN [A-Z ]*PRIVATE KEY-----/, /\/Users\/[^/]+\//];
const REQUIRED_FILES = ['manifest.json', 'background.js', 'content.js', 'popup.html', 'popup.js', 'options.html', 'options.js', 'ui/theme.css', 'icons/icon-128.png', '_locales/en/messages.json', '_locales/ru/messages.json'];

function fail(target, message) {
  errors.push(`${target}: ${message}`);
}

function files(dir) {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? files(path) : [path];
  });
}

function sourceKeys() {
  const keys = new Set();
  const scan = (dir) => {
    for (const path of files(dir)) {
      const text = readFileSync(path, 'utf8');
      for (const match of text.matchAll(/\bt\('([A-Za-z_]+)'/g)) keys.add(match[1]);
      for (const match of text.matchAll(/data-i18n(?:-title|-placeholder)?="([A-Za-z_]+)"/g)) keys.add(match[1]);
      for (const match of text.matchAll(/:\s*'((?:error|menu|action)[A-Z][A-Za-z]+)'/g)) keys.add(match[1]);
      for (const match of text.matchAll(/__MSG_([A-Za-z_]+)__/g)) keys.add(match[1]);
    }
  };
  scan(join(root, 'src'));
  scan(join(root, 'public'));
  return keys;
}

function checkTarget(target) {
  const dir = join(dist, target);
  if (!existsSync(dir)) {
    fail(target, `missing build directory ${relative(root, dir)}`);
    return;
  }
  for (const file of REQUIRED_FILES) {
    if (!existsSync(join(dir, file))) fail(target, `missing ${file}`);
  }
  const manifest = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));
  if (manifest.manifest_version !== 3) fail(target, 'manifest_version is not 3');
  if (manifest.version !== pkg.version) fail(target, `version ${manifest.version} does not match package.json ${pkg.version}`);
  if (!/^\d+(\.\d+){0,3}$/.test(manifest.version)) fail(target, 'version format is not valid for browsers');
  for (const permission of manifest.permissions ?? []) {
    if (!ALLOWED_PERMISSIONS.has(permission)) fail(target, `unexpected permission ${permission}`);
  }
  for (const host of manifest.host_permissions ?? []) {
    if (!ALLOWED_HOSTS.test(host)) fail(target, `unexpected host permission ${host}`);
  }
  if (manifest.optional_permissions || manifest.optional_host_permissions) fail(target, 'optional permissions are not expected');
  if (target === 'firefox') {
    const gecko = manifest.browser_specific_settings?.gecko;
    if (!gecko?.id) fail(target, 'gecko id is missing');
    if (!manifest.background?.scripts?.length) fail(target, 'background.scripts is missing');
    if (manifest.background?.service_worker) fail(target, 'service_worker is not supported by Firefox');
    if (JSON.stringify(gecko?.data_collection_permissions?.required) !== '["none"]') fail(target, 'data_collection_permissions must be none');
  } else {
    if (!manifest.background?.service_worker) fail(target, 'background.service_worker is missing');
    if (manifest.background?.scripts) fail(target, 'background.scripts is not expected for Chromium');
    if (manifest.browser_specific_settings) fail(target, 'browser_specific_settings is not expected for Chromium');
  }
  const en = JSON.parse(readFileSync(join(dir, '_locales/en/messages.json'), 'utf8'));
  const ru = JSON.parse(readFileSync(join(dir, '_locales/ru/messages.json'), 'utf8'));
  for (const key of Object.keys(en)) if (!(key in ru)) fail(target, `ru locale is missing ${key}`);
  for (const key of Object.keys(ru)) if (!(key in en)) fail(target, `en locale is missing ${key}`);
  for (const [locale, messages] of [['en', en], ['ru', ru]]) {
    for (const [key, entry] of Object.entries(messages)) {
      for (const match of entry.message.matchAll(/\$([A-Za-z_]+)\$/g)) {
        if (!entry.placeholders?.[match[1].toLowerCase()]) fail(target, `${locale}/${key} has no placeholder ${match[1]}`);
      }
    }
  }
  for (const key of sourceKeys()) {
    if (!(key in en)) fail(target, `locale key ${key} is used but not defined`);
  }
  for (const provider of ['youtube', 'twitch', 'web']) {
    if (!(`provider_${provider}` in en)) fail(target, `locale key provider_${provider} is missing`);
  }
  for (const path of files(dir)) {
    const name = relative(dir, path);
    if (FORBIDDEN_FILES.test(name)) fail(target, `forbidden file ${name}`);
    if (/\.(js|json|html|css|txt)$/.test(name)) {
      const text = readFileSync(path, 'utf8');
      for (const pattern of FORBIDDEN_TEXT) {
        if (pattern.test(text)) fail(target, `${name} contains forbidden text ${pattern}`);
      }
      if (name.endsWith('.js') && /sourceMappingURL/.test(text) && process.env.ALLOW_SOURCEMAPS !== '1') {
        fail(target, `${name} contains a source map`);
      }
      if (name.endsWith('.js') && /\beval\(|new Function\(/.test(text)) fail(target, `${name} uses dynamic code evaluation`);
    }
  }
  const background = readFileSync(join(dir, 'background.js'), 'utf8');
  if (/globalThis\.__pshonhub\b/.test(background) && process.env.ALLOW_SOURCEMAPS !== '1') fail(target, 'development hooks are in the bundle');
  const content = readFileSync(join(dir, 'content.js'), 'utf8');
  if (/indexedDB|IndexedDbCredentialStore|companion_auth/.test(content)) fail(target, 'content script references credential storage or authentication');
}

for (const target of ['firefox', 'chromium']) checkTarget(target);

if (errors.length) {
  console.error(errors.map((e) => `FAIL ${e}`).join('\n'));
  process.exit(1);
}
console.log('Compatibility checks passed for firefox and chromium.');
