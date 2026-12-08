// stroma extract [--config <file>] [--root <css selector>]: render the Storybook build, write the DSIR and dsir.lock.
// The extractor and inference are the repository's own packages, copied into dist/lib by the build.
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { findConfig, readConfig } from '../config.mjs';

const lib = (f) => import(new URL(`../../dist/lib/${f}`, import.meta.url));
const sha = (text) => `sha256:${crypto.createHash('sha256').update(text).digest('hex')}`;
const json = (value) => JSON.stringify(value, null, 2) + '\n';

/** The config's source, or the reason Stroma will not read it. */
function sourceOf(cfg) {
  const s = cfg.config.source ?? {};
  const name = path.basename(cfg.file);
  if (s.storybook && !s.storybookBuild) throw new Error('a hosted Storybook URL is not supported yet: run `storybook build` and set "source": { "storybookBuild": "<folder>" }');
  if (!s.storybookBuild) throw new Error(`${name} needs "source.storybookBuild", the folder \`storybook build\` wrote`);
  if (!s.license || /^NOASSERTION$|-ND(-|$)/i.test(s.license)) {
    throw new Error(`${name} needs "source.license" (an SPDX id) that allows derivative work, not ${s.license ? `"${s.license}"` : 'nothing'}: Stroma does not read a design system whose licence is unknown or forbids it`);
  }
  const build = path.resolve(cfg.dir, s.storybookBuild);
  if (!fs.existsSync(path.join(build, 'index.json'))) throw new Error(`${s.storybookBuild} is not a Storybook build (no index.json)`);
  return { build, license: s.license, root: s.root, version: s.version };
}

/** The override files, in name order: a single file, or every *.json in a folder. Only the default folder may be absent. */
function overrideFiles(cfg) {
  const at = path.resolve(cfg.dir, cfg.config.overrides ?? path.join('design-system', 'overrides'));
  if (!fs.existsSync(at)) {
    if (cfg.config.overrides) throw new Error(`overrides: ${cfg.config.overrides} does not exist`);
    return [];
  }
  return fs.statSync(at).isFile() ? [at] : fs.readdirSync(at).filter((f) => f.endsWith('.json')).sort().map((f) => path.join(at, f));
}

async function ensureChromium(out) {
  const { chromium } = await import('playwright');
  try {
    await (await chromium.launch()).close();
  } catch (e) {
    if (!/Executable doesn't exist/.test(e.message)) throw e;
    out('downloading Chromium (first run only)');
    const cli = path.join(path.dirname(createRequire(import.meta.url).resolve('playwright/package.json')), 'cli.js');
    if (spawnSync(process.execPath, [cli, 'install', 'chromium'], { stdio: 'inherit' }).status !== 0) throw new Error('could not download Chromium (see above)');
  }
}

/** Renders the configured Storybook build into .stroma/extract. */
export async function extractCache(cfg, out, rootFlag) {
  const source = sourceOf(cfg);
  if (!fs.existsSync(new URL('../../dist/lib', import.meta.url))) throw new Error('the extractor is not built: run `pnpm run build` in packages/cli');
  const { extract } = await lib('extractor/src/extract.mjs');
  await ensureChromium(out);

  // .stroma/ is Stroma's own cache: the last extraction is replaced, and only once the new one is complete.
  const extraction = path.join(cfg.dir, '.stroma', 'extract');
  const fresh = `${extraction}.new`;
  fs.rmSync(fresh, { recursive: true, force: true });
  const root = rootFlag ?? source.root;
  let result;
  try {
    result = await extract({ storybook: source.build, out: fresh, root });
  } catch (e) {
    if (!/no component root/.test(e.message)) throw e;
    throw new Error(`${e.message}. Set "source.root" in ${path.basename(cfg.file)} to the class on each component's outer element, for example ".acme-button, .acme-badge"`);
  }
  fs.rmSync(extraction, { recursive: true, force: true });
  fs.renameSync(fresh, extraction);
  return { ...result, source, root, extraction };
}

export async function run({ cwd, args, out }) {
  const opt = (n) => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : undefined; };
  const cfg = readConfig(findConfig(cwd, opt('config')));
  sourceOf(cfg);
  // Overrides are read before the slow part, so a broken file fails at once.
  const overrides = overrideFiles(cfg).map((file) => {
    const text = fs.readFileSync(file, 'utf8');
    const name = path.relative(cfg.dir, file).split(path.sep).join('/');
    try { return { name, text, value: JSON.parse(text) }; } catch (e) { throw new Error(`${name} is not valid JSON: ${e.message}`); }
  });
  const { stories, cells, gaps, source, root, extraction } = await extractCache(cfg, out, opt('root'));
  const [{ infer }, { applyOverrides }, { validate }] = await Promise.all(
    ['infer/src/infer.mjs', 'infer/src/overrides.mjs', 'dsir/src/validate.mjs'].map(lib));

  let { dsir, report } = infer({ extraction, license: source.license, source: 'local Storybook build' });
  for (const o of overrides) {
    try { dsir = applyOverrides(dsir, o.value); } catch (e) { throw new Error(`${o.name}: ${e.message}`); }
  }
  const errors = validate(dsir);
  if (errors.length) throw new Error(`the overrides made the DSIR invalid:\n${errors.map((e) => `${e.path}: ${e.message}`).join('\n')}`);

  const text = json(dsir);
  fs.mkdirSync(path.dirname(cfg.dsirFile), { recursive: true });
  fs.writeFileSync(cfg.dsirFile, text);
  fs.writeFileSync(path.join(path.dirname(cfg.dsirFile), 'dsir.lock'), json({
    ...(source.version ? { version: source.version } : {}),
    ...(root ? { root } : {}),
    extraction: dsir.source.hash,
    overrides: Object.fromEntries(overrides.map((o) => [o.name, sha(o.text)])),
    dsir: sha(text),
  }));

  out(`extracted ${cells} cells from ${stories} stories; inferred ${dsir.components.length} components, ${report.fit.percent}% of values explained`);
  out(`wrote ${path.relative(cwd, cfg.dsirFile)} and dsir.lock`);
  const unsupported = dsir.components.reduce((n, c) => n + (c.unsupported?.length ?? 0), 0);
  if (unsupported) out(`${unsupported} unsupported items are listed in the DSIR`);
  if (gaps.length) out(`coverage gaps:\n${gaps.map((g) => `  ${g}`).join('\n')}`);
  const { blocked } = JSON.parse(fs.readFileSync(path.join(extraction, 'index.json'), 'utf8'));
  if (blocked) out(`blocked requests outside the Storybook:\n${blocked.map((u) => `  ${u}`).join('\n')}`);
  return 0;
}
