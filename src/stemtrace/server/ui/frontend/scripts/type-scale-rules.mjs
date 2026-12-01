// The rules behind `npm run check`'s type-scale guard. Only six font sizes exist
// (meta 11, small 12, body 13, title 15, page 22, figure 26 px, set in src/index.css).
//
// Checked, one line at a time (the fixture in tests/fixtures/type-scale-mutants.json shows each):
// Tailwind size classes; `fontSize` and `font-size` as JSX props, SVG attributes and object keys
// (quoted or not); `font` and `font-size` values in CSS, style objects and canvas strings, in any
// case, in px, rem, em, pt, %, vw/vh, keywords or calc/clamp/min/max; and `--text-*` declarations
// and `var(--text-*)` uses.
// Weights: nothing above 600 (`font-bold`, `font-extrabold`, `font-black`, `font-[650]`,
// `font-[number:700]`, `[font-weight:700]`, `fontWeight`, `font-weight`, a bold anywhere before
// the size in the `font` shorthand, Tailwind's `[font:bold_12px_Inter]` included, a
// `--font-weight-*` theme override, the `wght` axis of `font-variation-settings`). A weight read from a variable (`font-(--w)`,
// `font-(weight:--w)`, `font-[var(--w)]`, `var(--w)`, a JS identifier) is unknown and fails
// unless the line has a comment. `<b>`, `<strong>` and `<th>` render bold by default (Tailwind's
// preflight sets `bolder` on b and strong), so each needs a weight of 600 or less on the same
// tag: a plain `font-*` class (not behind a variant), `th-band` (500), or `fontWeight`; a
// `className` constant is resolved from `const NAME = '...'` in the file or any scanned file.
// The roles are 400, 500 and 600.
// Not covered: other units in the `font` shorthand (dvh, svh, cqi, Q, lh, rlh, cap), a
// declaration split over several lines, and computed keys such as `{ ['fontSize']: 10 }` or
// `style.setProperty(...)`.

export const SCALE_PX = { meta: 11, small: 12, body: 13, title: 15, page: 22, figure: 26 }
const SCALE_SIZES = new Set(Object.values(SCALE_PX))
const SCALE_NAMES = Object.keys(SCALE_PX)

const KEYWORDS =
  /^(xx-small|x-small|small|smaller|medium|large|larger|x-large|xx-large|xxx-large|math)$/
