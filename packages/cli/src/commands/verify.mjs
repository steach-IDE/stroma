// stroma verify [--config <file>]: render the generated package with Flutter, compare it with a fresh extraction of the
// Storybook, and write scorecard.md next to the DSIR. The committed DSIR and goldens are not touched.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { findConfig, readConfig } from '../config.mjs';
import { emit } from '../emitter.mjs';
import { scorecard } from '../scorecard.mjs';
import { run as emitCheck } from './emit.mjs';
import { extractCache } from './extract.mjs';

const compare = fileURLToPath(new URL('../../dist/lib/oracle/compare-extraction.mjs', import.meta.url));
const read = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));

export async function run({ cwd, args, out, err }) {
  const i = args.indexOf('--config');
  const file = findConfig(cwd, i >= 0 ? args[i + 1] : undefined);
  const cfg = readConfig(file);
  // Everything that can fail quickly does so before the slow extraction.
  if (await emitCheck({ cwd, args: ['--check', '--config', file], out, err }) !== 0) return 1;
  const dsir = read(cfg.dsirFile);
  const mapping = cfg.mappingFile ? read(cfg.mappingFile) : null;
  const { fonts } = emit({ dsir, mapping, packageName: cfg.packageName, withFonts: cfg.withFonts });
  const missing = cfg.withFonts ? fonts.filter((f) => !fs.existsSync(path.join(cfg.packageDir, 'fonts', f.file))) : [];
  if (missing.length) throw new Error(`the package is missing fonts: copy ${missing.map((f) => f.file).join(', ')} into ${path.relative(cwd, path.join(cfg.packageDir, 'fonts'))}`);
  if (spawnSync('flutter', ['--version'], { stdio: 'ignore' }).status !== 0) throw new Error('verify needs the Flutter SDK: `flutter` is not on the PATH');

  const { cells, gaps, extraction } = await extractCache(cfg, out);
  out(`extracted ${cells} cells; rendering the package with Flutter`);
  // Renders from an earlier run must not stand in for this one.
  fs.rmSync(path.join(cfg.packageDir, 'build', 'oracle'), { recursive: true, force: true });
  const test = spawnSync('flutter', ['test', 'test/oracle_test.dart', '--dart-define=STROMA_VERIFY=true'], { cwd: cfg.packageDir, encoding: 'utf8' });
  if (test.status !== 0) throw new Error(`flutter test failed:\n${test.stdout}${test.stderr}`);

  const report = path.join(cfg.dir, '.stroma', 'verify.json');
  fs.rmSync(report, { force: true });
  // The oracle exits 1 when a gate fails, having written its report; no report means it crashed.
  const oracle = spawnSync(process.execPath, [compare, '--extraction', extraction, '--dsir', cfg.dsirFile, '--package', cfg.packageDir, '--out', report], { encoding: 'utf8', maxBuffer: 1 << 26 });
  if (!fs.existsSync(report)) throw new Error(`the comparison failed:\n${oracle.stderr}`);

  const lock = path.join(path.dirname(cfg.dsirFile), 'dsir.lock');
  const { summary, skipped } = read(report);
  const { text, ok } = scorecard({ dsir, summary, skipped, overrides: fs.existsSync(lock) ? Object.keys(read(lock).overrides ?? {}) : [] });
  const card = path.join(path.dirname(cfg.dsirFile), 'scorecard.md');
  fs.writeFileSync(card, text);
  out(`${summary.passed} of ${summary.cells} cells pass; wrote ${path.relative(cwd, card)} (details: ${path.relative(cwd, report)})`);
  if (gaps.length) out(`coverage gaps:\n${gaps.map((g) => `  ${g}`).join('\n')}`);
  if (!ok) err(summary.cells ? 'a gate failed: see the scorecard' : 'no cell was compared, so nothing is verified');
  return ok ? 0 : 1;
}
