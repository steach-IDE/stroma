import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const repo = path.join(root, '..', '..');
const bin = path.join(root, 'bin', 'stroma.mjs');
// Node alone: no Dart (or anything else) on the PATH when the CLI runs.
const env = { PATH: path.dirname(process.execPath), HOME: os.tmpdir() };
const stroma = (cwd, ...args) => spawnSync(process.execPath, [bin, ...args], { cwd, env, encoding: 'utf8' });
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'stroma-cli-'));

/** A copy of an example without its Storybook, fonts and build output: its DSIR, its config and its committed package. */
function copyExample(name, pkg) {
  const dir = tmp();
  const from = path.join(repo, 'examples', name);
  fs.cpSync(path.join(from, 'inferred'), path.join(dir, 'inferred'), { recursive: true });
  fs.copyFileSync(path.join(from, 'stroma.config.json'), path.join(dir, 'stroma.config.json'));
  fs.cpSync(path.join(from, 'packages', pkg), path.join(dir, 'packages', pkg), { recursive: true, filter: (s) => !/\/(fonts|build|\.dart_tool)(\/|$)/.test(s) });
  return dir;
}

test('emit --check, with Node alone, finds each example up to date: the JS emitter writes what the Dart one did', () => {
  for (const example of ['shadcn-neutral', 'carbon', 'mui']) {
    const run = stroma(path.join(repo, 'examples', example), 'emit', '--check');
    assert.equal(run.status, 0, `${example}: ${run.stdout}${run.stderr}`);
    assert.match(run.stdout, /is up to date/);
  }
});

test('emit --check fails, naming the file, for an edited, a missing and a no-longer-emitted file; emit repairs all three', () => {
  const dir = copyExample('carbon', 'carbon_ui');
  const tag = path.join(dir, 'packages/carbon_ui/lib/src/components/tag.dart');
  const tokens = path.join(dir, 'packages/carbon_ui/lib/src/tokens.dart');
  const old = path.join(dir, 'packages/carbon_ui/lib/src/components/old.dart');
  assert.equal(stroma(dir, 'emit', '--check').status, 0, 'the copy starts clean');
  fs.appendFileSync(tag, '// edited by hand\n');
  fs.rmSync(tokens);
  fs.writeFileSync(old, '// a component that was removed\n');
  fs.appendFileSync(path.join(dir, 'packages/carbon_ui/.stroma-files'), 'lib/src/components/old.dart\n'); // Stroma wrote it once
  const run = stroma(dir, 'emit', '--check');
  assert.equal(run.status, 1);
  assert.match(run.stderr, /stale: packages\/carbon_ui\/lib\/src\/components\/tag\.dart/);
  assert.match(run.stderr, /stale: packages\/carbon_ui\/lib\/src\/tokens\.dart/);
  assert.match(run.stderr, /stale: packages\/carbon_ui\/lib\/src\/components\/old\.dart is no longer emitted/);
  assert.equal(stroma(dir, 'emit').status, 0);
  assert.equal(fs.existsSync(old), false, 'the file that is no longer emitted is removed');
  assert.equal(stroma(dir, 'emit', '--check').status, 0, 'and a check afterwards is clean');
});

test('emit never deletes or overwrites what it did not generate', () => {
  const dir = copyExample('carbon', 'carbon_ui');
  const pkg = path.join(dir, 'packages/carbon_ui');
  const mine = ['lib/src/custom/data_grid.dart', 'lib/src/components/mine.dart', 'CHANGELOG.md'].map((f) => path.join(pkg, f));
  for (const f of mine) { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, 'mine'); }
  assert.equal(stroma(dir, 'emit').status, 0);
  assert.equal(stroma(dir, 'emit', '--check').status, 0);
  for (const f of mine) assert.equal(fs.readFileSync(f, 'utf8'), 'mine', f);

  const outside = path.join(dir, 'packages', 'keep.txt');
  fs.writeFileSync(outside, 'keep');
  fs.appendFileSync(path.join(pkg, '.stroma-files'), '../keep.txt\n');
  const escaped = stroma(dir, 'emit');
  assert.equal(escaped.status, 1);
  assert.match(escaped.stderr, /outside the package/);
  assert.equal(fs.readFileSync(outside, 'utf8'), 'keep');

  fs.rmSync(path.join(pkg, '.stroma-files'));
  fs.writeFileSync(path.join(pkg, 'pubspec.yaml'), 'name: my_app\n');
  const theirs = stroma(dir, 'emit');
  assert.equal(theirs.status, 1);
  assert.match(theirs.stderr, /did not generate/);
  assert.equal(fs.readFileSync(path.join(pkg, 'pubspec.yaml'), 'utf8'), 'name: my_app\n');

  const config = path.join(dir, 'stroma.config.json');
  fs.writeFileSync(config, JSON.stringify({ ...JSON.parse(fs.readFileSync(config, 'utf8')), handWritten: ['DataGrid'] }));
  assert.match(stroma(dir, 'emit').stderr, /"handWritten" is not supported yet \(DataGrid/);
});

