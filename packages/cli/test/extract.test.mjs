import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const example = path.join(root, '..', '..', 'examples', 'shadcn-neutral');
const bin = path.join(root, 'bin', 'stroma.mjs');
// Node alone on the PATH; HOME is the real one, where Playwright keeps its Chromium.
const env = { PATH: path.dirname(process.execPath), HOME: os.homedir(), ...(process.env.PLAYWRIGHT_BROWSERS_PATH ? { PLAYWRIGHT_BROWSERS_PATH: process.env.PLAYWRIGHT_BROWSERS_PATH } : {}) };
const stroma = (cwd, ...args) => spawnSync(process.execPath, [bin, ...args], { cwd, env, encoding: 'utf8' });
const read = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
const write = (file, value) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value)); };

before(() => {
  const storybook = path.join(example, 'storybook');
  if (fs.existsSync(path.join(storybook, 'storybook-static', 'index.json'))) return;
  for (const args of [['install', '--frozen-lockfile'], ['run', 'build-storybook']]) {
    assert.equal(spawnSync('pnpm', args, { cwd: storybook, stdio: 'inherit', env: { ...process.env, STORYBOOK_DISABLE_TELEMETRY: '1' } }).status, 0);
  }
});

/** A project around a one-story stand-in for a Storybook build. */
function project(source = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stroma-cli-extract-'));
  write(path.join(dir, 'sb/index.json'), { v: 5, entries: { 'chip--default': { type: 'story', id: 'chip--default' } } });
  write(path.join(dir, 'sb/iframe.html'), `<!doctype html><style>.chip { padding: 4px; background-color: #1976d2 }</style>
<div id="storybook-root"><div class="chip" data-slot="chip">x</div></div>
<script>window.__STORYBOOK_PREVIEW__ = { ready: async () => {}, storyStore: {
  loadStory: async () => ({ title: 'Chip', name: 'Default', argTypes: {} }), projectAnnotations: {}, args: { get: () => ({}) } } };</script>`);
  write(path.join(dir, 'stroma.config.json'), { source: { storybookBuild: 'sb', license: 'MIT', ...source }, package: { name: 'acme_ui', path: 'packages/acme_ui' } });
  const out = (f) => path.join(dir, 'design-system', f);
  return { dir, dsir: out('acme_ui.dsir.json'), lock: out('dsir.lock'), override: (name, value) => write(out(`overrides/${name}`), value) };
}

test('extract writes the same DSIR and lock twice, applying overrides in name order', () => {
  const p = project({ version: '1.2.0' });
  p.override('b.json', { components: { Pill: { role: 'status' } } }); // needs a.json's rename to have happened
  p.override('a.json', { components: { Chip: { name: 'Pill' } } });
  const first = stroma(p.dir, 'extract');
  assert.equal(first.status, 0, first.stderr);
  const [dsir, lock] = [fs.readFileSync(p.dsir, 'utf8'), fs.readFileSync(p.lock, 'utf8')];
  assert.deepEqual(read(p.dsir).components.map((c) => [c.name, c.role]), [['Pill', 'status']]);
  assert.equal(read(p.lock).version, '1.2.0');
  assert.deepEqual(Object.keys(read(p.lock).overrides), ['design-system/overrides/a.json', 'design-system/overrides/b.json']);
  assert.equal(stroma(p.dir, 'extract').status, 0);
  assert.equal(fs.readFileSync(p.dsir, 'utf8'), dsir);
  assert.equal(fs.readFileSync(p.lock, 'utf8'), lock);
});

test('an override naming nothing fails, naming it, and writes no DSIR', () => {
  const p = project();
  p.override('a.json', { components: { Ghost: { name: 'Pill' } } });
  const run = stroma(p.dir, 'extract');
  assert.equal(run.status, 1);
  assert.match(run.stderr, /overrides\/a\.json: .*component "Ghost" does not exist/);
  assert.equal(fs.existsSync(p.dsir), false);
});

test('a story with no marked root says to set source.root', () => {
  const p = project();
  const html = path.join(p.dir, 'sb/iframe.html');
  fs.writeFileSync(html, fs.readFileSync(html, 'utf8').replace(' data-slot="chip"', ''));
  const run = stroma(p.dir, 'extract');
  assert.equal(run.status, 1);
  assert.match(run.stderr, /no component root.*Set "source\.root"/s);
});

test('extract refuses a source it may not or cannot read, saying why', () => {
  for (const [source, why] of [
    [{ license: undefined }, /needs "source\.license"/],
    [{ license: 'NOASSERTION' }, /needs "source\.license"/],
    [{ license: 'CC-BY-ND-4.0' }, /needs "source\.license"/],
    [{ storybookBuild: undefined, storybook: 'https://sb.acme.dev' }, /URL is not supported yet/],
    [{ storybookBuild: 'nowhere' }, /not a Storybook build/],
  ]) {
    const p = project(source);
    const run = stroma(p.dir, 'extract');
    assert.equal(run.status, 1, JSON.stringify(source));
    assert.match(run.stderr, why);
    assert.equal(fs.existsSync(p.dsir), false);
  }
});

test('on the shadcn example, extract infers the committed tokens and components', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stroma-cli-shadcn-'));
  const config = read(path.join(example, 'stroma.config.json'));
  config.source.storybookBuild = path.join(example, 'storybook', 'storybook-static');
  write(path.join(dir, 'stroma.config.json'), config);
  fs.copyFileSync(path.join(example, 'overrides.json'), path.join(dir, 'overrides.json'));
  const run = stroma(dir, 'extract');
  assert.equal(run.status, 0, run.stderr);
  const [got, want] = [read(path.join(dir, config.dsir)), read(path.join(example, config.dsir))];
  // source.hash covers the extraction's index, which has gained sections since the committed file was written.
  assert.deepEqual(got.tokens, want.tokens);
  // A width that hugs its text differs by under a pixel between macOS (the committed file) and Linux; all else is exact.
  got.components.forEach((c, i) => c.rules.forEach((r, j) => {
    const w = want.components[i]?.rules[j]?.set.w;
    if (typeof w === 'number' && Math.abs(r.set.w - w) < 1) r.set.w = w;
  }));
  assert.deepEqual(got.components, want.components);
});
