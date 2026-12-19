'use strict';
/* Regex Grid — tester, plain-English breakdown, backtracking animation.
   Vanilla JS, zero external requests. Parser + engine are exported for node tests. */

/* ============================ PARSER ============================ */
/* Recursive-descent parser for common regex syntax. Produces an AST with
   source spans; exotic constructs become {type:'advanced'} instead of crashing. */

const ESCAPE_CLASSES = {
  d: 'a digit (0–9)', D: 'any character that is NOT a digit',
  w: 'a word character (letter, digit, or underscore)',
  W: 'any character that is NOT a word character',
  s: 'a whitespace character (space, tab, newline…)',
  S: 'any character that is NOT whitespace',
};
const SIMPLE_ESCAPES = { n: '\n', r: '\r', t: '\t', f: '\f', v: '\v', '0': '\0' };
const SIMPLE_ESCAPE_NAMES = {
  n: 'a newline', r: 'a carriage return', t: 'a tab',
  f: 'a form feed', v: 'a vertical tab', '0': 'a null character',
};

class ParseError extends Error {}

class Parser {
  constructor(src) { this.src = src; this.pos = 0; this.groupCount = 0; }
  peek() { return this.src[this.pos]; }
  eof() { return this.pos >= this.src.length; }
  fail(msg) { throw new ParseError(msg + ' (at position ' + this.pos + ')'); }

  parse() {
    const node = this.parseAlternation();
    if (!this.eof()) this.fail('Unexpected "' + this.peek() + '"');
    return node;
  }

  parseAlternation() {
    const start = this.pos;
    const branches = [this.parseSequence()];
    while (this.peek() === '|') { this.pos++; branches.push(this.parseSequence()); }
    if (branches.length === 1) return branches[0];
    return { type: 'alternation', branches, start, end: this.pos };
  }

  parseSequence() {
    const start = this.pos;
    const items = [];
    while (!this.eof() && this.peek() !== '|' && this.peek() !== ')') {
      items.push(this.parseQuantified());
    }
    return { type: 'sequence', items, start, end: this.pos };
  }

  parseQuantified() {
    const atom = this.parseAtom();
    const qStart = this.pos;
    const c = this.peek();
    let min, max;
    if (c === '*') { min = 0; max = Infinity; this.pos++; }
    else if (c === '+') { min = 1; max = Infinity; this.pos++; }
    else if (c === '?') { min = 0; max = 1; this.pos++; }
    else if (c === '{') {
      const m = /^\{(\d+)(,(\d*))?\}/.exec(this.src.slice(this.pos));
      if (!m) return atom; // literal '{'
      min = parseInt(m[1], 10);
      max = m[2] === undefined ? min : (m[3] === '' ? Infinity : parseInt(m[3], 10));
      this.pos += m[0].length;
    } else return atom;

    if (atom.type === 'anchor' || atom.type === 'boundary') {
      // e.g. ^* — native engines reject or treat oddly; keep node, flag it.
      atom.quantifiedAnchor = true;
    }
    let greedy = true, possessive = false;
    if (this.peek() === '?') { greedy = false; this.pos++; }
    else if (this.peek() === '+') { possessive = true; this.pos++; }
    return {
      type: 'quantifier', child: atom, min, max, greedy, possessive,
      start: atom.start, end: this.pos, qStart, qEnd: this.pos,
    };
  }

  parseAtom() {
    const start = this.pos;
    const c = this.peek();
    if (c === '(') return this.parseGroup();
    if (c === '[') return this.parseClass();
    if (c === '.') { this.pos++; return { type: 'dot', start, end: this.pos }; }
    if (c === '^' || c === '$') {
      this.pos++;
      return { type: 'anchor', which: c, start, end: this.pos };
    }
    if (c === '\\') return this.parseEscape(false);
    if (c === '*' || c === '+' || c === '?') this.fail('Nothing to repeat — "' + c + '" has no target');
    this.pos++;
    return { type: 'char', value: c, start, end: this.pos };
  }

