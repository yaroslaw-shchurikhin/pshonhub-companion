import { readFileSync } from 'node:fs';

const tag = (process.argv[2] ?? '').replace(/^v/, '');
const text = readFileSync(new URL('../CHANGELOG.md', import.meta.url), 'utf8');
const start = text.indexOf(`## ${tag}`);
if (start < 0) {
  console.log(`PshonHub Companion ${tag}`);
} else {
  const rest = text.slice(start).split('\n').slice(1);
  const end = rest.findIndex((line) => line.startsWith('## '));
  console.log((end < 0 ? rest : rest.slice(0, end)).join('\n').trim());
}
