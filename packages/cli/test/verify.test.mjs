import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { scorecard } from '../src/scorecard.mjs';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const repo = path.join(root, '..', '..');
const example = path.join(repo, 'examples', 'carbon');
const bin = path.join(root, 'bin', 'stroma.mjs');
const stroma = (cwd, ...args) => spawnSync(process.execPath, [bin, ...args], { cwd, encoding: 'utf8' });
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'stroma-cli-verify-'));
const sh = (cmd, args, cwd) => assert.equal(spawnSync(cmd, args, { cwd, stdio: 'inherit', env: { ...process.env, STORYBOOK_DISABLE_TELEMETRY: '1' } }).status, 0, `${cmd} ${args.join(' ')}`);

before(() => {
  for (const name of ['carbon', 'shadcn-neutral']) {
    const storybook = path.join(repo, 'examples', name, 'storybook');
    if (fs.existsSync(path.join(storybook, 'storybook-static', 'index.json'))) continue;
    sh('pnpm', ['install', '--frozen-lockfile'], storybook);
    sh('pnpm', ['run', 'build-storybook'], storybook);
  }
});

/** A copy of the Carbon example's DSIR, config and committed package, pointing at the example's Storybook build. */
function carbon() {
  const dir = tmp();
  fs.cpSync(path.join(example, 'inferred'), path.join(dir, 'inferred'), { recursive: true });
  const config = JSON.parse(fs.readFileSync(path.join(example, 'stroma.config.json'), 'utf8'));
  config.source.storybookBuild = path.join(example, 'storybook', 'storybook-static');
  fs.writeFileSync(path.join(dir, 'stroma.config.json'), JSON.stringify(config));
  const pkg = path.join(dir, config.package.path);
  fs.cpSync(path.join(example, config.package.path), pkg, { recursive: true, filter: (s) => !/\/(fonts|build|\.dart_tool)(\/|$)/.test(s) });
  return { dir, pkg, dsir: path.join(dir, config.dsir) };
}
const snapshot = (dir) => fs.readdirSync(dir).sort().map((f) => [f, fs.readFileSync(path.join(dir, f)).toString('base64')]);

test('verify fails on a missing font and on a stale package before rendering anything', () => {
  const { dir, pkg } = carbon();
  const noFont = stroma(dir, 'verify');
  assert.equal(noFont.status, 1);
  assert.match(noFont.stderr, /missing fonts: .*IBMPlexSans-Regular\.ttf/);
  fs.appendFileSync(path.join(pkg, 'lib/src/tokens.dart'), '// edited\n');
  const stale = stroma(dir, 'verify');
  assert.equal(stale.status, 1);
  assert.match(stale.stderr, /stale: .*tokens\.dart/);
  assert.equal(fs.existsSync(path.join(dir, '.stroma')), false);
});

test('on the Carbon example every cell passes, and the DSIR and goldens are untouched', () => {
  const { dir, pkg, dsir } = carbon();
  sh(path.join(repo, 'tool', 'pin-fonts.sh'), [pkg], repo);
  const before = [fs.readFileSync(dsir, 'utf8'), snapshot(path.join(pkg, 'test', 'goldens'))];
  const run = stroma(dir, 'verify');
  assert.equal(run.status, 0, run.stdout + run.stderr);
  assert.match(fs.readFileSync(path.join(dir, 'inferred', 'scorecard.md'), 'utf8'), /\*\*Passed:\*\* 780 of 780/);
  assert.deepEqual([fs.readFileSync(dsir, 'utf8'), snapshot(path.join(pkg, 'test', 'goldens'))], before);
});

test('on shadcn every component is compared, and a wrong colour in one card part fails that part alone', () => {
  const from = path.join(repo, 'examples', 'shadcn-neutral');
  const dir = tmp();
  const config = JSON.parse(fs.readFileSync(path.join(from, 'stroma.config.json'), 'utf8'));
  config.source.storybookBuild = path.join(from, 'storybook', 'storybook-static');
  config.scribMapping = path.resolve(from, config.scribMapping);
  delete config.overrides;
  fs.writeFileSync(path.join(dir, 'stroma.config.json'), JSON.stringify(config));
  const dsir = JSON.parse(fs.readFileSync(path.join(from, config.dsir), 'utf8'));
  for (const rule of dsir.components.find((c) => c.name === 'CardDescription').rules) if (rule.set.fg) rule.set.fg = { token: 'destructive', alpha: 1 };
  fs.mkdirSync(path.join(dir, 'inferred'), { recursive: true });
  fs.writeFileSync(path.join(dir, config.dsir), JSON.stringify(dsir));
  const pkg = path.join(dir, config.package.path);
  fs.cpSync(path.join(from, config.package.path), pkg, { recursive: true, filter: (s) => !/\/(fonts|build|\.dart_tool)(\/|$)/.test(s) });
  sh(path.join(repo, 'tool', 'pin-fonts.sh'), [pkg], repo);
  const emitted = stroma(dir, 'emit');
  assert.equal(emitted.status, 0, emitted.stderr);
  const run = stroma(dir, 'verify');
  assert.equal(run.status, 1, run.stdout + run.stderr);
  const card = fs.readFileSync(path.join(dir, 'inferred', 'scorecard.md'), 'utf8');
  const rows = [...card.matchAll(/^\| (\w+) \| (pass|partial|fail|not verified) \|/gm)].map((m) => [m[1], m[2]]);
  assert.equal(rows.length, 9);
  // The scorecard is the message: it says what differed, which matters on a machine you cannot see.
  assert.deepEqual(rows.filter(([, status]) => status === 'fail' || status === 'not verified'), [['CardDescription', 'fail']], card);
});

test('the scorecard fails on a failed gate or on no cells, and never passes a component it did not compare', () => {
  const dsir = { components: [{ name: 'Button' }, { name: 'Card' }, { name: 'Tag', unsupported: [{ what: 'outline', why: 'not modelled' }] }] };
  const byComponent = { button: { cells: 2, pass: 1 }, tag: { cells: 1, pass: 1 } };
  const failures = { 'button textColor': { count: 1, worst: { id: 'button.a.rest', chrome: '#000000', flutter: '#ffffff' } } };
  const bad = scorecard({ dsir, summary: { cells: 3, passed: 2, byComponent, failures }, skipped: [{ why: 'Flutter draws no such cell' }] });
  assert.equal(bad.ok, false);
  for (const line of [/\| Button \| fail \| 1 of 2/, /\| Card \| not verified \| 0/, /\| Tag \| partial \|/, /\| button \| textColor \| 1 \|/, /outline: not modelled/, /Flutter draws no such cell \| 1/]) assert.match(bad.text, line);
  assert.equal(scorecard({ dsir, summary: { cells: 0, passed: 0, byComponent: {}, failures: {} }, skipped: [] }).ok, false);
});