  parseGroup() {
    const start = this.pos;
    this.pos++; // '('
    let kind = 'capturing', name = null;
    if (this.peek() === '?') {
      const rest = this.src.slice(this.pos);
      let m;
      if (rest.startsWith('?:')) { kind = 'noncapturing'; this.pos += 2; }
      else if (rest.startsWith('?=')) { kind = 'lookahead'; this.pos += 2; }
      else if (rest.startsWith('?!')) { kind = 'neglookahead'; this.pos += 2; }
      else if (rest.startsWith('?<=')) { kind = 'lookbehind'; this.pos += 3; }
      else if (rest.startsWith('?<!')) { kind = 'neglookbehind'; this.pos += 3; }
      else if ((m = /^\?<([A-Za-z_$][\w$]*)>/.exec(rest))) { kind = 'named'; name = m[1]; this.pos += m[0].length; }
      else if ((m = /^\?P<([A-Za-z_$][\w$]*)>/.exec(rest))) { kind = 'named'; name = m[1]; this.pos += m[0].length; }
      else if ((m = /^\?([a-zA-Z-]*)([:)])/.exec(rest))) {
        // inline flags (?i:...) or (?i) — advanced, consume the group if any
        this.pos += m[0].length;
        if (m[2] === ')') return { type: 'advanced', label: 'inline flags', start, end: this.pos };
        kind = 'noncapturing';
        const child = this.parseAlternation();
        if (this.peek() !== ')') this.fail('Unclosed group');
        this.pos++;
        return { type: 'group', kind, name, child, start, end: this.pos, inlineFlags: m[1] };
      } else {
        // Unknown (?…) construct: consume to matching ')' and label advanced.
        let depth = 1;
        while (!this.eof() && depth > 0) {
          const ch = this.src[this.pos++];
          if (ch === '\\') this.pos++;
          else if (ch === '(') depth++;
          else if (ch === ')') depth--;
        }
        return { type: 'advanced', label: 'advanced group construct', start, end: this.pos };
      }
    }
    let index = null;
    if (kind === 'capturing' || kind === 'named') index = ++this.groupCount;
    const child = this.parseAlternation();
    if (this.peek() !== ')') this.fail('Unclosed group — missing ")"');
    this.pos++;
    return { type: 'group', kind, name, index, child, start, end: this.pos };
  }

  parseClass() {
    const start = this.pos;
    this.pos++; // '['
    let negated = false;
    if (this.peek() === '^') { negated = true; this.pos++; }
    const items = [];
    let first = true;
    while (!this.eof() && (this.peek() !== ']' || first)) {
      first = false;
      // POSIX class [:alpha:] inside brackets — advanced.
      const posix = /^\[:([a-z]+):\]/.exec(this.src.slice(this.pos));
      if (posix) {
        items.push({ kind: 'posix', name: posix[1], start: this.pos, end: this.pos + posix[0].length });
        this.pos += posix[0].length;
        continue;
      }
      const lo = this.parseClassAtom();
      if (this.peek() === '-' && this.src[this.pos + 1] !== ']' && this.src[this.pos + 1] !== undefined) {
        this.pos++; // '-'
        const hi = this.parseClassAtom();
        if (lo.kind === 'char' && hi.kind === 'char') {
          items.push({ kind: 'range', from: lo.value, to: hi.value, start: lo.start, end: hi.end });
        } else {
          items.push(lo, { kind: 'char', value: '-', start: this.pos - 1, end: this.pos }, hi);
        }
      } else items.push(lo);
    }
    if (this.eof()) this.fail('Unclosed character class — missing "]"');
    this.pos++; // ']'
    return { type: 'class', negated, items, start, end: this.pos };
  }

  parseClassAtom() {
    const start = this.pos;
    if (this.peek() === '\\') {
      const n = this.parseEscape(true);
      n.start = start;
      return n.kind ? n : Object.assign(n, { kind: n.type });
    }
    const c = this.src[this.pos++];
    return { kind: 'char', type: 'char', value: c, start, end: this.pos };
  }

  parseEscape(inClass) {
    const start = this.pos;
    this.pos++; // '\'
    if (this.eof()) this.fail('Trailing backslash');
    const c = this.src[this.pos++];
    if (ESCAPE_CLASSES[c]) {
      return { type: 'escapeClass', kind: 'escapeClass', which: c, start, end: this.pos };
    }
    if (!inClass && (c === 'b' || c === 'B')) {
      return { type: 'boundary', which: c, start, end: this.pos };
    }
    if (inClass && c === 'b') {
      return { type: 'char', kind: 'char', value: '\b', start, end: this.pos };
    }
    if (SIMPLE_ESCAPES[c] !== undefined) {
      return { type: 'char', kind: 'char', value: SIMPLE_ESCAPES[c], escaped: c, start, end: this.pos };
    }
    if (c >= '1' && c <= '9' && !inClass) {
      return { type: 'backref', index: parseInt(c, 10), start, end: this.pos };
    }
    if (c === 'k' && this.peek() === '<') {
      const m = /^<([A-Za-z_$][\w$]*)>/.exec(this.src.slice(this.pos));
      if (m) { this.pos += m[0].length; return { type: 'backref', name: m[1], start, end: this.pos }; }
    }
    if (c === 'x') {
      const m = /^[0-9a-fA-F]{2}/.exec(this.src.slice(this.pos));
      if (m) { this.pos += 2; return { type: 'char', kind: 'char', value: String.fromCharCode(parseInt(m[0], 16)), escaped: 'x' + m[0], start, end: this.pos }; }
    }
    if (c === 'u') {
      let m = /^\{([0-9a-fA-F]+)\}/.exec(this.src.slice(this.pos));
      if (m) { this.pos += m[0].length; return { type: 'char', kind: 'char', value: String.fromCodePoint(parseInt(m[1], 16)), escaped: 'u{' + m[1] + '}', start, end: this.pos }; }
      m = /^[0-9a-fA-F]{4}/.exec(this.src.slice(this.pos));
      if (m) { this.pos += 4; return { type: 'char', kind: 'char', value: String.fromCharCode(parseInt(m[0], 16)), escaped: 'u' + m[0], start, end: this.pos }; }
    }
    if (c === 'c' && /[a-zA-Z]/.test(this.peek() || '')) {
      const letter = this.src[this.pos++];
      return { type: 'char', kind: 'char', value: String.fromCharCode(letter.toUpperCase().charCodeAt(0) % 32), escaped: 'c' + letter, start, end: this.pos };
    }
    if (c === 'p' || c === 'P') {
      const m = /^\{([^}]+)\}/.exec(this.src.slice(this.pos));
      if (m) {
        this.pos += m[0].length;
        return { type: 'advanced', kind: 'advanced', label: 'Unicode property escape', start, end: this.pos };
      }
    }
    // Escaped literal (e.g. \. \@ \\ \/) — or unknown escape, treated literally.
    return { type: 'char', kind: 'char', value: c, escaped: c, start, end: this.pos };
  }
}

function parseRegex(src) { return new Parser(src).parse(); }

/* ===================== PLAIN-ENGLISH TOKENS ===================== */

function describeChar(v) {
  if (v === ' ') return 'a space';
  if (v === '\n') return 'a newline';
  if (v === '\t') return 'a tab';
  if (v === '\r') return 'a carriage return';
  return '"' + v + '"';
}

function describeClassItem(it) {
  if (it.kind === 'range') return '"' + it.from + '" through "' + it.to + '"';
  if (it.kind === 'escapeClass') return ESCAPE_CLASSES[it.which];
  if (it.kind === 'posix') return 'the POSIX class [:' + it.name + ':] (advanced)';
  if (it.kind === 'advanced') return 'an advanced construct';
  return describeChar(it.value);
}

function quantifierWords(node) {
  const { min, max, greedy, possessive } = node;
  let base;
  if (min === 0 && max === Infinity) base = 'zero or more times';
  else if (min === 1 && max === Infinity) base = 'one or more times';
  else if (min === 0 && max === 1) base = 'optionally (zero or one time)';
  else if (max === Infinity) base = 'at least ' + min + ' times';
  else if (min === max) base = 'exactly ' + min + (min === 1 ? ' time' : ' times');
  else base = 'between ' + min + ' and ' + max + ' times';
  if (possessive) return base + ', possessively (never gives characters back — advanced)';
  return base + (greedy ? ', greedy (takes as much as possible first)' : ', lazy (takes as little as possible first)');
}

const GROUP_WORDS = {
  capturing: n => 'start of capture group ' + n.index + ' — whatever matches inside is remembered as $' + n.index,
  named: n => 'start of named capture group "' + n.name + '" — remembered as $<' + n.name + '>',
  noncapturing: () => 'start of a non-capturing group — groups for structure only, remembers nothing',
  lookahead: () => 'start of a lookahead — the inside must match next, but consumes no characters',
  neglookahead: () => 'start of a negative lookahead — the inside must NOT match next; consumes nothing',
  lookbehind: () => 'start of a lookbehind — the inside must match just before this point; consumes nothing',
  neglookbehind: () => 'start of a negative lookbehind — the inside must NOT match just before; consumes nothing',
};

