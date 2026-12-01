// The rules behind `npm run check`'s copy guard (R3 and "No fragment lines" in .claude/rules/ui-copy.md).
// Text that reaches the UI must not glue parts together with a joiner: `·`, `•`, `|` or a slash
// with a space on each side. Separate elements divided by CSS (gap or a 1px rule) say the same
// thing without a string to maintain.
//
// Checked (tests/fixtures/copy-mutants.json shows each): JSX text, JSX attribute strings, string
// literals and the fixed parts of template literals, in .ts and .tsx, after decoding JS escapes
// and HTML entities; a JSX text node that is only a joiner counts too. Not checked: comments, regular
// expression literals, import specifiers, and type-level unions (`'a' | 'b'`), because the `|`
// there is outside the quotes. A literal that must hold a joiner (a delimiter that is split on,
// never shown) carries a comment on its line or the line above: `copy-allow R3: <why>`.
//
// The scanner follows quotes, template literals, braces and JSX tags; it is not a full parser.
// A `<` starts JSX only after `( , = : ? { } [ & | ; ! >`, `return` or at the start of a file.

const JOINERS = [
  { name: '·', test: (s) => s.includes('·') || s.includes('•') },
  { name: '|', test: (s) => s.includes('|') },
  { name: ' / ', test: (s) => /\s\/\s/.test(s) },
]

const ENTITIES = {
  middot: '·', centerdot: '·', CenterDot: '·', bull: '•', bullet: '•', verbar: '|', vert: '|',
  VerticalLine: '|', sol: '/', nbsp: '\u00a0',
}

/**
 * JSX text as React renders it: lines with a break are trimmed and empty ones dropped. Only
 * spaces and tabs are trimmed (Babel's JSX text cleaning), so a decoded `&nbsp;` stays.
 */
function jsxCollapsed(text) {
  if (!text.includes('\n')) return text
  const lines = text.split(/\r?\n/)
  return lines
    .map((line, i) => {
      let out = line
      if (i > 0) out = out.replace(/^[ \t]+/, '')
      if (i < lines.length - 1) out = out.replace(/[ \t]+$/, '')
      return out
    })
    .filter((line) => line !== '')
    .join(' ')
}

/** The text a literal shows at runtime: JS escapes and HTML entities decoded. */
function decoded(raw) {
  return raw
    .replace(/\\u\{([0-9a-f]+)\}|\\u([0-9a-f]{4})|\\x([0-9a-f]{2})/gi, (_, a, b, c) =>
      String.fromCodePoint(Number.parseInt(a ?? b ?? c, 16)),
    )
    .replace(/&#x([0-9a-f]+);|&#(\d+);|&([A-Za-z]+);/gi, (m, hex, dec, name) => {
      if (hex) return String.fromCodePoint(Number.parseInt(hex, 16))
      if (dec) return String.fromCodePoint(Number(dec))
      return ENTITIES[name] ?? m
    })
}

const ALLOW = /copy-allow:?\s+(R[1-8]|FRAG|H[1-4])\b/i

const BEFORE_JSX = new Set(['(', ',', '=', ':', '?', '{', '}', '[', '&', '|', ';', '!', '>'])
const JSX_AFTER_WORDS = new Set(['return', 'default', 'case', 'else', 'yield'])
const BEFORE_REGEX = new Set(['(', ',', '=', ':', '[', '!', '&', '|', '?', '{', '}', ';', '>', '+', '-', '*', '%', '<'])
const IDENT = /[A-Za-z0-9_$]/

class Scanner {
  constructor(text) {
    this.text = text
    this.i = 0
    this.problems = []
    this.lineStarts = [0]
    for (let k = 0; k < text.length; k++) if (text[k] === '\n') this.lineStarts.push(k + 1)
    this.prev = ''
    this.prevWord = ''
  }

