import * as fs from 'fs';
import * as path from 'path';
import { execSync } from 'child_process';
import * as ts from 'typescript';
import { readFixtures } from './fixture-reader';

/**
 * `testgen verify`: does a test suite actually catch bugs in THIS component?
 *
 * Mutants are derived automatically from the component source with generic
 * operators, so this works on components nobody has seen before and on any
 * suite: generated, written by IBM Bob, or written by hand. Each mutant is
 * one small, realistic defect. A mutant is killed when a test that passes on
 * the original component fails on the mutant. A test that passes on the
 * original but kills no mutant is reported as UNPROVEN: it would stay green
 * whatever we broke.
 *
 * Mutation proves a test has teeth. It cannot prove the test checks the
 * right thing (a test may fail for the wrong reason); that is what the
 * criterion-by-criterion audit is for.
 */

export interface Mutant {
  id: number;
  op: string;
  line: number;
  before: string;
  after: string;
  start: number;
  end: number;
  replacement: string;
  /** Identifiers the mutant removes or changes, e.g. ["atMax"] for `disabled || atMax` -> `disabled`. */
  touched: string[];
  /** Identifiers in the mutated expression: what a test that kills it depends on. */
  affected: string[];
}

/** A passing test whose title claims something that a surviving mutant deleted. */
export interface Suspect {
  test: string;
  mutant: number;
  op: string;
  word: string;
  identifier: string;
  line: number;
}

export interface VerifyResult {
  component: string;
  spec: string;
  mutants: (Omit<Mutant, 'start' | 'end' | 'replacement' | 'touched' | 'affected'> & { killed: boolean; killedBy: string[] })[];
  tests: { title: string; baseline: 'passed' | 'failed'; kills: number }[];
  score: { killed: number; total: number };
  unproven: string[];
  suspects: Suspect[];
}

// ---------------------------------------------------------------------------
// operators
// ---------------------------------------------------------------------------

/** Index of the parenthesis that closes the one at `open`. */
function closeParen(src: string, open: number): number {
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    const c = src[i];
    if (c === '(') depth++;
    else if (c === ')' && --depth === 0) return i;
    else if (c === '"' || c === "'" || c === '`') {
      const q = c;
      for (i++; i < src.length && src[i] !== q; i++) if (src[i] === '\\') i++;
    }
  }
  return -1;
}

/** Index of the brace that closes the one at `open`. */
function closeBrace(src: string, open: number): number {
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}' && --depth === 0) return i;
  }
  return -1;
}

function lineOf(src: string, idx: number): number {
  return src.slice(0, idx).split('\n').length;
}