/* Flatten AST into explanation tokens, in pattern order. */
function tokenize(ast, src) {
  const tokens = [];
  const push = (start, end, kind, what) =>
    tokens.push({ start, end, raw: src.slice(start, end), kind, what });

  function walk(node) {
    switch (node.type) {
      case 'sequence': node.items.forEach(walk); break;
      case 'alternation':
        node.branches.forEach((b, i) => {
          if (i > 0) {
            // the '|' sits right before this branch
            push(b.start - 1, b.start, 'alternation', 'OR — try the left side first; if it fails, try the right');
          }
          walk(b);
        });
        break;
      case 'group': {
        const openEnd = node.child.start;
        let words = GROUP_WORDS[node.kind](node);
        if (node.inlineFlags) words += ' (with inline flags "' + node.inlineFlags + '")';
        push(node.start, openEnd, 'group', words);
        walk(node.child);
        push(node.end - 1, node.end, 'group', 'end of the group');
        break;
      }
      case 'quantifier':
        walk(node.child);
        push(node.qStart, node.qEnd, 'quantifier',
          'repeat the previous ' + quantifierWords(node));
        break;
      case 'char':
        push(node.start, node.end, 'literal',
          node.escaped && !SIMPLE_ESCAPE_NAMES[node.escaped]
            ? 'the literal character ' + describeChar(node.value) + ' (escaped so it loses its special meaning)'
            : 'the character ' + describeChar(node.value));
        break;
      case 'dot':
        push(node.start, node.end, 'any', 'any single character (except a newline, unless the s flag is on)');
        break;
      case 'class': {
        const parts = node.items.map(describeClassItem).join(', ');
        push(node.start, node.end, 'class',
          node.negated
            ? 'any single character EXCEPT: ' + parts
            : 'any single character that is: ' + parts);
        break;
      }
      case 'escapeClass':
        push(node.start, node.end, 'class', ESCAPE_CLASSES[node.which]);
        break;
      case 'anchor':
        push(node.start, node.end, 'anchor',
          node.which === '^'
            ? 'start of the string (or of a line, with the m flag) — matches a position, not a character'
            : 'end of the string (or of a line, with the m flag) — matches a position, not a character');
        break;
      case 'boundary':
        push(node.start, node.end, 'anchor',
          node.which === 'b'
            ? 'a word boundary — the edge between a word character and a non-word character'
            : 'NOT a word boundary — inside a word, or inside non-word text');
        break;
      case 'backref':
        push(node.start, node.end, 'backreference',
          node.name
            ? 'the exact text captured by group "' + node.name + '" earlier'
            : 'the exact text captured by group ' + node.index + ' earlier');
        break;
      case 'advanced':
        push(node.start, node.end, 'advanced', 'advanced construct (' + node.label + ') — see the cheat sheet');
        break;
      default:
        push(node.start, node.end, 'advanced', 'advanced construct');
    }
  }
  walk(ast);
  tokens.sort((a, b) => a.start - b.start || a.end - b.end);
  return tokens;
}

/* ===================== BACKTRACKING ENGINE ===================== */
/* A deliberately naive backtracking matcher for a subset of regex syntax.
   It records every try / advance / backtrack so the UI can animate it —
   including the exponential blow-up of catastrophic patterns. */

class UnsupportedError extends Error {}
class StepLimitError extends Error {}

const MAX_COUNTED_STEPS = 250000;   // hard stop so the tab never hangs
const MAX_RECORDED_STEPS = 3000;    // snapshots kept for animation

function classTest(node, ch, flags) {
  let inside = false;
  for (const it of node.items) {
    if (it.kind === 'range') {
      if (ch >= it.from && ch <= it.to) inside = true;
      if (flags.i) {
        const lo = ch.toLowerCase(), up = ch.toUpperCase();
        if ((lo >= it.from && lo <= it.to) || (up >= it.from && up <= it.to)) inside = true;
      }
    } else if (it.kind === 'escapeClass') {
      if (escapeClassTest(it.which, ch)) inside = true;
    } else if (it.kind === 'char') {
      if (flags.i ? ch.toLowerCase() === String(it.value).toLowerCase() : ch === it.value) inside = true;
    } else {
      throw new UnsupportedError('character class contains an advanced construct');
    }
    if (inside) break;
  }
  return node.negated ? !inside : inside;
}

function escapeClassTest(which, ch) {
  switch (which) {
    case 'd': return ch >= '0' && ch <= '9';
    case 'D': return !(ch >= '0' && ch <= '9');
    case 'w': return /[A-Za-z0-9_]/.test(ch);
    case 'W': return !/[A-Za-z0-9_]/.test(ch);
    case 's': return /\s/.test(ch);
    case 'S': return !/\s/.test(ch);
  }
  return false;
}

function atomTest(node, ch, flags) {
  switch (node.type) {
    case 'char':
      return flags.i ? ch.toLowerCase() === node.value.toLowerCase() : ch === node.value;
    case 'dot':
      return flags.s || ch !== '\n';
    case 'escapeClass':
      return escapeClassTest(node.which, ch);
    case 'class':
      return classTest(node, ch, flags);
  }
  throw new UnsupportedError(node.type);
}

function atomName(node, src) {
  const raw = src.slice(node.start, node.end);
  if (node.type === 'char') return describeChar(node.value);
  if (node.type === 'dot') return 'any character';
  if (node.type === 'escapeClass') return ESCAPE_CLASSES[node.which];
  if (node.type === 'class') return 'a character in ' + raw;
  return raw;
}

/**
 * Run the naive engine. Returns { matched, matchStart, matchEnd, steps,
 * totalSteps, truncated, aborted, unsupported }.
 * steps: [{pos, start, end, action:'try'|'advance'|'backtrack'|'match'|'fail', message}]
 */