const SYSTEM_FONTS = /^(caption|icon|menu|message-box|small-caption|status-bar)$/
const SIZE_TOKEN = /^(\d*\.?\d+)(px|rem|em|pt|pc|cm|mm|in|%|vw|vh|vmin|vmax|ch|ex)?$/
const MATH = /\b(calc|clamp|min|max)\(/

/** Lower-cased value without quotes, trailing `;` or `,`, and a self-closing `/`. */
function norm(value) {
  return value
    .replace(/['"`]/g, '')
    .trim()
    .replace(/[;,]+$/, '')
    .replace(/\/$/, '')
    .trim()
    .toLowerCase()
}

/** True when a CSS length is exactly one of the six pixel sizes. */
function isScalePx(value) {
  const match = SIZE_TOKEN.exec(value)
  return Boolean(match) && (match[2] === 'px' || match[2] === undefined) && SCALE_SIZES.has(Number(match[1]))
}

/** True when a `font-size` value is a scale size, a scale variable or `inherit`. */
function isAllowedFontSize(value) {
  const v = value.replace(/\s*!important$/, '')
  if (v === 'inherit' || isScalePx(v)) return true
  const variable = /^var\(--text-([a-z]+)\)$/.exec(v)
  return Boolean(variable) && SCALE_NAMES.includes(variable[1])
}

/** Size of a `font` shorthand value, or null when it has none (such as `inherit`). */
function shorthandSize(value) {
  if (MATH.test(value)) return value
  for (const token of value.split(/\s+/)) {
    const size = token.split('/')[0]
    if (KEYWORDS.test(size) || SYSTEM_FONTS.test(size)) return size
    const match = SIZE_TOKEN.exec(size)
    // A bare number is a font weight; a size always has a unit
    if ((match && match[2]) || /^var\(--text-/.test(size)) return size
  }
  return null
}

const COLOUR_ARBITRARY = /^(color:|#|rgb|hsl|oklch|oklab|color-mix|var\(--(?!text))/

/** `heavy` for bold, bolder and above 600; `ok` for 600 or less; `unknown` for the rest. */
function weightVerdict(value) {
  const v = norm(value)
    .replace(/\s*!important$/, '')
    .replace(/\]$/, '')
    .replace(/^(number|weight):/, '')
  if (/^(bold|bolder)$/.test(v)) return 'heavy'
  if (/^\d+(\.\d+)?$/.test(v)) return Number(v) > 600 ? 'heavy' : 'ok'
  if (/^(normal|lighter|inherit|initial|unset|revert|revert-layer)$/.test(v)) return 'ok'
  return 'unknown'
}

const HAS_COMMENT = /\/\*|\/\/|\{\/\*/

/** Weight tokens before the size of a `font` shorthand value (style, variant, weight, stretch). */
function shorthandWeights(value) {
  const out = []
  for (const token of value.split(/\s+/)) {
    const first = token.split('/')[0]
    if (SIZE_TOKEN.exec(first)?.[2] || KEYWORDS.test(first) || SYSTEM_FONTS.test(first)) break
    if (/^var\(--text-/.test(first)) break
    out.push(first)
  }
  return out.filter((t) => weightVerdict(t) !== 'unknown' || /^var\(/.test(t))
}

const CLASS_WEIGHT_OK =
  /(?<![\w:-])font-(?:thin|extralight|light|normal|medium|semibold)(?![\w-])|(?<![\w:-])th-band(?![\w-])/
const CLASS_WEIGHT_ARBITRARY = /(?<![\w:-])font-\[(?:number:|weight:)?(\d+(?:\.\d+)?)\]/g
const PROP_WEIGHT = /(?:fontWeight|font-weight)['"]?\s*[=:]\s*\{?\s*['"]?([\w.-]+)/

/** The text of the JSX or HTML tag that starts at `start` (a `<`), through its closing `>`. */
function tagAt(text, start) {
  let depth = 0
  let quote = ''
  for (let i = start; i < text.length; i++) {
    const c = text[i]
    if (quote) {
      if (c === quote && text[i - 1] !== '\\') quote = ''
    } else if (c === "'" || c === '"' || c === '`') quote = c
    else if (c === '{') depth++
    else if (c === '}') depth--
    else if (c === '>' && depth <= 0) return text.slice(start, i + 1)
  }
  return text.slice(start)
}

/** `const NAME = '...'` strings of a source text, for resolving `className={NAME}`. */
export function stringConstants(text) {
  const out = {}
  for (const m of text.matchAll(
    /(?:^|\n)\s*(?:export\s+)?const\s+([A-Za-z_]\w*)\s*=\s*(['"`])((?:(?!\2).)*)\2/g,
  )) {
    out[m[1]] = m[3]
  }
  return out
}

/** True when a tag's own classes or props set a weight of 600 or less. */
function tagHasLightWeight(tag, constants) {
  let resolved = tag
  for (const id of new Set(tag.match(/\b[A-Za-z_]\w*\b/g) ?? [])) {
    if (constants[id]) resolved += ` ${constants[id]}`
  }
  if (CLASS_WEIGHT_OK.test(resolved)) return true
  for (const m of resolved.matchAll(CLASS_WEIGHT_ARBITRARY)) {
    if (Number(m[1]) <= 600) return true
  }
  const prop = PROP_WEIGHT.exec(resolved)
  if (!prop || weightVerdict(prop[1]) !== 'ok') return false
  return !/^\d/.test(prop[1]) || Number(prop[1]) <= 600
}

/** A `font` shorthand's value; inside a Tailwind `[font:...]` class it ends at `]` and `_` is a space. */
function shorthandValue(line, match) {
  if (line[match.index - 1] !== '[') return match[1]
  return match[1].split(']')[0].replace(/_/g, ' ')
}

/** A `font-[...]` value Tailwind compiles to a font family, not a weight. */
const FAMILY_ARBITRARY = /^(family-name:|['"]|(?!(?:number|weight):)[a-z][\w-]*$)/i

/** One line of source: the offending snippets, each with what is wrong. */
export function lineProblems(line) {
  const found = []

  // Tailwind: removed default names
  for (const m of line.matchAll(/(?<![\w-])text-(?:xs|sm|base|lg|xl|[2-9]xl)(?![\w-])/g)) {
    found.push([m[0], 'a Tailwind size outside the scale'])
  }
  // Tailwind: `text-[...]` that is not a colour, and `text-(length:...)`
  for (const m of line.matchAll(/(?<![\w-])text-\[((?:[^\][]|\[[^\]]*\])*)\]/g)) {
    if (!COLOUR_ARBITRARY.test(m[1])) found.push([m[0], 'an arbitrary text size'])
  }
  for (const m of line.matchAll(/(?<![\w-])text-\((?:length:)[^)]*\)/g)) {
    found.push([m[0], 'an arbitrary text size'])
  }

  // JS and JSX: fontSize as a prop or key, quoted or not
  for (const m of line.matchAll(/(?<![\w-])['"]?fontSize['"]?\s*[=:]\s*\{?\s*([^,}>]*)/gi)) {
    if (!isScalePx(norm(m[1]))) found.push([m[0].trim(), 'a fontSize off the scale'])
  }

  // CSS, style objects and SVG attributes: font-size
  for (const m of line.matchAll(/(?<![\w-])['"]?font-size['"]?\s*[:=]\s*\{?\s*([^;}\n,>]+)/gi)) {
    if (!isAllowedFontSize(norm(m[1]))) found.push([m[0].trim(), 'a font-size off the scale'])
  }

  // The font shorthand (CSS, style objects) and canvas `.font =`
  for (const m of line.matchAll(/(?<![\w-])['"]?font['"]?\s*[:=]\s*([^;}\n]+)/gi)) {
    const size = shorthandSize(norm(shorthandValue(line, m)))
    if (size !== null && !isAllowedFontSize(size)) {
      found.push([m[0].trim(), 'a font shorthand size off the scale'])
    }
  }

  // Weights: Tailwind classes (with variants too), and JS, CSS and SVG properties
  const comment = HAS_COMMENT.test(line)
  for (const m of line.matchAll(/(?<![\w-])font-(?:bold|extrabold|black)(?![\w-])/g)) {
    found.push([m[0], 'a font weight above 600'])
  }
  for (const m of line.matchAll(/(?<![\w-])font-\[((?:number:|weight:)?[^\]]*)\]/g)) {
    const verdict = weightVerdict(m[1])
    if (verdict === 'unknown' && FAMILY_ARBITRARY.test(m[1])) continue
    if (verdict === 'heavy' || (verdict === 'unknown' && !comment)) {
      found.push([m[0], 'a font weight above 600, or from a variable'])
    }
  }
  for (const m of line.matchAll(/(?<![\w-])font-\((?:weight:)?--[\w-]+\)/g)) {
    if (!comment) found.push([m[0], 'a font weight from a variable'])
  }
  for (const m of line.matchAll(/\[font-weight:([^\]]*)\]/g)) {
    const verdict = weightVerdict(m[1])
    if (verdict === 'heavy' || (verdict === 'unknown' && !comment)) {
      found.push([m[0], 'a font weight above 600, or from a variable'])
    }
  }
  for (const m of line.matchAll(
    /(?<![\w-[])['"]?(?:fontWeight|font-weight)['"]?\s*[=:]\s*\{?\s*([^;,}>\]\n]*)/gi,
  )) {
    const verdict = weightVerdict(m[1])
    if (verdict === 'heavy' || (verdict === 'unknown' && !comment)) {
      found.push([m[0].trim(), 'a font weight above 600, or from a variable'])
    }
  }
  // The font shorthand: a bold anywhere before the size
  for (const m of line.matchAll(/(?<![\w-])['"]?font['"]?\s*[:=]\s*([^;}\n]+)/gi)) {
    const weights = shorthandWeights(norm(shorthandValue(line, m)))
    if (weights.some((t) => weightVerdict(t) === 'heavy' || (/^var\(/.test(t) && !comment))) {
      found.push([m[0].trim(), 'a font shorthand weight above 600'])
    }
  }

  // Theme overrides: `--font-weight-semibold: 700` reweights every `font-semibold`
  for (const m of line.matchAll(/--font-weight-[\w-]+['"]?\s*:\s*([^;}\n]+)/g)) {
    const verdict = weightVerdict(m[1])
    if (verdict === 'heavy' || (verdict === 'unknown' && !comment)) {
      found.push([m[0].trim(), 'a theme font weight above 600, or from a variable'])
    }
  }
  // The variable font's `wght` axis (Inter is loaded as a variable font)
  for (const m of line.matchAll(
    /(?:font-variation-settings|fontVariationSettings)['"]?\s*[:=]\s*\{?\s*([^;}\]\n]+)/gi,
  )) {
    const axis = /wght['"]?[\s_,]*([\w.()-]+)/i.exec(m[1].replace(/_/g, ' '))
    if (!axis) continue
    const verdict = weightVerdict(axis[1])
    if (verdict === 'heavy' || (verdict === 'unknown' && !comment)) {
      found.push([m[0].trim(), 'a wght axis above 600, or from a variable'])
    }
  }

  // --text-* declarations: only the six steps, each at its own pixel size
  for (const m of line.matchAll(/(?<![\w-])--text-([\w*-]+?)(--[\w-]+)?['"]?\s*:\s*([^;}\n]+)/gi)) {
    const [, name, suffix, value] = m
    const ok =
      name === '*'
        ? norm(value) === 'initial'
        : SCALE_NAMES.includes(name) &&
          (suffix ? suffix === '--line-height' : norm(value) === `${SCALE_PX[name]}px`)
    if (!ok) found.push([m[0].trim(), 'a --text-* declaration off the scale'])
  }
  // Any var(--text-*) that is not one of the six steps
  for (const m of line.matchAll(/var\(--text-([a-z0-9]+)(--[\w-]+)?\)/gi)) {
    if (!SCALE_NAMES.includes(m[1])) found.push([m[0], 'a text size variable off the scale'])
  }
  return found
}

/** Problems in a source text as `line N: what: snippet` strings. */
export function sourceProblems(text, shared = {}) {
  const constants = { ...shared, ...stringConstants(text) }
  const problems = text
    .split('\n')
    .flatMap((line, index) =>
      lineProblems(line).map(([snippet, what]) => [index + 1, `${what}: ${snippet}`]),
    )
  // Tags that are bold unless a weight sits on the same tag (it may span lines)
  for (const m of text.matchAll(/<(b|strong|th)(?=[\s/>])/g)) {
    const tag = tagAt(text, m.index)
    if (!tagHasLightWeight(tag, constants)) {
      const line = text.slice(0, m.index).split('\n').length
      problems.push([line, `<${m[1]}> without a weight of 600 or less (bold by default): ${tag.split('\n')[0].trim()}`])
    }
  }
  return problems
    .sort((a, b) => a[0] - b[0])
    .map(([line, what]) => `line ${line}: ${what}`)
}
