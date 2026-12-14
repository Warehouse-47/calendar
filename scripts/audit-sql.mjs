#!/usr/bin/env node
/**
 * Static SQL audit — verifies every D1 prepare() call across src/worker has
 * the exact same number of ? placeholders and bind() arguments.
 *
 * Deterministic approach: cut the source into "statement blocks" — a block
 * starts at '.prepare(' and ends at the first terminator
 * (.run( / .all( / .first( / .raw( / ;). Within a block:
 *   - SQL = all quoted/template chunks between .prepare( and its
 *     balanced-closing paren; placeholders = ? count outside interpolations.
 *   - BIND = args inside the first .bind( ... ) in the block (top-level count).
 * Blocks using dynamic SQL (template interpolation) or .bind(...spread) are
 * reported as SKIP (can't be statically verified), not fails.
 *
 * Usage: node scripts/audit-sql.mjs   (exit 1 on mismatch)
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const DIR = join(new URL('..', import.meta.url).pathname, 'src', 'worker');

function stripComments(src) {
  let out = '';
  let i = 0;
  while (i < src.length) {
    const ch = src[i];
    if (ch === '/' && src[i + 1] === '/') { while (i < src.length && src[i] !== '\n') { out += ' '; i++; } continue; }
    if (ch === '/' && src[i + 1] === '*') { while (i < src.length && !(src[i] === '*' && src[i + 1] === '/')) { out += ' '; i++; } out += '  '; i += 2; continue; }
    out += ch; i++;
  }
  return out;
}

function findCloseParen(src, openIdx) {
  let depth = 0, inS = null;
  for (let i = openIdx; i < src.length; i++) {
    const ch = src[i];
    if (inS) { if (ch === '\\') { i++; continue; } if (ch === inS) inS = null; continue; }
    if (ch === '"' || ch === "'" || ch === '`') { inS = ch; continue; }
    if (ch === '(') depth++;
    if (ch === ')') { depth--; if (depth === 0) return i; }
  }
  return -1;
}

function auditFile(filePath) {
  const src = stripComments(readFileSync(filePath, 'utf-8'));
  const issues = [];
  let checked = 0;

  let idx = src.indexOf('.prepare(');
  while (idx !== -1) {
    const open = idx + '.prepare'.length; // position of '('
    const close = findCloseParen(src, open);
    if (close === -1) break;

    const inner = src.slice(open + 1, close);
    let placeholders = 0;
    let hasInterpolation = false;
    {
      let fullLit = '';
      let i = 0;
      while (i < inner.length) {
        const ch = inner[i];
        if (ch === '"' || ch === "'" || ch === '`') {
          const q = ch; i++;
          let lit = '';
          while (i < inner.length) {
            if (inner[i] === '\\') { lit += ' '; i += 2; continue; }
            if (inner[i] === q) { i++; break; }
            if (q === '`' && inner[i] === '$' && inner[i + 1] === '{') {
              hasInterpolation = true;
              i += 1;
              let d2 = 1;
              while (i < inner.length && d2 > 0) {
                if (inner[i] === '{') d2++;
                if (inner[i] === '}') d2--;
                if (d2 > 0) { if (inner[i] === '?') lit += '?'; i++; }
              }
              continue;
            }
            lit += inner[i]; i++;
          }
          fullLit += lit + ' ';
          continue;
        }
        i++;
      }
      // D1 supports BOTH anonymous (?) and numbered (?N) placeholders. With
      // numbered style, ?N may be RE-REFERENCED (e.g. ON CONFLICT DO UPDATE
      // SET payload = ?2) — those reuse the same bind, so the required arity
      // is the count of DISTINCT numbers, not total occurrences. Mixed styles
      // per statement aren't valid; detect and count appropriately.
      const numbered = fullLit.match(/\?\d+/g) || [];
      const anon = (fullLit.match(/\?(?!\d)/g) || []).length;
      if (numbered.length) {
        if (anon) {
          // mixed → treat as total occurrences (conservative)
          placeholders = numbered.length + anon;
        } else {
          placeholders = new Set(numbered.map((n) => parseInt(n.slice(1), 10))).size;
          // ALSO: highest number must be <= distinct count (no skipped numbers)
          const maxN = Math.max(...numbered.map((n) => parseInt(n.slice(1), 10)));
          if (maxN > placeholders) placeholders = maxN; // gaps → effectively max
        }
      } else {
        placeholders = anon;
      }
    }

    const blockEnd = Math.min(close + 800, src.length);
    const rest = src.slice(close + 1, blockEnd);
    const termRe = /\.(run|all|first|raw)\(/;
    const termMatch = termRe.exec(rest);
    const bindMatch = /\.bind\(/.exec(rest);
    let hasBind = Boolean(bindMatch);
    if (bindMatch && termMatch && termMatch.index < bindMatch.index) hasBind = false;

    let bindArgs = 0;
    let bindHasSpread = false;
    if (hasBind) {
      // '.bind(' is 6 characters; bindMatch.index points at the '.'.
      const bOpen = close + 1 + bindMatch.index + 5; // position of '(' after '.bind'
      const bClose = findCloseParen(src, bOpen);
      if (bClose !== -1) {
        const argsSrc = src.slice(bOpen + 1, bClose);
        // argsSrc may carry a TRAILING comma (multi-line style) — commas+1
        // would overcount by one; neutralize it before counting.
        const argsTrim = argsSrc.replace(/,\s*$/, (m) => ' '.repeat(m.length));
        bindHasSpread = /\.\.\./.test(argsTrim);
        let depth = 0, c = 0, inS = null;
        for (let i = 0; i < argsTrim.length; i++) {
          const ch = argsTrim[i];
          if (inS) { if (ch === '\\') { i++; continue; } if (ch === inS) inS = null; continue; }
          if (ch === '"' || ch === "'" || ch === '`') { inS = ch; continue; }
          if (ch === '(') depth++;
          if (ch === ')') depth--;
          if (ch === ',' && depth === 0) c++;
        }
        bindArgs = argsTrim.trim() ? c + 1 : 0;
      }
    }

    const snippet = inner.replace(/\s+/g, ' ').slice(0, 90);
    if (hasInterpolation || bindHasSpread) {
      console.log(`  SKIP ${filePath.split('/').slice(-2).join('/')} :: ${snippet}`);
      idx = src.indexOf('.prepare(', idx + 1);
      continue;
    }
    checked++;
    // prepare(<identifier>) — SQL passed as a variable: not statically
    // auditable, treat as SKIP rather than a false mismatch.
    if (!inner.includes("'") && !inner.includes('"') && !inner.includes('`')) {
      console.log(`  SKIP ${filePath.split('/').slice(-2).join('/')} :: ${snippet}`);
      idx = src.indexOf('.prepare(', idx + 1);
      continue;
    }
    if ((!hasBind && placeholders > 0) || (hasBind && placeholders !== bindArgs)) {
      issues.push({ file: filePath, placeholders, bindArgs, snippet });
    }

    idx = src.indexOf('.prepare(', idx + 1);
  }
  return { checked, issues };
}

let total = 0;
const allIssues = [];
for (const file of readdirSync(DIR)) {
  if (!file.endsWith('.js')) continue;
  const { checked, issues } = auditFile(join(DIR, file));
  total += checked;
  allIssues.push(...issues.map((i) => ({ ...i, file })));
}

console.log(`prepare sites fully audited (static, no dynamic SQL/spreads): ${total}`);
if (allIssues.length) {
  console.error(`MISMATCHES (${allIssues.length}):`);
  for (const it of allIssues) {
    console.error(`  ${it.file} — placeholders=${it.placeholders} binds=${it.bindArgs} :: ${it.snippet}`);
  }
  process.exit(1);
}
console.log('ALL MATCH — every static prepare() call has exactly matching bind arity.');