export function deriveMutants(src: string, max = 30): Mutant[] {
  const out: Mutant[] = [];
  const seen = new Set<string>();
  const add = (op: string, start: number, end: number, replacement: string, ctx?: [number, number]) => {
    const key = `${start}:${end}:${replacement}`;
    if (seen.has(key) || src.slice(start, end) === replacement) return;
    seen.add(key);
    const lineStart = src.lastIndexOf('\n', start) + 1;
    const lineEnd = src.indexOf('\n', end) === -1 ? src.length : src.indexOf('\n', end);
    const before = src.slice(lineStart, lineEnd).trim();
    const after = (src.slice(lineStart, start) + replacement + src.slice(end, lineEnd)).trim();
    // What the mutant takes away: identifiers present before but not after,
    // plus the name being assigned when a number changes (max = 10 -> 11).
    // Identifiers only: words inside string literals ('Multiple files not
    // allowed') are text, not code, and must not count as removed code.
    const code = (x: string) => {
      // Keep code, blank out string text; inside `...` keep only ${...} parts.
      let o = '';
      for (let i = 0; i < x.length; i++) {
        const c = x[i];
        if (c === "'" || c === '"') {
          for (i++; i < x.length && x[i] !== c; i++) if (x[i] === '\\') i++;
          o += ' ';
        } else if (c === '`') {
          for (i++; i < x.length && x[i] !== '`'; i++) {
            if (x[i] === '\\') i++;
            else if (x[i] === '$' && x[i + 1] === '{') {
              let d = 0;
              for (i++; i < x.length; i++) {
                if (x[i] === '{') d++;
                else if (x[i] === '}' && --d === 0) break;
                else o += x[i];
              }
              o += ' ';
            }
          }
        } else o += c;
      }
      return o;
    };
    const ids = (x: string) => new Set(code(x).match(/[A-Za-z_]\w*/g) ?? []);
    const gone = [...ids(src.slice(start, end))].filter(x => !ids(replacement).has(x));
    const assigned = op === 'number changed' ? [src.slice(lineStart, start).match(/(\w+)\s*=\s*$/)?.[1] ?? ''] : [];
    const touched = [...gone, ...assigned].filter(x => x && !/^(true|false|null|undefined|as|any|const|let|return|if)$/.test(x));
    const affected = [...ids(src.slice(ctx ? ctx[0] : start, ctx ? ctx[1] : end)), ...assigned].filter(
      x => x && !/^(true|false|null|undefined|as|any|const|let|return|if)$/.test(x)
    );
    out.push({ id: out.length + 1, op, line: lineOf(src, start), before, after, start, end, replacement, touched, affected });
  };

  // Where the component body starts: skip interfaces and imports.
  const bodyStart = Math.max(0, src.search(/export\s+(const|function|default)/));

  let m: RegExpExecArray | null;

  // 1. callback never called: onX?.(args) / onX(args) outside JSX attributes
  const cbCall = /(?<![=.\w])(on[A-Z]\w*)(\?\.)?\(/g;
  while ((m = cbCall.exec(src)) !== null) {
    if (m.index < bodyStart) continue;
    const open = m.index + m[0].length - 1;
    const close = closeParen(src, open);
    if (close < 0) continue;
    add('callback not called', m.index, m.index + m[1].length + (m[2]?.length ?? 0), '((..._args: unknown[]) => undefined)?.');
    // 2. callback gets a wrong argument
    const args = src.slice(open + 1, close).trim();
    if (args) add('callback argument wrong', open + 1, close, 'undefined as any');
  }

  // 3. state setter never called: setX(...)
  const setter = /(?<![\w.])(set[A-Z]\w*)\(/g;
  while ((m = setter.exec(src)) !== null) {
    if (m.index < bodyStart) continue;
    if (/const\s*\[\s*\w+\s*,\s*$/.test(src.slice(Math.max(0, m.index - 40), m.index))) continue;
    add('state update skipped', m.index, m.index + m[1].length, '((..._args: unknown[]) => undefined)');
  }

  // 4. setX(!x) -> setX(x): a toggle that no longer toggles
  const toggle = /set[A-Z]\w*\(\s*(!)\s*\w+/g;
  while ((m = toggle.exec(src)) !== null) {
    if (m.index < bodyStart) continue;
    const bang = m.index + m[0].indexOf('!');
    add('toggle does not invert', bang, bang + 1, '', [m.index, m.index + m[0].length]);
  }

  // 5. conditional rendering inverted: {cond && (  /  {cond && <
  const condRender = /\{\s*([^{}]+?)\s*&&\s*(?=[(<])/g;
  while ((m = condRender.exec(src)) !== null) {
    if (m.index < bodyStart) continue;
    const condStart = m.index + m[0].indexOf(m[1]);
    add('condition inverted', condStart, condStart + m[1].length, `!(${m[1]})`);
  }

  // 6. ternary branches swapped for literal text / classes: cond ? 'a' : 'b'
  const ternary = /\?\s*('[^'\n]*'|"[^"\n]*")\s*:\s*('[^'\n]*'|"[^"\n]*")/g;
  while ((m = ternary.exec(src)) !== null) {
    if (m.index < bodyStart) continue;
    add('ternary branches swapped', m.index, m.index + m[0].length, `? ${m[2]} : ${m[1]}`);
  }

  // 7. disabled={expr}: always enabled, and each || operand dropped
  const disabled = /disabled=\{/g;
  while ((m = disabled.exec(src)) !== null) {
    const open = m.index + m[0].length - 1;
    const close = closeBrace(src, open);
    if (close < 0) continue;
    const expr = src.slice(open + 1, close);
    add('disabled never set', open + 1, close, 'false');
    const parts = expr.split('||').map(x => x.trim());
    if (parts.length > 1) {
      parts.forEach((_, i) =>
        add('disabled condition dropped', open + 1, close, parts.filter((__, j) => j !== i).join(' || '))
      );
    }
  }

  // 8. guard removed: if (cond) return;
  const guard = /if\s*\(([^()]*(?:\([^()]*\)[^()]*)*)\)\s*return\b/g;
  while ((m = guard.exec(src)) !== null) {
    if (m.index < bodyStart) continue;
    const condStart = m.index + m[0].indexOf('(') + 1;
    add('guard removed', condStart, condStart + m[1].length, 'false');
  }

  // 9. off-by-one comparisons
  const cmp = /(\w[\w.]*)\s*(<=|>=|<(?![=/>\w])|>(?![=]))\s*(\w[\w.]*)/g;
  const flip: Record<string, string> = { '<=': '<', '>=': '>', '<': '<=', '>': '>=' };
  while ((m = cmp.exec(src)) !== null) {
    if (m.index < bodyStart) continue;
    // only inside expressions (const/if/return/&&/?/=>), never in JSX tags
    const lineStart = src.lastIndexOf('\n', m.index) + 1;
    const line = src.slice(lineStart, src.indexOf('\n', m.index));
    if (!/(const|let|if|return|&&|\?|=>)/.test(line) || /<\/?[A-Za-z]/.test(line.slice(0, m.index - lineStart + 1))) continue;
    const opStart = m.index + m[0].indexOf(m[2], m[1].length);
    add('comparison off by one', opStart, opStart + m[2].length, flip[m[2]], [m.index, m.index + m[0].length]);
  }

  // 10. numeric constants and defaults nudged: = 5 / max = 5,
  const num = /(\w+\s*=\s*)(\d+)(?=\s*[,;)\n])/g;
  while ((m = num.exec(src)) !== null) {
    if (m.index < bodyStart) continue;
    const s = m.index + m[1].length;
    add('number changed', s, s + m[2].length, String(Number(m[2]) + 1));
  }

  // 11. event handler detached: onClick={handleX} / onChange={e => …} -> undefined
  const handler = /\s(on[A-Z]\w*)=\{/g;
  while ((m = handler.exec(src)) !== null) {
    if (m.index < bodyStart) continue;
    const open = m.index + m[0].length - 1;
    const close = closeBrace(src, open);
    if (close < 0) continue;
    add('handler removed', open + 1, close, 'undefined');
  }

  // 12. rendered value dropped: a JSX child {label} / {item.title} -> {null}
  const child = /(^|>)[ \t]*\{([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*)\}/gm;
  while ((m = child.exec(src)) !== null) {
    if (m.index < bodyStart) continue;
    const s = m.index + m[0].indexOf('{') + 1;
    add('rendered value dropped', s, s + m[2].length, 'null');
  }

  // 13. computed class dropped: className={`btn btn-${variant}`} -> `btn btn-`
  const cls = /className=\{`([^`]*)`\}/g;
  while ((m = cls.exec(src)) !== null) {
    if (m.index < bodyStart) continue;
    const tplStart = m.index + m[0].indexOf('`') + 1;
    const part = /\$\{/g;
    let p: RegExpExecArray | null;
    while ((p = part.exec(m[1])) !== null) {
      const open = tplStart + p.index + 1;
      const close = closeBrace(src, open);
      if (close < 0 || close > tplStart + m[1].length) continue;
      add('class dropped', open - 1, close + 1, '');
    }
  }

  // 14. Invert the complete predicate call, including chained receivers and
  // nested callback expressions. The syntax tree leaves strings and comments alone.
  const file = ts.createSourceFile('component.tsx', src, ts.ScriptTarget.Latest, false, ts.ScriptKind.TSX);
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) &&
        ['includes', 'some', 'every'].includes(node.expression.name.text)) {
      const start = node.getStart(file);
      if (start >= bodyStart) add('array helper inverted', start, node.end, `(!${node.getText(file)})`);
    }
    ts.forEachChild(node, visit);
  };
  visit(file);

  // Keep only mutants that still parse, so a kill is never just a syntax error.
  const parses = (code: string) => {
    const r = ts.transpileModule(code, {
      reportDiagnostics: true,
      compilerOptions: { jsx: ts.JsxEmit.React, target: ts.ScriptTarget.ES2020 },
      fileName: 'm.tsx'
    });
    return !(r.diagnostics ?? []).length;
  };
  const valid = out.filter(x => parses(src.slice(0, x.start) + x.replacement + src.slice(x.end)));

  // Spread the budget across operators rather than taking the first N.
  const byOp = new Map<string, Mutant[]>();
  for (const x of valid) byOp.set(x.op, [...(byOp.get(x.op) ?? []), x]);
  const picked: Mutant[] = [];
  while (picked.length < max && [...byOp.values()].some(v => v.length)) {
    for (const v of byOp.values()) if (v.length && picked.length < max) picked.push(v.shift()!);
  }
  picked.sort((a, b) => a.start - b.start);
  picked.forEach((x, i) => (x.id = i + 1));
  return picked;
}


/**
 * Lie detector: a passing test that names a concept ("maximum") and still
 * passes when the code for that concept (atMax) is deleted does not test it.
 */
/** title -> fixture props, from each test's `?component=X&variant=V` goto. */
export function testFixtureProps(specSrc: string, component: string): Map<string, Record<string, string>> {
  const out = new Map<string, Record<string, string>>();
  const variants = readFixtures()[component]?.variants ?? [];
  const re = /test(?:\.fixme)?\('((?:[^'\\]|\\.)*)'/g;
  const starts: { title: string; at: number }[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(specSrc)) !== null) starts.push({ title: m[1].replace(/\\'/g, "'"), at: m.index });
  starts.forEach((x, i) => {
    const body = specSrc.slice(x.at, starts[i + 1]?.at ?? specSrc.length);
    const v = body.match(/variant=([\w-]+)/)?.[1];
    const props = variants.find(y => y.name === v)?.props;
    if (props) out.set(x.title, props);
  });
  return out;
}

export function findSuspects(
  component: string,
  green: string[],
  results: { id: number; op: string; line: number; killed: boolean; killedBy?: string[] }[],
  mutants: Mutant[],
  /** Fixture props each test runs with (title -> props), when known. */
  testProps?: Map<string, Record<string, string>>
): Suspect[] {
  const STOP = new Set(('the a an is are be when then and or of to on in at by for with without it its this that ' +
    'button value click clicking clicked shows show displays display renders render calls call callback ' +
    'component prop props true false not does do after before again new every each one all can cannot ' +
    // state adjectives are what a test asserts, not the condition it claims
    'disabled enabled visible hidden active inactive selected checked unchecked open opened closed expanded collapsed focused').split(' '));
  // Naming affixes that say nothing about behaviour: onChange, setCount, handleClick, isOpen, atMax.
  const AFFIX = new Set(['set', 'handle', 'has', 'get', 'should']);
  const split = (x: string) => x.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z]+/).filter(w => w.length >= 3);
  const compWords = new Set(split(component));
  // A word in most of the suite's titles ("item" in an Accordion suite) is
  // the component's vocabulary, not a specific claim: it is no evidence.
  const stem = (w: string) => w.replace(/s$/, '');
  const df = new Map<string, number>();
  for (const t of green) for (const w of new Set(split(t).map(stem))) df.set(w, (df.get(w) ?? 0) + 1);
  const common = (w: string) => (df.get(stem(w)) ?? 0) > Math.max(2, 0.4 * green.length);
  const suspects: Suspect[] = [];
  for (const t of green) {
    const words = split(t).filter(w => !STOP.has(w) && !compWords.has(w) && !common(w));
    // Identifiers this test has already shown it checks: it killed a mutant
    // that removed them. A surviving mutant of the same identifier elsewhere
    // (another handler, another branch) is a coverage gap, not a lie.
    // Compared by concept, not spelling: killing the `atMax` mutant proves the
    // test checks the maximum, so a surviving `max` guard elsewhere is not a lie.
    const concept = (id: string) =>
      split(id).filter(p => !STOP.has(p) && !compWords.has(p) && !AFFIX.has(p)).sort().join(' ');
    const proven = new Set(
      results
        .filter(r => r.killedBy?.includes(t))
        .flatMap(r => {
          // Credit only what the kill unambiguously shows: an operator-only
          // mutant (>= to >) depends on all its operands; a removal credits
          // its identifier only when it removed exactly one. Killing
          // `disabled || atMax` -> false says nothing about atMax when the
          // fixture is disabled anyway.
          const mm = mutants.find(x => x.id === r.id);
          if (!mm) return [];
          if (!mm.touched.length) return mm.affected ?? [];
          if (mm.touched.length === 1) return mm.touched;
          // Several identifiers removed at once: a prop the test's fixture
          // already sets truthy explains the kill by itself; otherwise the
          // kill depends on the rest.
          const props = testProps?.get(t);
          if (!props) return [];
          const on = (v: string | undefined) => v !== undefined && !/^(false|0|''|""|null|undefined)$/.test(v);
          const truthy = mm.touched.filter(id => on(props[id]));
          return truthy.length ? truthy : mm.touched;
        })
        .flatMap(id => [id, concept(id)])
        .filter(Boolean)
    );
    for (const m of results.filter(r => !r.killed)) {
      const mut = mutants.find(x => x.id === m.id)!;
      // A changed prop default says nothing about a test whose fixture sets
      // that prop (Tooltip's delay = 200 -> 201 vs. a fixture with delay 600).
      // Found by IBM Bob's audit of the lie detector (bob_sessions/10).
      const props = testProps?.get(t);
      if (m.op === 'number changed' && props && mut.touched.some(id => props[id] !== undefined)) continue;
      for (const id of mut.touched) {
        if (proven.has(id) || (concept(id) && proven.has(concept(id)))) continue;
        // Every distinctive part of the identifier must be named by the title:
        // `onPageChange` needs "page" AND "change", `max` needs "max…".
        const parts = split(id).filter(p => !STOP.has(p) && !compWords.has(p) && !AFFIX.has(p));
        if (!parts.length) continue;
        const matchOf = (p: string) => words.find(w => w === p || (p.length >= 3 && w.startsWith(p)) || (w.length >= 4 && p.startsWith(w)));
        const hit = parts.every(p => matchOf(p)) ? matchOf(parts[parts.length - 1]) : undefined;
        if (hit) {
          suspects.push({ test: t, mutant: m.id, op: m.op, word: hit, identifier: id, line: m.line });
          break;
        }
      }
    }
  }
  // One reason per test. A test usually fakes its condition ("… when the
  // value reaches the maximum"), not its subject, so evidence named in the
  // condition clause ranks first; then a deleted condition beats a changed number.
  const conditionOf = (t: string) => (t.toLowerCase().match(/\b(?:when|while|if|after|once|until)\b(.*)$/)?.[1] ?? '');
  const rank = (x: Suspect) =>
    (conditionOf(x.test).includes(x.word.toLowerCase()) ? 0 : 2) + (x.op === 'number changed' ? 1 : 0);
  const best = new Map<string, Suspect>();
  for (const x of suspects) {
    const cur = best.get(x.test);
    if (!cur || rank(x) < rank(cur)) best.set(x.test, x);
  }
  suspects.splice(0, suspects.length, ...best.values());
  return suspects;
}

// ---------------------------------------------------------------------------
// runner
// ---------------------------------------------------------------------------

export type VerifyFormat = 'text' | 'markdown';

export interface VerifyArgs {
  component: string;
  testDir: string;
  componentFile?: string;
  specFile?: string;
  max: number;
  out?: string;
  testCmd?: string;
  format: VerifyFormat;
  dryRun: boolean;
  failOnSuspect: boolean;
}

/** Parse arguments passed after `testgen verify`. */
export function parseVerifyArgs(args: string[], env: NodeJS.ProcessEnv = process.env): VerifyArgs {
  const positional: string[] = [];
  let componentFile: string | undefined;
  let specFile: string | undefined;
  let out: string | undefined;
  let testCmd: string | undefined;
  let format: VerifyFormat = 'text';
  let max = Number(env.TESTGEN_MAX_MUTANTS || 30);
  let dryRun = false;
  let failOnSuspect = false;

  const needValue = (flag: string, i: number): string => {
    const val = args[i + 1];
    if (val === undefined || val.startsWith('--')) {
      throw new Error(`Missing value for ${flag}`);
    }
    return val;
  };

  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--file') {
      componentFile = needValue(a, i++);
    } else if (a === '--spec') {
      specFile = needValue(a, i++);
    } else if (a === '--out') {
      out = needValue(a, i++);
    } else if (a === '--test-cmd') {
      testCmd = needValue(a, i++);
    } else if (a === '--format') {
      const raw = needValue(a, i++);
      if (raw !== 'text' && raw !== 'markdown') {
        throw new Error(`Invalid value for --format: "${raw}" (expected "text" or "markdown")`);
      }
      format = raw;
    } else if (a === '--max') {
      const raw = needValue(a, i++);
      const parsed = Number(raw);
      if (!Number.isInteger(parsed) || parsed < 1) {
        throw new Error(`Invalid value for --max: "${raw}" (expected a positive integer)`);
      }
      max = parsed;
    } else if (a === '--dry-run') {
      dryRun = true;
    } else if (a === '--fail-on-suspect') {
      failOnSuspect = true;
    } else if (a.startsWith('-')) {
      throw new Error(`Unknown flag: ${a}`);
    } else {
      positional.push(a);
    }
  }

  const component = positional[0] ?? (componentFile ? path.basename(componentFile, path.extname(componentFile)) : '');
  const testDir = positional[1] ?? (specFile ? path.dirname(specFile) : 'tests/e2e');
  if (!Number.isInteger(max) || max < 1) max = 30;

  return { component, testDir, componentFile, specFile, max, out, testCmd, format, dryRun, failOnSuspect };
}