function runEngine(src, text, flagStr) {
  const flags = {
    i: flagStr.includes('i'), m: flagStr.includes('m'), s: flagStr.includes('s'),
  };
  let ast;
  try { ast = parseRegex(src); }
  catch (e) { return { error: e.message, steps: [], totalSteps: 0 }; }

  const steps = [];
  let totalSteps = 0;
  const record = (pos, node, action, message) => {
    totalSteps++;
    if (totalSteps > MAX_COUNTED_STEPS) throw new StepLimitError();
    if (steps.length < MAX_RECORDED_STEPS) {
      steps.push({ pos, start: node ? node.start : 0, end: node ? node.end : 0, action, message });
    }
  };

  function matchNode(node, pos, cont) {
    switch (node.type) {
      case 'sequence': return matchSeq(node.items, 0, pos, cont);
      case 'alternation': {
        for (let i = 0; i < node.branches.length; i++) {
          record(pos, node.branches[i], 'try',
            'Trying alternative ' + (i + 1) + ' of ' + node.branches.length +
            ' ("' + src.slice(node.branches[i].start, node.branches[i].end) + '") at position ' + pos + '.');
          if (matchNode(node.branches[i], pos, cont)) return true;
          record(pos, node.branches[i], 'backtrack',
            'Alternative ' + (i + 1) + ' failed — backtrack and try the next.');
        }
        return false;
      }
      case 'group': {
        if (node.kind === 'lookahead' || node.kind === 'neglookahead' ||
            node.kind === 'lookbehind' || node.kind === 'neglookbehind') {
          throw new UnsupportedError('lookarounds');
        }
        return matchNode(node.child, pos, cont);
      }
      case 'quantifier': return matchQuant(node, 0, pos, cont);
      case 'anchor': {
        const ok = node.which === '^'
          ? pos === 0 || (flags.m && text[pos - 1] === '\n')
          : pos === text.length || (flags.m && text[pos] === '\n');
        record(pos, node, ok ? 'advance' : 'fail',
          (node.which === '^' ? 'Start anchor' : 'End anchor') +
          (ok ? ' satisfied at position ' + pos + '.' : ' NOT satisfied at position ' + pos + '.'));
        return ok ? cont(pos) : false;
      }
      case 'boundary': {
        const before = pos > 0 && escapeClassTest('w', text[pos - 1]);
        const after = pos < text.length && escapeClassTest('w', text[pos]);
        const isBoundary = before !== after;
        const ok = node.which === 'b' ? isBoundary : !isBoundary;
        record(pos, node, ok ? 'advance' : 'fail',
          'Word boundary ' + (ok ? 'holds' : 'does not hold') + ' at position ' + pos + '.');
        return ok ? cont(pos) : false;
      }
      case 'char': case 'dot': case 'escapeClass': case 'class': {
        if (pos < text.length && atomTest(node, text[pos], flags)) {
          record(pos, node, 'advance',
            '"' + text[pos] + '" matches ' + atomName(node, src) + ' — advance to position ' + (pos + 1) + '.');
          if (cont(pos + 1)) return true;
          record(pos, node, 'backtrack',
            'The rest of the pattern failed after "' + text[pos] + '" — backtrack to position ' + pos + '.');
          return false;
        }
        record(pos, node, 'fail',
          (pos < text.length ? '"' + text[pos] + '"' : 'End of text') +
          ' does not match ' + atomName(node, src) + ' at position ' + pos + '.');
        return false;
      }
      case 'backref':
        throw new UnsupportedError('backreferences');
      case 'advanced':
        throw new UnsupportedError(node.label || 'advanced construct');
      default:
        throw new UnsupportedError(node.type);
    }
  }

  function matchSeq(items, idx, pos, cont) {
    if (idx >= items.length) return cont(pos);
    return matchNode(items[idx], pos, p2 => matchSeq(items, idx + 1, p2, cont));
  }

  function matchQuant(node, count, pos, cont) {
    const raw = src.slice(node.start, node.end);
    const tryMore = () => {
      if (count >= node.max) return false;
      return matchNode(node.child, pos, p2 => {
        if (p2 === pos) {
          // Empty iteration: count it once toward the minimum, then stop looping.
          return count + 1 >= node.min ? cont(p2) : false;
        }
        return matchQuant(node, count + 1, p2, cont);
      });
    };
    const tryDone = () => {
      if (count < node.min) {
        record(pos, node, 'fail',
          '"' + raw + '" needs at least ' + node.min + ' repetition(s); only ' + count + ' so far.');
        return false;
      }
      record(pos, node, 'try',
        '"' + raw + '" stops at ' + count + ' repetition(s) — hand over to the rest of the pattern.');
      if (cont(pos)) return true;
      record(pos, node, 'backtrack',
        'Rest of pattern failed after ' + count + ' repetition(s) of "' + raw + '" — backtrack.');
      return false;
    };
    if (node.possessive) throw new UnsupportedError('possessive quantifiers');
    return node.greedy ? (tryMore() || tryDone()) : (tryDone() || tryMore());
  }

  let matched = false, matchStart = -1, matchEnd = -1, aborted = false;
  try {
    for (let start = 0; start <= text.length; start++) {
      record(start, ast, 'try', 'Attempting a match starting at position ' + start + '.');
      const ok = matchNode(ast, start, end => { matchEnd = end; return true; });
      if (ok) { matched = true; matchStart = start; break; }
    }
  } catch (e) {
    if (e instanceof StepLimitError) aborted = true;
    else if (e instanceof UnsupportedError) {
      return { unsupported: e.message, steps: [], totalSteps: 0 };
    } else throw e;
  }

  if (matched) {
    steps.push({ pos: matchEnd, start: 0, end: src.length, action: 'match',
      message: 'Match! "' + text.slice(matchStart, matchEnd) + '" from position ' +
        matchStart + ' to ' + matchEnd + ' — ' + totalSteps + ' engine steps.' });
  } else if (aborted) {
    steps.push({ pos: 0, start: 0, end: src.length, action: 'fail',
      message: 'Step limit hit (' + MAX_COUNTED_STEPS.toLocaleString() +
        ' steps) — the engine is still thrashing. This is catastrophic backtracking.' });
  } else {
    steps.push({ pos: text.length, start: 0, end: src.length, action: 'fail',
      message: 'No match anywhere — ' + totalSteps + ' engine steps.' });
  }
  return {
    matched, matchStart, matchEnd, steps, totalSteps, aborted,
    truncated: totalSteps > steps.length,
  };
}

/* ===================== DATA: CHEAT SHEET & LIBRARY ===================== */