  lineOf(index) {
    let lo = 0
    let hi = this.lineStarts.length - 1
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1
      if (this.lineStarts[mid] <= index) lo = mid
      else hi = mid - 1
    }
    return lo
  }

  /** True when a `copy-allow` comment sits on a line the literal spans or on the line above. */
  allowed(from, to) {
    const first = Math.max(0, this.lineOf(from) - 1)
    const last = this.lineOf(to)
    for (let line = first; line <= last; line++) {
      const end = line + 1 < this.lineStarts.length ? this.lineStarts[line + 1] : this.text.length
      if (ALLOW.test(this.text.slice(this.lineStarts[line], end))) return true
    }
    return false
  }

  check(raw, from, to, where) {
    let content = decoded(raw)
    // JSX drops whitespace on lines that hold a line break, so `{a}\n  /\n  {b}` renders `a/b`
    if (where === 'JSX text') content = jsxCollapsed(content)
    // A part that is only a joiner, between two expressions: a JSX text node (`{a}{' '}/{' '}{b}`)
    // or a string child (`{a} {'/'} {b}`). A slash joins only with space on both sides.
    const child = where === 'a string' ? this.expressionChild(from, to) : null
    const bare = where === 'JSX text' || child ? content.trim() : ''
    const outerFrom = child ? child[0] : from
    const outerTo = child ? child[1] : to
    const before = decoded(this.text.slice(Math.max(0, outerFrom - 12), outerFrom))
    const after = decoded(this.text.slice(outerTo, outerTo + 12))
    // Whitespace that holds a line break is dropped by JSX, so only a run on one line is a space
    const spacedBefore = (!child && /\s$/.test(content.replace(/\/\s*$/, ''))) ||
      this.spaceRun(outerFrom, -1) || /\{\s*(['"`])\s+\1\s*\}$/.test(before)
    const spacedAfter = (!child && /^\s/.test(content.replace(/^\s*\//, ''))) ||
      this.spaceRun(outerTo, 1) || /^\{\s*(['"`])\s+\1\s*\}/.test(after)
    const alone = /^[·•|]$/.test(bare) || (bare === '/' && spacedBefore && spacedAfter)
    for (const joiner of JOINERS) {
      if (alone ? !joiner.test(` ${bare} `) : !joiner.test(content)) continue
      if (this.allowed(from, to)) return
      const snippet = content.trim().replace(/\s+/g, ' ').slice(0, 40)
      this.problems.push(`line ${this.lineOf(from) + 1}: "${joiner.name}" joins parts in ${where} "${snippet}"`)
      return
    }
  }

  /**
   * True when JSX keeps a space next to `index` (before it for -1, from it for 1): a run with no
   * line break, or one holding an `&nbsp;`, since JSX drops only spaces and tabs at a line break.
   */
  spaceRun(index, direction) {
    let at = direction < 0 ? index - 1 : index
    let run = ''
    for (;;) {
      const rest = direction < 0 ? this.text.slice(0, at + 1) : this.text.slice(at)
      const entity = (direction < 0 ? /&(?:nbsp|#160|#xa0);$/i : /^&(?:nbsp|#160|#xa0);/i).exec(rest)
      if (entity) {
        run += '\u00a0'
        at += direction * entity[0].length
      } else if (at >= 0 && at < this.text.length && /\s/.test(this.text[at])) {
        run += this.text[at]
        at += direction
      } else break
    }
    // A line break drops the spaces and tabs around it, but an nbsp stays
    return run.includes('\n') ? run.includes('\u00a0') : run !== ''
  }

  /** `[start of {, end of }]` when the string at `from..to` is a JSX child `{'…'}` on its own, else null. */
  expressionChild(from, to) {
    let a = from - 1
    while (a >= 0 && /[ \t]/.test(this.text[a])) a--
    let b = to + 1
    while (b < this.text.length && /[ \t]/.test(this.text[b])) b++
    if (this.text[a] !== '{' || this.text[b] !== '}') return null
    return [a, b + 1]
  }

  scanString(quote) {
    const start = this.i
    this.i++
    while (this.i < this.text.length && this.text[this.i] !== quote && this.text[this.i] !== '\n') {
      this.i += this.text[this.i] === '\\' ? 2 : 1
    }
    const end = this.i
    this.i++
    // A module specifier is not UI text
    if (this.prevWord !== 'from' && this.prevWord !== 'import') {
      this.check(this.text.slice(start + 1, end), start, end, 'a string')
    }
    this.prev = 'a'
    this.prevWord = ''
  }

  scanTemplate() {
    let start = this.i + 1
    let interpolated = false
    this.i++
    while (this.i < this.text.length && this.text[this.i] !== '`') {
      if (this.text[this.i] === '\\') {
        this.i += 2
      } else if (this.text[this.i] === '$' && this.text[this.i + 1] === '{') {
        interpolated = true
        this.check(this.text.slice(start, this.i), start, this.i, 'a template')
        this.i += 2
        this.scanCode(true)
        start = this.i
      } else {
        this.i++
      }
    }
    // Without `${}` a template is a string: `{`/`}` between two children joins like `{'/'}`
    if (interpolated) this.check(this.text.slice(start, this.i), start, this.i, 'a template')
    else this.check(this.text.slice(start, this.i), start - 1, this.i, 'a string')
    this.i++
    this.prev = 'a'
  }

  skipRegex() {
    this.i++
    let inClass = false
    while (this.i < this.text.length && this.text[this.i] !== '\n') {
      const c = this.text[this.i]
      if (c === '\\') this.i++
      else if (c === '[') inClass = true
      else if (c === ']') inClass = false
      else if (c === '/' && !inClass) break
      this.i++
    }
    this.i++
    while (/[a-z]/.test(this.text[this.i] ?? '')) this.i++
    this.prev = 'a'
  }

  /** Code up to the end of the file, or up to the `}` that closes the brace the caller opened. */
  scanCode(untilBrace) {
    const { text } = this
    let depth = 0
    const outerPrev = this.prev
    const outerWord = this.prevWord
    this.prev = ''
    this.prevWord = ''
    while (this.i < text.length) {
      const c = text[this.i]
      if (/\s/.test(c)) {
        this.i++
      } else if (c === '/' && text[this.i + 1] === '/') {
        while (this.i < text.length && text[this.i] !== '\n') this.i++
      } else if (c === '/' && text[this.i + 1] === '*') {
        const end = text.indexOf('*/', this.i + 2)
        this.i = end < 0 ? text.length : end + 2
      } else if (c === '/' && (this.prev === '' || BEFORE_REGEX.has(this.prev) || this.prevWord === 'return')) {
        this.skipRegex()
      } else if (c === '"' || c === "'") {
        this.scanString(c)
      } else if (c === '`') {
        this.scanTemplate()
      } else if (
        c === '<' &&
        /[A-Za-z>]/.test(text[this.i + 1] ?? '') &&
        (this.prev === '' || BEFORE_JSX.has(this.prev) || JSX_AFTER_WORDS.has(this.prevWord))
      ) {
        this.scanJsxElement()
        this.prev = 'a'
        this.prevWord = ''
      } else if (c === '{') {
        depth++
        this.prev = c
        this.prevWord = ''
        this.i++
      } else if (c === '}') {
        if (untilBrace && depth === 0) {
          this.i++
          this.prev = outerPrev
          this.prevWord = outerWord
          return
        }
        depth--
        this.prev = c
        this.prevWord = ''
        this.i++
      } else if (IDENT.test(c)) {
        const from = this.i
        while (this.i < text.length && IDENT.test(text[this.i])) this.i++
        this.prev = 'a'
        this.prevWord = text.slice(from, this.i)
      } else {
        // `=>` leaves `>` as the previous token, so JSX after an arrow starts correctly
        this.prev = c
        this.prevWord = ''
        this.i++
      }
    }
  }

  skipSpace() {
    while (/\s/.test(this.text[this.i] ?? '')) this.i++
  }

  /** At `<` of an element or fragment: its tag, attributes and children. */
  scanJsxElement() {
    const { text } = this
    this.i++
    while (/[A-Za-z0-9_.:$-]/.test(text[this.i] ?? '')) this.i++
    for (;;) {
      this.skipSpace()
      const c = text[this.i]
      if (c === undefined) return
      if (c === '/' && text[this.i + 1] === '>') {
        this.i += 2
        return
      }
      if (c === '>') {
        this.i++
        break
      }
      if (c === '{') {
        this.i++
        this.scanCode(true)
        continue
      }
      const nameStart = this.i
      while (/[A-Za-z0-9_.:$-]/.test(text[this.i] ?? '')) this.i++
      this.skipSpace()
      if (text[this.i] !== '=') {
        // A character that is no part of an attribute: step over it so the loop always advances
        if (this.i === nameStart) this.i++
        continue
      }
      this.i++
      this.skipSpace()
      const v = text[this.i]
      if (v === '"' || v === "'") this.scanString(v)
      else if (v === '{') {
        this.i++
        this.scanCode(true)
      } else if (v === '<') this.scanJsxElement()
      else this.i++
    }
    this.scanJsxChildren()
  }

  scanJsxChildren() {
    const { text } = this
    for (;;) {
      const from = this.i
      while (this.i < text.length && text[this.i] !== '<' && text[this.i] !== '{') this.i++
      this.check(text.slice(from, this.i), from, this.i, 'JSX text')
      if (this.i >= text.length) return
      if (text[this.i] === '{') {
        this.i++
        this.scanCode(true)
      } else if (text[this.i + 1] === '/') {
        while (this.i < text.length && text[this.i] !== '>') this.i++
        this.i++
        return
      } else {
        this.scanJsxElement()
      }
    }
  }
}

/** The problems in one source file's text, each `line N: ...`; empty when it is clean. */
export function sourceProblems(text) {
  const scanner = new Scanner(text)
  scanner.scanCode(false)
  return scanner.problems
}