/** Format a VerifyResult as a concise Markdown report suitable for PR comments or $GITHUB_STEP_SUMMARY. */
export function formatVerifyMarkdown(result: VerifyResult): string {
  const esc = (s: string) => s.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
  const pct = result.score.total > 0 ? Math.round((result.score.killed / result.score.total) * 100) : 0;
  const suspectTests = new Set(result.suspects.map(x => x.test)).size;
  const lines: string[] = [
    `### TestGenAI Verify: \`${esc(result.component)}\``,
    '',
    `| Metric | Result |`,
    `| --- | --- |`,
    `| Spec | \`${esc(result.spec)}\` |`,
    `| Mutants killed | **${result.score.killed} / ${result.score.total}** (${pct}%) |`,
    `| Unproven tests | ${result.unproven.length} |`,
    `| Suspect tests | ${suspectTests} |`
  ];

  if (result.suspects.length > 0) {
    lines.push(
      '',
      '#### 🚩 Suspect tests (title claims behavior a surviving mutant deleted)',
      '',
      '| Test | Claimed word | Removed identifier | Mutant | Line |',
      '| --- | --- | --- | --- | --- |',
      ...result.suspects.map(
        x => `| ${esc(x.test)} | \`${esc(x.word)}\` | \`${esc(x.identifier)}\` | #${x.mutant} (${esc(x.op)}) | ${x.line} |`
      )
    );
  }

  if (result.unproven.length > 0) {
    lines.push('', '#### Unproven passing tests (killed 0 mutants)', '', ...result.unproven.map(t => `- ${t}`));
  }

  const survived = result.mutants.filter(m => !m.killed);
  if (survived.length > 0) {
    lines.push(
      '',
      '<details><summary>Surviving mutants (' + survived.length + ')</summary>',
      '',
      '| # | Operator | Line | Change |',
      '| --- | --- | --- | --- |',
      ...survived.map(m => `| #${m.id} | ${esc(m.op)} | ${m.line} | \`${esc(m.before)}\` -> \`${esc(m.after)}\` |`),
      '',
      '</details>'
    );
  }

  return lines.join('\n');
}