const CHEAT_SHEET = [
  { syn: '.', desc: 'Any single character except a newline (any character at all with the s flag).', pat: 'c.t', text: 'cat cot cut c t' },
  { syn: '^', desc: 'Anchor: start of string, or start of a line with the m flag.', pat: '^Hello', text: 'Hello world\nSay Hello' },
  { syn: '$', desc: 'Anchor: end of string, or end of a line with the m flag.', pat: 'world$', text: 'hello world\nworld peace' },
  { syn: '\\d  \\D', desc: 'A digit 0–9. Capital D negates: anything that is not a digit.', pat: '\\d+', text: 'Order 66, executed 3 times' },
  { syn: '\\w  \\W', desc: 'A word character: letter, digit, or underscore. Capital W negates.', pat: '\\w+', text: 'hello, world_2!' },
  { syn: '\\s  \\S', desc: 'Whitespace: space, tab, newline. Capital S negates.', pat: '\\S+', text: '  spaced   out  words ' },
  { syn: '\\b  \\B', desc: 'Word boundary — the edge of a word. \\B is anywhere that is not a boundary.', pat: '\\bcat\\b', text: 'cat scatter cat.' },
  { syn: '[abc]', desc: 'Character class: any one of the listed characters.', pat: '[aeiou]', text: 'rhythm and blues' },
  { syn: '[^abc]', desc: 'Negated class: any character except the listed ones.', pat: '[^0-9]+', text: 'abc123def456' },
  { syn: '[a-z]', desc: 'Range inside a class. Combine ranges: [A-Za-z0-9].', pat: '[A-Z][a-z]+', text: 'Ada Lovelace met Charles Babbage' },
  { syn: '*', desc: 'Zero or more of the previous token, greedy.', pat: 'ab*c', text: 'ac abc abbbc' },
  { syn: '+', desc: 'One or more of the previous token, greedy.', pat: 'ab+c', text: 'ac abc abbbc' },
  { syn: '?', desc: 'Zero or one of the previous token — makes it optional.', pat: 'colou?r', text: 'color colour colouur' },
  { syn: '{n,m}', desc: 'Between n and m repetitions. {n} exact, {n,} at least n.', pat: '\\d{2,4}', text: '1 12 123 12345' },
  { syn: '*?  +?  ??', desc: 'Lazy quantifier: as few repetitions as possible instead of as many.', pat: '<.+?>', text: '<b>bold</b> and <i>italic</i>' },
  { syn: '(abc)', desc: 'Capture group: matches abc and remembers it as $1.', pat: '(\\d{4})-(\\d{2})', text: 'Date: 2026-12-19' },
  { syn: '(?:abc)', desc: 'Non-capturing group: structure only, remembers nothing.', pat: '(?:ab)+', text: 'ababab ab' },
  { syn: '(?<name>abc)', desc: 'Named capture group, referenced as $<name> in replacements.', pat: '(?<year>\\d{4})-(?<month>\\d{2})', text: '2026-12' },
  { syn: 'a|b', desc: 'Alternation: match a, or failing that, b. Left side is tried first.', pat: 'cat|dog|bird', text: 'I have a dog and a cat' },
  { syn: '(?=abc)', desc: 'Lookahead: abc must come next, but is not consumed.', pat: '\\d+(?= dollars)', text: '50 dollars and 30 euros' },
  { syn: '(?!abc)', desc: 'Negative lookahead: abc must NOT come next.', pat: 'q(?!u)', text: 'quit qatar q' },
  { syn: '(?<=abc)', desc: 'Lookbehind: abc must come just before; not consumed.', pat: '(?<=\\$)\\d+', text: 'It costs $42 or 42 euros' },
  { syn: '(?<!abc)', desc: 'Negative lookbehind: abc must NOT come just before.', pat: '(?<!\\$)\\b\\d+', text: 'It costs $42 or 42 euros' },
  { syn: '\\1', desc: 'Backreference: the exact text capture group 1 matched.', pat: '(\\w+) \\1', text: 'the the quick brown fox' },
  { syn: '\\. \\* \\\\', desc: 'Escape a special character to match it literally.', pat: '3\\.14', text: 'pi is 3.14, not 3x14' },
  { syn: '\\n \\t', desc: 'Newline and tab. Also \\r carriage return.', pat: 'a\\tb', text: 'a\tb and a b' },
  { syn: 'i flag', desc: 'Case-insensitive matching.', pat: 'hello', flags: 'gi', text: 'Hello HELLO hElLo' },
  { syn: 'm flag', desc: 'Multiline: ^ and $ match at line boundaries too.', pat: '^\\w+', flags: 'gm', text: 'first line\nsecond line' },
  { syn: 's flag', desc: 'Dot-all: . also matches newlines.', pat: 'start.*end', flags: 'gs', text: 'start\nmiddle\nend' },
];

const LIBRARY = [
  { name: 'Email (pragmatic)', pat: '[\\w.+-]+@[\\w-]+\\.[\\w.]+', flags: 'g',
    text: 'ada@example.com, first.last+tag@sub.domain.co.uk, not-an-email@, @nope.com',
    parts: 'Local part of word characters, dots, plus, hyphen; an @; a domain; a dot; a suffix.',
    limits: 'Real email addresses allow quoted strings, IP-literal domains, and far more. The only true validation is sending mail. This catches typos, not truth.' },
  { name: 'URL', pat: 'https?://[^\\s/$.?#].[^\\s]*', flags: 'g',
    text: 'See https://example.com/path?q=1 and http://sub.site.org/a-b_c.html today.',
    parts: 'http with optional s, ://, then non-space characters with a sane first character.',
    limits: 'Swallows trailing punctuation like ). or , and accepts nonsense hosts. Fine for finding links in text; not for validating them.' },
  { name: 'US phone number', pat: '\\(?\\d{3}\\)?[-. ]?\\d{3}[-. ]?\\d{4}', flags: 'g',
    text: 'Call (212) 555-0147, 718.555.0199, or 6465550100.',
    parts: 'Optional area-code parentheses, then 3-3-4 digits with optional separators.',
    limits: 'Matches any 10 digits in a row, including IDs and dates. No country code, no extension, no check that the area code exists.' },
  { name: 'ISO date (YYYY-MM-DD)', pat: '\\d{4}-\\d{2}-\\d{2}', flags: 'g',
    text: 'Born 1975-03-14, deadline 2026-12-19, nonsense 2026-99-99.',
    parts: 'Four digits, hyphen, two digits, hyphen, two digits.',
    limits: 'Shape only: 2026-99-99 passes. Calendar validity (leap years, month lengths) belongs in code, not regex.' },
  { name: 'Hex color', pat: '#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})\\b', flags: 'g',
    text: 'Colors: #f5c542, #58a6ff, #fff, not #fffff or #ggg.',
    parts: 'A #, then exactly 3 or exactly 6 hex digits, ending at a word boundary.',
    limits: 'Misses 4- and 8-digit hex with alpha (#rrggbbaa), which modern CSS allows.' },
  { name: 'IPv4 address', pat: '\\b(?:\\d{1,3}\\.){3}\\d{1,3}\\b', flags: 'g',
    text: 'Servers at 192.168.1.1 and 10.0.0.255; bogus 999.999.999.999.',
    parts: 'Four groups of 1–3 digits separated by dots.',
    limits: '999.999.999.999 matches — each octet must be 0–255, which needs a much uglier pattern or a numeric check.' },
  { name: 'Slug', pat: '^[a-z0-9]+(?:-[a-z0-9]+)*$', flags: 'gm',
    text: 'my-first-post\nHello World\ntrailing-dash-\ngood-slug-2',
    parts: 'Lowercase words and numbers joined by single hyphens, anchored to the whole line.',
    limits: 'ASCII only — no accented or non-Latin letters. Decide whether that is a feature before shipping.' },
  { name: 'Strong password (shape)', pat: '^(?=.*[a-z])(?=.*[A-Z])(?=.*\\d)(?=.*[^\\w\\s]).{12,}$', flags: 'gm',
    text: 'short\nalllowercase12!\nCorrect-Horse9-Battery',
    parts: 'Lookaheads demand a lowercase, an uppercase, a digit, and a symbol; then 12+ characters.',
    limits: 'Composition rules are weak security — length and a breached-password check matter more. This pattern also cannot count entropy.' },
  { name: 'Hashtag', pat: '#[A-Za-z][\\w]*', flags: 'g',
    text: 'Loving #RegexGrid and #718labs, not #123 or a#b.',
    parts: 'A # followed by a letter, then word characters.',
    limits: 'Platforms differ: some allow digits first, some allow Unicode letters. Match the platform, not this pattern.' },
  { name: 'Time (HH:MM, 24h)', pat: '\\b(?:[01]\\d|2[0-3]):[0-5]\\d\\b', flags: 'g',
    text: 'Trains at 09:15, 23:59, and the impossible 24:00 / 12:60.',
    parts: 'Hour 00–19 or 20–23, colon, minute 00–59 — the ranges are built into the alternation.',
    limits: 'No seconds, no AM/PM, no time zone. A rare case where regex can enforce real ranges cleanly.' },
];

