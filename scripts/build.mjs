import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { build } from 'vite';
import { localeMessages } from './locales.mjs';
import { zipDirectory } from './zip.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const { values } = parseArgs({
  options: {
    mode: { type: 'string', default: 'production' },
    target: { type: 'string', default: 'all' },
    watch: { type: 'boolean', default: false },
    package: { type: 'boolean', default: false },
    out: { type: 'string', default: 'dist' },
  },
});

const MODE = values.mode === 'development' ? 'development' : 'production';
const DEV = MODE === 'development';
const TARGETS = values.target === 'all' ? ['firefox', 'chromium'] : [values.target];
for (const target of TARGETS) {
  if (target !== 'firefox' && target !== 'chromium') {
    throw new Error(`Unknown target: ${target}`);
  }
}
const OUT = resolve(root, values.out);
const BUNDLE = join(OUT, '.bundle');
const ENTRIES = {
  background: 'src/background/index.ts',
  content: 'src/content/index.ts',
  popup: 'src/popup/index.ts',
  options: 'src/options/index.ts',
};
const STYLES = ['src/ui/theme.css', 'src/ui/popup.css', 'src/ui/options.css'];
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));

function viteConfig(name, entry, extra = {}) {
  return {
    root,
    configFile: false,
    logLevel: 'warn',
    mode: MODE,
    define: { __DEV__: JSON.stringify(DEV), 'process.env.NODE_ENV': JSON.stringify(MODE) },
    build: {
      outDir: BUNDLE,
      emptyOutDir: false,
      target: ['firefox128', 'chrome116'],
      minify: false,
      sourcemap: DEV ? 'inline' : false,
      reportCompressedSize: false,
      copyPublicDir: false,
      lib: { entry: resolve(root, entry), formats: ['iife'], name: `pshonhub_${name}`, fileName: () => `${name}.js` },
      rolldownOptions: { output: { codeSplitting: false } },
      ...extra,
    },
  };
}

async function loadManifestModule() {
  const outDir = join(OUT, '.manifest');
  await build({
    root,
    configFile: false,
    logLevel: 'warn',
    build: {
      outDir,
      emptyOutDir: true,
      ssr: resolve(root, 'src/manifest.ts'),
      minify: false,
      reportCompressedSize: false,
      copyPublicDir: false,
      rolldownOptions: { output: { entryFileNames: 'manifest.mjs', format: 'es' } },
    },
  });
  const module = await import(`${pathToFileURL(join(outDir, 'manifest.mjs')).href}?t=${Date.now()}`);
  rmSync(outDir, { recursive: true, force: true });
  return module;
}

function assemble(target, manifestModule) {
  const dir = join(OUT, target);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  cpSync(join(root, 'public'), dir, { recursive: true });
  for (const name of Object.keys(ENTRIES)) {
    cpSync(join(BUNDLE, `${name}.js`), join(dir, `${name}.js`));
  }
  mkdirSync(join(dir, 'ui'), { recursive: true });
  for (const style of STYLES) {
    cpSync(join(root, style), join(dir, 'ui', style.split('/').pop()));
  }
  ['en', 'ru'].forEach((locale, index) => {
    mkdirSync(join(dir, '_locales', locale), { recursive: true });
    writeFileSync(join(dir, '_locales', locale, 'messages.json'), `${JSON.stringify(localeMessages(index), null, 2)}\n`);
  });
  const manifest = manifestModule.buildManifest(target, pkg.version);
  writeFileSync(join(dir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  return dir;
}

function packageTarget(target, dir) {
  const artifacts = resolve(root, 'artifacts');
  mkdirSync(artifacts, { recursive: true });
  const ext = target === 'firefox' ? 'xpi' : 'zip';
  const file = join(artifacts, `pshonhub-companion-${pkg.version}-${target}.${ext}`);
  const data = zipDirectory(dir);
  writeFileSync(file, data);
  const sha = createHash('sha256').update(data).digest('hex');
  console.log(`${file.slice(root.length + 1)}  ${data.length} bytes  sha256 ${sha}`);
  return { file, sha };
}

async function buildAll() {
  rmSync(BUNDLE, { recursive: true, force: true });
  mkdirSync(BUNDLE, { recursive: true });
  for (const [name, entry] of Object.entries(ENTRIES)) {
    await build(viteConfig(name, entry));
  }
  const manifestModule = await loadManifestModule();
  const dirs = TARGETS.map((target) => [target, assemble(target, manifestModule)]);
  if (values.package) {
    const sums = dirs.map(([target, dir]) => packageTarget(target, dir));
    writeFileSync(
      resolve(root, 'artifacts', 'SHA256SUMS'),
      sums.map(({ file, sha }) => `${sha}  ${file.split('/').pop()}`).join('\n') + '\n',
    );
  }
  rmSync(BUNDLE, { recursive: true, force: true });
  console.log(`Built ${TARGETS.join(', ')} (${MODE}) in ${values.out}/`);
}

await buildAll();

if (values.watch) {
  const { watch } = await import('node:fs');
  let timer = null;
  let running = false;
  let again = false;
  const rerun = async () => {
    if (running) {
      again = true;
      return;
    }
    running = true;
    try {
      await buildAll();
    } catch (error) {
      console.error(error);
    }
    running = false;
    if (again) {
      again = false;
      await rerun();
    }
  };
  for (const dir of ['src', 'public', 'scripts']) {
    watch(join(root, dir), { recursive: true }, () => {
      clearTimeout(timer);
      timer = setTimeout(rerun, 150);
    });
  }
  console.log('Watching for changes.');
}