function runSpec(
  root: string,
  testDir: string,
  spec: string,
  label: string,
  testCmd?: string
): Map<string, 'passed' | 'failed'> {
  const out = path.join(root, 'test-results', `verify-${label}.json`);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  const env: NodeJS.ProcessEnv = { ...process.env, PLAYWRIGHT_JSON_OUTPUT_NAME: out };
  if (!testCmd) env.TESTGEN_TEST_DIR = testDir;
  const cmd =
    testCmd ??
    `npx playwright test ${spec} --reporter=json --workers=${process.env.TESTGEN_VERIFY_WORKERS ?? 2} --output=test-results/verify-${label}`;
  try {
    execSync(cmd, {
      cwd: root,
      stdio: 'ignore',
      env,
      timeout: 240_000
    });
  } catch {
    /* failing tests exit non-zero */
  }
  const res = new Map<string, 'passed' | 'failed'>();
  if (!fs.existsSync(out)) return res;
  const walk = (s: any) => {
    (s.suites ?? []).forEach(walk);
    for (const sp of s.specs ?? []) {
      for (const t of sp.tests) {
        if (t.status === 'skipped') continue;
        const r = t.results[t.results.length - 1];
        res.set(sp.title, r?.status === 'passed' ? 'passed' : 'failed');
      }
    }
  };
  walk(JSON.parse(fs.readFileSync(out, 'utf-8')));
  return res;
}