/* ===================== UI ===================== */

const FLAG_DEFS = [
  ['g', 'global — find all matches, not just the first'],
  ['i', 'case-insensitive'],
  ['m', 'multiline — ^ and $ match at line boundaries'],
  ['s', 'dot-all — . also matches newlines'],
  ['u', 'unicode mode — enables \\p{…} and code-point matching'],
  ['y', 'sticky — match only exactly at the current position'],
];
const GROUP_COLORS = ['#58a6ff', '#3fb950', '#b478ff', '#39c5cf', '#f0883e', '#f85149'];

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, c =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

if (typeof document !== 'undefined') {
  const $ = id => document.getElementById(id);
  const els = {
    pattern: $('pattern'), text: $('test-text'), flags: $('flags'),
    error: $('pattern-error'), flagHint: $('flag-hint'),
    highlight: $('highlight'), legend: $('legend'), matchList: $('match-list'),
    matchCount: $('match-count'), patternView: $('pattern-view'), tokens: $('tokens'),
    replacement: $('replacement'), replaceResult: $('replace-result'),
  };
  const activeFlags = new Set(['g']);

  /* ---- flag toggles ---- */
  for (const [flag, desc] of FLAG_DEFS) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'flag' + (activeFlags.has(flag) ? ' on' : '');
    b.textContent = flag;
    b.title = desc;
    b.setAttribute('aria-pressed', activeFlags.has(flag));
    b.addEventListener('click', () => {
      activeFlags.has(flag) ? activeFlags.delete(flag) : activeFlags.add(flag);
      b.classList.toggle('on', activeFlags.has(flag));
      b.setAttribute('aria-pressed', activeFlags.has(flag));
      update();
    });
    els.flags.appendChild(b);
  }
  const flagString = () => FLAG_DEFS.map(([f]) => f).filter(f => activeFlags.has(f)).join('');
  function setFlags(str) {
    activeFlags.clear();
    for (const f of str) activeFlags.add(f);
    [...els.flags.children].forEach(b => {
      b.classList.toggle('on', activeFlags.has(b.textContent));
      b.setAttribute('aria-pressed', activeFlags.has(b.textContent));
    });
  }

  /* ---- tabs ---- */
  document.querySelectorAll('.tab').forEach(tab => {
    tab.addEventListener('click', () => {
      document.querySelectorAll('.tab').forEach(t => {
        t.classList.toggle('active', t === tab);
        t.setAttribute('aria-selected', t === tab);
      });
      document.querySelectorAll('.panel').forEach(p =>
        p.classList.toggle('active', p.id === 'tab-' + tab.dataset.tab));
    });
  });
  const showTab = name =>
    document.querySelector('.tab[data-tab="' + name + '"]').click();

  /* ---- matching + highlighting ---- */
  function collectMatches(pattern, flags, text) {
    let re;
    try { re = new RegExp(pattern, flags + 'd'); }
    catch (e) {
      if (/Invalid flags|duplicate/.test(e.message)) re = new RegExp(pattern, flags);
      else throw e;
    }
    const matches = [];
    let m;
    while ((m = re.exec(text)) !== null && matches.length < 500) {
      matches.push(m);
      if (!flags.includes('g') && !flags.includes('y')) break;
      if (m[0].length === 0) re.lastIndex++;
      if (re.lastIndex > text.length) break;
    }
    return matches;
  }

  function renderHighlight(text, matches) {
    if (!matches.length) return escapeHtml(text);
    let html = '', cursor = 0;
    for (const m of matches) {
      html += escapeHtml(text.slice(cursor, m.index));
      const end = m.index + m[0].length;
      // per-character group assignment (smallest covering group wins)
      const assign = new Array(m[0].length).fill(0);
      if (m.indices) {
        for (let g = 1; g < m.indices.length; g++) {
          const span = m.indices[g];
          if (!span) continue;
          for (let i = span[0]; i < span[1]; i++) {
            const cur = assign[i - m.index];
            const curLen = cur && m.indices[cur] ? m.indices[cur][1] - m.indices[cur][0] : Infinity;
            if (span[1] - span[0] <= curLen) assign[i - m.index] = g;
          }
        }
      }
      let inner = '', runStart = 0;
      const flush = upto => {
        if (upto <= runStart) return;
        const g = assign[runStart];
        const chunk = escapeHtml(m[0].slice(runStart, upto));
        inner += g ? '<span class="g' + ((g - 1) % 6 + 1) + '">' + chunk + '</span>' : chunk;
      };
      for (let i = 1; i <= m[0].length; i++) {
        if (i === m[0].length || assign[i] !== assign[runStart]) { flush(i); runStart = i; }
      }
      html += '<mark class="match">' + (inner || '∅') + '</mark>';
      cursor = end;
    }
    html += escapeHtml(text.slice(cursor));
    return html;
  }

  function groupNames(pattern) {
    const names = {};
    try {
      const walk = n => {
        if (!n || typeof n !== 'object') return;
        if (n.type === 'group' && n.name) names[n.index] = n.name;
        for (const k of ['child', 'items', 'branches']) {
          if (Array.isArray(n[k])) n[k].forEach(walk); else if (n[k]) walk(n[k]);
        }
      };
      walk(parseRegex(pattern));
    } catch (e) { /* legend is best-effort */ }
    return names;
  }

  function renderMatches(matches, pattern) {
    const names = groupNames(pattern);
    const groupCount = matches.length ? matches[0].length - 1 : 0;
    els.legend.innerHTML = groupCount
      ? Array.from({ length: groupCount }, (_, i) =>
          '<span><span class="sw" style="background:' + GROUP_COLORS[i % 6] + '"></span>' +
          'Group ' + (i + 1) + (names[i + 1] ? ' (' + escapeHtml(names[i + 1]) + ')' : '') + '</span>').join('')
      : '';
    els.matchList.innerHTML = matches.map((m, i) => {
      const groups = [];
      for (let g = 1; g < m.length; g++) {
        groups.push('<span class="grp">$' + g + (names[g] ? ' ' + escapeHtml(names[g]) : '') +
          '</span> = ' + (m[g] === undefined ? '<em>no match</em>' : '"' + escapeHtml(m[g]) + '"'));
      }
      return '<div class="match-row"><span class="idx">#' + (i + 1) + ' · index ' + m.index +
        ' · length ' + m[0].length + '</span><br>"' + escapeHtml(m[0]) + '"' +
        (groups.length ? '<br>' + groups.join(' &nbsp; ') : '') + '</div>';
    }).join('');
  }

  /* ---- breakdown ---- */
  function renderBreakdown(pattern) {
    let tokens;
    try { tokens = tokenize(parseRegex(pattern), pattern); }
    catch (e) {
      els.patternView.textContent = pattern;
      els.tokens.innerHTML = '<p class="hint">Could not parse for explanation: ' + escapeHtml(e.message) + '</p>';
      return;
    }
    let html = '', cursor = 0;
    tokens.forEach((t, i) => {
      if (t.start > cursor) html += escapeHtml(pattern.slice(cursor, t.start));
      html += '<span class="seg" data-i="' + i + '">' + escapeHtml(pattern.slice(t.start, t.end)) + '</span>';
      cursor = Math.max(cursor, t.end);
    });
    html += escapeHtml(pattern.slice(cursor));
    els.patternView.innerHTML = html || '<span class="hint">(empty pattern)</span>';

    els.tokens.innerHTML = tokens.map((t, i) =>
      '<button type="button" class="token" data-i="' + i + '">' +
      '<span class="raw">' + escapeHtml(t.raw) + '</span>' +
      '<span class="kind">' + escapeHtml(t.kind) + '</span>' +
      '<span class="what">' + escapeHtml(t.what) + '</span></button>').join('')
      || '<p class="hint">Nothing to explain yet — type a pattern above.</p>';

    const hot = (i, on) => {
      els.patternView.querySelectorAll('.seg').forEach(s =>
        s.classList.toggle('hot', on && +s.dataset.i === i));
      els.tokens.querySelectorAll('.token').forEach(s =>
        s.classList.toggle('hot', on && +s.dataset.i === i));
    };
    els.tokens.querySelectorAll('.token').forEach(chip => {
      const i = +chip.dataset.i;
      chip.addEventListener('mouseenter', () => hot(i, true));
      chip.addEventListener('mouseleave', () => hot(i, false));
      chip.addEventListener('focus', () => hot(i, true));
      chip.addEventListener('blur', () => hot(i, false));
      chip.addEventListener('click', () => hot(i, true));
    });
  }

  /* ---- main update ---- */
  function update() {
    const pattern = els.pattern.value;
    const flags = flagString();
    const text = els.text.value;
    els.flagHint.textContent = FLAG_DEFS.filter(([f]) => activeFlags.has(f))
      .map(([f, d]) => f + ': ' + d).join(' · ');
    renderBreakdown(pattern);
    let matches;
    try {
      matches = collectMatches(pattern, flags, text);
      els.error.hidden = true;
    } catch (e) {
      els.error.hidden = false;
      els.error.textContent = 'Invalid regular expression: ' + e.message;
      els.highlight.textContent = text;
      els.matchCount.textContent = '';
      els.legend.innerHTML = '';
      els.matchList.innerHTML = '';
      els.replaceResult.textContent = '';
      return;
    }
    els.matchCount.textContent = '— ' + matches.length + (matches.length === 1 ? ' match' : ' matches');
    els.highlight.innerHTML = renderHighlight(text, matches);
    renderMatches(matches, pattern);
    try {
      els.replaceResult.textContent =
        text.replace(new RegExp(pattern, flags), els.replacement.value);
    } catch (e) {
      els.replaceResult.textContent = 'Replacement error: ' + e.message;
    }
  }

  ['input'].forEach(ev => {
    els.pattern.addEventListener(ev, update);
    els.text.addEventListener(ev, update);
    els.replacement.addEventListener(ev, update);
  });

  /* ---- copy + share ---- */
  function copyText(str, btn) {
    const done = () => {
      const old = btn.textContent;
      btn.textContent = 'Copied ✓';
      setTimeout(() => { btn.textContent = old; }, 1400);
    };
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(str).then(done, () => fallbackCopy(str, done));
    } else fallbackCopy(str, done);
  }
  function fallbackCopy(str, done) {
    const ta = document.createElement('textarea');
    ta.value = str;
    document.body.appendChild(ta);
    ta.select();
    try { document.execCommand('copy'); } catch (e) { /* ignore */ }
    ta.remove();
    done();
  }
  $('copy-pattern').addEventListener('click', e =>
    copyText('/' + els.pattern.value + '/' + flagString(), e.target));
  $('copy-replace').addEventListener('click', e =>
    copyText(els.replaceResult.textContent, e.target));
  $('share').addEventListener('click', e => {
    const hash = '#p=' + encodeURIComponent(els.pattern.value) +
      '&f=' + encodeURIComponent(flagString()) +
      '&t=' + encodeURIComponent(els.text.value) +
      '&r=' + encodeURIComponent(els.replacement.value);
    history.replaceState(null, '', hash);
    copyText(location.href, e.target);
  });

  function loadFromHash() {
    if (!location.hash || location.hash.length < 2) return;
    const params = new URLSearchParams(location.hash.slice(1));
    if (params.has('p')) els.pattern.value = params.get('p');
    if (params.has('f')) setFlags(params.get('f'));
    if (params.has('t')) els.text.value = params.get('t');
    if (params.has('r')) els.replacement.value = params.get('r');
  }

  function loadExample(pattern, flags, text) {
    els.pattern.value = pattern;
    setFlags(flags || 'g');
    if (text !== undefined) els.text.value = text;
    update();
    showTab('tester');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  /* ---- backtracking animation ---- */
  const anim = {
    steps: [], idx: 0, playing: false, timer: null,
    pattern: '', text: '', result: null,
  };
  const aEls = {
    note: $('anim-note'), pattern: $('anim-pattern'), text: $('anim-text'),
    pos: $('anim-pos'), message: $('anim-message'), counter: $('anim-counter'),
    slider: $('anim-slider'), play: $('anim-play'), speed: $('anim-speed'),
  };

  function renderAnim() {
    const step = anim.steps[anim.idx];
    if (!step) {
      aEls.pattern.textContent = anim.pattern;
      aEls.text.textContent = anim.text;
      aEls.message.textContent = '';
      aEls.counter.textContent = '';
      return;
    }
    aEls.pattern.innerHTML =
      escapeHtml(anim.pattern.slice(0, step.start)) +
      '<span class="seg cur">' + escapeHtml(anim.pattern.slice(step.start, step.end)) + '</span>' +
      escapeHtml(anim.pattern.slice(step.end));
    let html = '';
    for (let i = 0; i <= anim.text.length; i++) {
      if (i === step.pos) html += '<span class="caret"></span>';
      if (i === anim.text.length) break;
      let cls = 'ch';
      if (step.action === 'match' && anim.result &&
          i >= anim.result.matchStart && i < anim.result.matchEnd) cls += ' done';
      else if (i === step.pos && (step.action === 'fail' || step.action === 'backtrack')) cls += ' fail';
      else if (i === step.pos) cls += ' at';
      else if (anim.result && anim.result.matched && step.action === 'match' &&
               i >= anim.result.matchStart && i < anim.result.matchEnd) cls += ' done';
      html += '<span class="' + cls + '">' + escapeHtml(anim.text[i]) + '</span>';
    }
    aEls.text.innerHTML = html || '<span class="hint">(empty text)</span>';
    aEls.pos.textContent = '— engine at position ' + step.pos;
    const prefix = step.action === 'backtrack' ? '<span class="back">Backtrack. </span>'
      : step.action === 'match' ? '<span class="ok">✓ </span>' : '';
    aEls.message.innerHTML = prefix + escapeHtml(step.message);
    aEls.slider.max = anim.steps.length - 1;
    aEls.slider.value = anim.idx;
    const total = anim.result ? anim.result.totalSteps : anim.steps.length;
    aEls.counter.textContent = 'Step ' + (anim.idx + 1) + ' of ' + anim.steps.length +
      ' shown · ' + total.toLocaleString() + ' total engine steps' +
      (anim.result && anim.result.truncated
        ? ' (animation shows the first ' + anim.steps.length.toLocaleString() + ')' : '');
  }

  function stopAnim() {
    anim.playing = false;
    clearInterval(anim.timer);
    aEls.play.textContent = 'Play';
  }
  function playAnim() {
    if (anim.idx >= anim.steps.length - 1) anim.idx = 0;
    anim.playing = true;
    aEls.play.textContent = 'Pause';
    clearInterval(anim.timer);
    const tickMs = () => Math.max(16, 700 / (+aEls.speed.value));
    anim.timer = setInterval(() => {
      if (anim.idx >= anim.steps.length - 1) { stopAnim(); renderAnim(); return; }
      // At high speed, jump several steps per tick so huge runs finish.
      const jump = +aEls.speed.value >= 24 ? 25 : +aEls.speed.value >= 16 ? 5 : 1;
      anim.idx = Math.min(anim.steps.length - 1, anim.idx + jump);
      renderAnim();
    }, tickMs());
  }

  function runAnimation(autoplay) {
    stopAnim();
    anim.pattern = els.pattern.value;
    anim.text = els.text.value;
    const result = runEngine(anim.pattern, anim.text, flagString());
    anim.result = result;
    if (result.error) {
      anim.steps = [];
      aEls.note.textContent = 'Pattern does not parse: ' + result.error;
    } else if (result.unsupported) {
      anim.steps = [];
      aEls.note.textContent = 'Animation skipped: this pattern uses ' + result.unsupported +
        ', which the teaching engine does not simulate. The breakdown above still explains it, ' +
        'and native matching in the Tester handles it fully.';
    } else {
      anim.steps = result.steps;
      aEls.note.textContent = result.aborted
        ? 'The engine hit the step limit — this pattern backtracks catastrophically on this text. ' +
          'In production this is how a regex takes a server down (ReDoS).'
        : result.matched
          ? 'Matched "' + anim.text.slice(result.matchStart, result.matchEnd) + '" in ' +
            result.totalSteps.toLocaleString() + ' steps.'
          : 'No match, after ' + result.totalSteps.toLocaleString() + ' steps.';
    }
    anim.idx = 0;
    renderAnim();
    if (autoplay && anim.steps.length > 1) playAnim();
  }

  $('run-anim').addEventListener('click', () => runAnimation(true));
  $('preset-catastrophic').addEventListener('click', () => {
    els.pattern.value = '(a+)+$';
    setFlags('g');
    els.text.value = 'aaaaaaaaaaaab';
    update();
    runAnimation(true);
  });
  $('preset-linear').addEventListener('click', () => {
    els.pattern.value = 'a+$';
    setFlags('g');
    els.text.value = 'aaaaaaaaaaaab';
    update();
    runAnimation(true);
  });
  aEls.play.addEventListener('click', () => anim.playing ? stopAnim() : playAnim());
  $('anim-fwd').addEventListener('click', () => {
    stopAnim(); anim.idx = Math.min(anim.steps.length - 1, anim.idx + 1); renderAnim();
  });
  $('anim-back').addEventListener('click', () => {
    stopAnim(); anim.idx = Math.max(0, anim.idx - 1); renderAnim();
  });
  $('anim-reset').addEventListener('click', () => { stopAnim(); anim.idx = 0; renderAnim(); });
  $('anim-end').addEventListener('click', () => {
    stopAnim(); anim.idx = Math.max(0, anim.steps.length - 1); renderAnim();
  });
  aEls.slider.addEventListener('input', () => {
    stopAnim(); anim.idx = +aEls.slider.value; renderAnim();
  });
  aEls.speed.addEventListener('input', () => { if (anim.playing) playAnim(); });
  document.addEventListener('keydown', e => {
    if (!$('tab-animate').classList.contains('active')) return;
    if (/INPUT|TEXTAREA/.test(document.activeElement.tagName)) return;
    if (e.key === ' ') { e.preventDefault(); anim.playing ? stopAnim() : playAnim(); }
    if (e.key === 'ArrowRight') $('anim-fwd').click();
    if (e.key === 'ArrowLeft') $('anim-back').click();
  });

  /* ---- cheat sheet ---- */
  function renderCheat(filter) {
    const q = (filter || '').toLowerCase();
    const rows = CHEAT_SHEET.filter(r =>
      !q || r.syn.toLowerCase().includes(q) || r.desc.toLowerCase().includes(q));
    $('cheat-list').innerHTML = rows.map(r => {
      const idx = CHEAT_SHEET.indexOf(r);
      return '<div class="cheat-row"><span class="syn">' + escapeHtml(r.syn) + '</span>' +
        '<span class="desc">' + escapeHtml(r.desc) + '</span>' +
        '<button type="button" class="btn ghost" data-cheat="' + idx + '">Try it</button></div>';
    }).join('') || '<p class="hint">No syntax matches that search.</p>';
    $('cheat-list').querySelectorAll('[data-cheat]').forEach(b =>
      b.addEventListener('click', () => {
        const r = CHEAT_SHEET[+b.dataset.cheat];
        loadExample(r.pat, r.flags || 'g', r.text);
      }));
  }
  $('cheat-search').addEventListener('input', e => renderCheat(e.target.value));

  /* ---- library ---- */
  $('library-list').innerHTML = LIBRARY.map((r, i) =>
    '<div class="lib-row"><h3>' + escapeHtml(r.name) + '</h3>' +
    '<div class="pat">/' + escapeHtml(r.pat) + '/' + escapeHtml(r.flags) + '</div>' +
    '<p>' + escapeHtml(r.parts) + '</p>' +
    '<p class="limits">Limits: ' + escapeHtml(r.limits) + '</p>' +
    '<button type="button" class="btn ghost" data-lib="' + i + '">Load in tester</button></div>'
  ).join('');
  $('library-list').querySelectorAll('[data-lib]').forEach(b =>
    b.addEventListener('click', () => {
      const r = LIBRARY[+b.dataset.lib];
      loadExample(r.pat, r.flags, r.text);
    }));

  /* ---- init ---- */
  loadFromHash();
  update();
  renderCheat('');
  runAnimation(false);
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    parseRegex, tokenize, runEngine, ParseError,
    CHEAT_SHEET, LIBRARY, MAX_COUNTED_STEPS,
  };
}
