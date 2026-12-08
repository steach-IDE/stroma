// The scorecard: what the comparison showed, per DSIR component. Pure: the same inputs give the same file.
const cell = (text) => String(text).replaceAll('|', '\\|').replace(/\s+/g, ' ');
const table = (head, rows) => [`| ${head.join(' | ')} |`, `| ${head.map(() => '---').join(' | ')} |`, ...rows.map((r) => `| ${r.map(cell).join(' | ')} |`), ''];
const num = (v) => (typeof v === 'number' ? Number(v.toFixed(2)) : v ?? 'none');

/** { text, ok }: ok is false when a gate failed, or nothing at all was compared. */
export function scorecard({ dsir, summary, skipped, overrides = [] }) {
  const ok = summary.cells > 0 && summary.passed === summary.cells;
  const components = dsir.components.map((c) => {
    const r = summary.byComponent[c.name.toLowerCase()];
    const status = !r ? 'not verified' : r.pass < r.cells ? 'fail' : c.unsupported?.length ? 'partial' : 'pass';
    return [c.name, status, r ? `${r.pass} of ${r.cells}` : '0', r?.ssimMean ?? ''];
  });
  const failures = Object.entries(summary.failures).sort().map(([key, f]) => [...key.split(' '), f.count, `${f.worst.id}: browser ${num(f.worst.chrome)}, Flutter ${num(f.worst.flutter)}`]);
  const unsupported = dsir.components.flatMap((c) => (c.unsupported ?? []).map((u) => [c.name, `${u.what}: ${u.why}`]));
  const why = {};
  for (const s of skipped) why[s.why] = (why[s.why] ?? 0) + 1;
  const text = [
    '# Scorecard', '',
    `**${ok ? 'Passed' : 'Failed'}:** ${summary.passed} of ${summary.cells} compared cells pass. Written by \`stroma verify\`; do not edit.`, '',
    'Gates: height, padding and corner radius within 1 px, background within dE2000 2, text and border colour within dE2000 5. Width and SSIM are reported only. Parts drawn inside another component are gated on position, height and text colour.', '',
    '`partial`: every compared cell passes, but something is listed as unsupported. `not verified`: no cell was compared.', '',
    ...table(['Component', 'Status', 'Cells passing', 'Mean SSIM'], components),
    ...(failures.length ? ['## Failed gates', '', ...table(['Component', 'Check', 'Cells', 'Worst'], failures)] : []),
    ...(unsupported.length ? ['## Unsupported', '', ...table(['Component', 'What and why'], unsupported)] : []),
    ...(overrides.length ? ['## Overrides applied', '', ...overrides.map((o) => `- \`${o}\``), ''] : []),
    ...(skipped.length ? ['## Cells not compared', '', ...table(['Why', 'Cells'], Object.entries(why).sort())] : []),
  ].join('\n');
  return { text, ok };
}