export function verify(opts: {
  root: string;
  component: string;
  testDir: string;
  componentFile?: string;
  specFile?: string;
  testCmd?: string;
  max?: number;
  log?: (s: string) => void;
}): VerifyResult {
  const log = opts.log ?? (() => {});
  const file = opts.componentFile
    ? path.resolve(opts.root, opts.componentFile)
    : path.join(opts.root, 'examples', `${opts.component}.tsx`);
  const spec = opts.specFile ? path.resolve(opts.root, opts.specFile) : `${opts.component}.spec.ts`;
  const specPath = opts.specFile ? spec : path.join(opts.root, opts.testDir, spec);
  const original = fs.readFileSync(file, 'utf-8');
  const mutants = deriveMutants(original, opts.max ?? 30);
  const label = `${opts.component}-${path.basename(opts.testDir)}`;

  const baseline = runSpec(opts.root, opts.testDir, spec, label, opts.testCmd);
  const green = [...baseline].filter(([, s]) => s === 'passed').map(([t]) => t);
  log(`baseline: ${green.length} passing, ${baseline.size - green.length} failing; ${mutants.length} mutants`);

  const kills = new Map<string, number>(green.map(t => [t, 0]));
  const results: VerifyResult['mutants'] = [];
  // A killed or interrupted run must never leave a mutant in the source.
  const restore = (sig: NodeJS.Signals) => {
    fs.writeFileSync(file, original);
    process.exit(sig === 'SIGINT' ? 130 : 143);
  };
  const signals: NodeJS.Signals[] = ['SIGINT', 'SIGTERM', 'SIGHUP'];
  signals.forEach(s => process.once(s, restore));
  try {
    for (const m of mutants) {
      fs.writeFileSync(file, original.slice(0, m.start) + m.replacement + original.slice(m.end));
      const r = runSpec(opts.root, opts.testDir, spec, label, opts.testCmd);
      const by = green.filter(t => r.get(t) !== 'passed');
      by.forEach(t => kills.set(t, (kills.get(t) ?? 0) + 1));
      results.push({ id: m.id, op: m.op, line: m.line, before: m.before, after: m.after, killed: by.length > 0, killedBy: by });
      log(`${by.length ? 'KILLED  ' : 'SURVIVED'} #${m.id} ${m.op} (line ${m.line})${by.length ? `  <- ${by[0]}` : ''}`);
    }
  } finally {
    fs.writeFileSync(file, original);
    signals.forEach(s => process.removeListener(s, restore));
  }

  const killed = results.filter(r => r.killed).length;

  const specSrc = fs.existsSync(specPath) ? fs.readFileSync(specPath, 'utf-8') : '';
  const suspects = findSuspects(
    opts.component,
    green,
    results,
    mutants,
    specSrc ? testFixtureProps(specSrc, opts.component) : new Map()
  );
  return {
    component: opts.component,
    spec: opts.specFile ? path.relative(opts.root, specPath) || specPath : path.join(opts.testDir, spec),
    mutants: results,
    tests: [...baseline].map(([title, s]) => ({ title, baseline: s, kills: kills.get(title) ?? 0 })),
    score: { killed, total: results.length },
    unproven: green.filter(t => (kills.get(t) ?? 0) === 0),
    suspects
  };
}