test('a DSIR the emitter cannot print, and a DSIR that is not there, fail with the reason', () => {
  const dir = copyExample('carbon', 'carbon_ui');
  const file = path.join(dir, 'inferred/carbon.dsir.json');
  const dsir = JSON.parse(fs.readFileSync(file, 'utf8'));
  dsir.components[0].rules[0].set.mixBlendMode = 'multiply';
  fs.writeFileSync(file, JSON.stringify(dsir));
  const bad = stroma(dir, 'emit');
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /unknown key "mixBlendMode"/);
  const noAlpha = JSON.parse(fs.readFileSync(path.join(repo, 'examples/carbon/inferred/carbon.dsir.json'), 'utf8'));
  noAlpha.components[0].rules[0].set.bg = { token: 'cds-background' };
  fs.writeFileSync(file, JSON.stringify(noAlpha));
  const invalid = stroma(dir, 'emit');
  assert.equal(invalid.status, 1);
  assert.match(invalid.stderr, /is not a valid DSIR:\n\s+\/components\/0\/rules\/0\/set\/bg/);
  fs.rmSync(file);
  const missing = stroma(dir, 'emit');
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /DSIR .*carbon\.dsir\.json does not exist/);
});

test('init writes a config that emit reads, and refuses to overwrite or to accept a bad package name', () => {
  const dir = tmp();
  const init = stroma(dir, 'init', '--storybook', 'https://storybook.acme.dev', '--name', 'acme_ui');
  assert.equal(init.status, 0, init.stderr);
  const cfg = JSON.parse(fs.readFileSync(path.join(dir, 'stroma.config.json'), 'utf8'));
  assert.deepEqual(cfg.source, { storybook: 'https://storybook.acme.dev' });
  assert.deepEqual(cfg.package, { name: 'acme_ui', path: path.join('packages', 'acme_ui') });
  assert.equal(stroma(dir, 'init', '--storybook', 'x', '--name', 'acme_ui').status, 1, 'refuses to overwrite');
  assert.equal(stroma(tmp(), 'init', '--storybook', 'x', '--name', 'Acme-UI').status, 2, 'a Dart package name');
  const emit = stroma(dir, 'emit');
  assert.equal(emit.status, 1);
  assert.match(emit.stderr, /design-system\/acme_ui\.dsir\.json does not exist/);
});

test('the commands that are not built yet say so and exit non-zero; an unknown one does too', () => {
  for (const command of ['review', 'update']) {
    const run = stroma(tmp(), command);
    assert.equal(run.status, 2, command);
    assert.match(run.stderr, /not in this version/);
  }
  assert.equal(stroma(tmp(), 'frobnicate').status, 2);
});

test('the packed tarball installs in an empty folder and emits there, with Node alone', () => {
  const dir = copyExample('carbon', 'carbon_ui');
  const npm = (cwd, ...args) => {
    const run = spawnSync('npm', args, { cwd, encoding: 'utf8' });
    assert.equal(run.status, 0, `npm ${args[0]}: ${run.stderr}`);
    return run.stdout;
  };
  const packs = tmp();
  npm(root, 'pack', '--ignore-scripts', '--pack-destination', packs); // `pnpm test` has just built dist/
  const user = tmp();
  fs.writeFileSync(path.join(user, 'package.json'), '{}');
  npm(user, 'install', '--no-audit', '--no-fund', path.join(packs, fs.readdirSync(packs)[0]));
  const installed = path.join(user, 'node_modules', '@steach', 'stroma');
  for (const f of ['LICENSE', 'README.md']) assert.ok(fs.existsSync(path.join(installed, f)), f);
  fs.rmSync(path.join(dir, 'packages'), { recursive: true });
  const run = spawnSync(process.execPath, [path.join(installed, 'bin', 'stroma.mjs'), 'emit'], { cwd: dir, env, encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  const committed = path.join(repo, 'examples', 'carbon', 'packages', 'carbon_ui');
  for (const f of fs.readFileSync(path.join(committed, '.stroma-files'), 'utf8').split('\n').filter(Boolean)) {
    assert.equal(fs.readFileSync(path.join(dir, 'packages', 'carbon_ui', f), 'utf8'), fs.readFileSync(path.join(committed, f), 'utf8'), f);
  }
});
