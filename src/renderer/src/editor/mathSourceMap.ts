// Maps a click on rendered KaTeX back to the LaTeX source position that produced the glyph.
//
// KaTeX keeps no link from its HTML to the source, but its parser records each atom's source
// range. So the math is rendered a second time, off-screen, as a "probe" in which every atom
// (letter, digit, symbol, operator) is wrapped in \textcolor with a color that encodes its
// index. Color doesn't change which glyphs KaTeX emits or their order, so the probe's glyphs
// line up one-to-one with the visible ones, and the clicked glyph's partner in the probe tells
// us its atom. Operators like \sum go through \mathop so their limits stay above/below, which
// keeps the glyph order the same.

import katex from 'katex'
import { wrapLineBreaks } from './widgets'

interface Loc {
  start: number
  end: number
  lexer?: { input: string }
}
interface Atom {
  start: number
  end: number
  /** An operator (\sum, \int, \lim, \sin): wrapped with \mathop, not braces. */
  op: boolean
  limits: boolean
}

const parse = (katex as unknown as { __parse: (tex: string, settings: object) => unknown[] }).__parse
const LEAVES = new Set(['mathord', 'textord', 'atom'])
// Marker colors start high so they can't collide with colors people actually write.
const MARK_BASE = 0xa00000

/** Source ranges of all atoms, in source order, skipping anything produced by a macro. */
function collectAtoms(nodes: unknown[], input: string): Atom[] {
  const atoms: Atom[] = []
  // End of the last atom visited. The tree is walked roughly in source order (an operator
  // comes before its limits), so an operator's name is searched for from here.
  let cursor = 0
  const visit = (value: unknown): void => {
    if (Array.isArray(value)) {
      for (const v of value) visit(v)
      return
    }
    if (!value || typeof value !== 'object') return
    const node = value as Record<string, unknown> & { type?: string; loc?: Loc }
    const loc = node.loc
    const fromSource = !!loc && loc.lexer?.input === input && loc.end > loc.start
    if (node.type && LEAVES.has(node.type)) {
      if (fromSource) {
        atoms.push({ start: loc!.start, end: loc!.end, op: false, limits: false })
        cursor = Math.max(cursor, loc!.end)
      }
      return
    }
    if (node.type === 'op' && !node.body) {
      // Operators (\sum, \int, \sin…) carry no source location; find their command by name.
      const name = typeof node.name === 'string' ? node.name : ''
      const at = name ? findCommand(input, name, cursor) : -1
      if (at >= 0) {
        atoms.push({ start: at, end: at + name.length, op: true, limits: node.limits === true })
        cursor = at + name.length
      }
      return
    }
    for (const [key, child] of Object.entries(node)) if (key !== 'loc') visit(child)
  }
  visit(nodes)
  atoms.sort((a, b) => a.start - b.start)
  // A token reused by a macro can show up twice; keep ranges disjoint so rewriting is safe.
  return atoms.filter((a, i) => i === 0 || a.start >= atoms[i - 1].end)
}

/** Position of `\name` in `input` at or after `from`, not followed by another letter; or -1. */
function findCommand(input: string, name: string, from: number): number {
  for (let at = input.indexOf(name, from); at >= 0; at = input.indexOf(name, at + 1)) {
    if (!/[a-zA-Z]/.test(input[at + name.length] ?? '')) return at
  }
  return -1
}

function probeSource(input: string, atoms: Atom[]): string {
  let out = input
  for (let i = atoms.length - 1; i >= 0; i--) {
    const { start, end, op, limits } = atoms[i]
    const color = `#${(MARK_BASE + i).toString(16)}`
    const text = input.slice(start, end)
    const wrapped = op
      ? `\\mathop{\\textcolor{${color}}{${text}}}${limits ? '\\limits' : '\\nolimits'}`
      : `{\\textcolor{${color}}{${text}}}`
    out = out.slice(0, start) + wrapped + out.slice(end)
  }
  return out
}

interface Glyph {
  ch: string
  node: Text
  offset: number
}

/** Every character of the rendered math (not the hidden MathML copy), in DOM order. */
function glyphs(root: ParentNode): Glyph[] {
  const html = root.querySelector('.katex-html')
  if (!html) return []
  const out: Glyph[] = []
  const walker = document.createTreeWalker(html, NodeFilter.SHOW_TEXT)
  for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
    const text = node.data
    // Skip whitespace and the zero-width spaces KaTeX uses as struts.
    for (let i = 0; i < text.length; i++) if (!/[\s​]/.test(text[i])) out.push({ ch: text[i], node, offset: i })
  }
  return out
}

/** Clicks farther than this from every glyph count as a click on empty space. */
const MAX_DISTANCE = 24

/**
 * The glyph under (x, y), else the nearest one, and whether the point is on its right half.
 * Measured from glyph boxes rather than with caretRangeFromPoint, which misses text inside
 * KaTeX's stacked layouts (limits, scripts, fractions, roots).
 */
function glyphAtPoint(list: Glyph[], x: number, y: number): { index: number; after: boolean } | null {
  const range = document.createRange()
  let best = -1
  let bestDistance = MAX_DISTANCE * MAX_DISTANCE
  let after = false
  list.forEach((g, i) => {
    range.setStart(g.node, g.offset)
    range.setEnd(g.node, g.offset + 1)
    const r = range.getBoundingClientRect()
    if (!r.width && !r.height) return
    const dx = x < r.left ? r.left - x : x > r.right ? x - r.right : 0
    const dy = y < r.top ? r.top - y : y > r.bottom ? y - r.bottom : 0
    const distance = dx * dx + dy * dy
    // "<=": among overlapping boxes, the one drawn last (on top) wins.
    if (distance <= bestDistance) {
      best = i
      bestDistance = distance
      after = x > (r.left + r.right) / 2
    }
  })
  return best < 0 ? null : { index: best, after }
}

/** The atom index a probe glyph was colored with, or -1. */
function markOf(node: Text, root: Element): number {
  for (let el = node.parentElement; el && el !== root; el = el.parentElement) {
    const match = /color:\s*#([0-9a-f]{6})/i.exec(el.getAttribute('style') ?? '')
    if (match) return parseInt(match[1], 16) - MARK_BASE
  }
  return -1
}

/** For each visible glyph, the index of the probe glyph it corresponds to (or -1). */
function align(visible: Glyph[], probe: Glyph[]): number[] {
  const map = new Array<number>(visible.length).fill(-1)
  let j = 0
  for (let i = 0; i < visible.length && j < probe.length; i++) {
    if (visible[i].ch === probe[j].ch) {
      map[i] = j++
      continue
    }
    // Out of step (shouldn't happen, but KaTeX may merge or split glyphs): resync nearby.
    for (let k = j + 1; k < Math.min(probe.length, j + 8); k++) {
      if (probe[k].ch === visible[i].ch) {
        map[i] = k
        j = k + 1
        break
      }
    }
  }
  return map
}

/**
 * The offset in `tex` of the source behind the point (x, y) inside `rendered`, which holds
 * `renderTex(tex, display)`. Clicking the left half of a glyph gives the start of its atom,
 * the right half its end. Null when the click didn't land on a glyph or the math won't parse.
 */
export function texOffsetAtPoint(tex: string, display: boolean, rendered: HTMLElement, x: number, y: number): number | null {
  const visible = glyphs(rendered)
  const hit = glyphAtPoint(visible, x, y)
  if (!hit) return null
  const { index: clicked, after } = hit

  const input = display ? wrapLineBreaks(tex) : tex
  const shift = input === tex ? 0 : input.indexOf(tex) // past an added \begin{gathered}
  let atoms: Atom[]
  try {
    atoms = collectAtoms(parse(input, { displayMode: display, strict: 'ignore' }), input)
  } catch {
    return null
  }
  if (!atoms.length) return null

  const probeEl = document.createElement('div')
  probeEl.innerHTML = katex.renderToString(probeSource(input, atoms), {
    displayMode: display,
    throwOnError: false,
    strict: 'ignore'
  })
  const probe = glyphs(probeEl)
  const marks = probe.map((g) => markOf(g.node, probeEl))
  const map = align(visible, probe)

  const atomOf = (i: number): number => {
    const p = i >= 0 && i < map.length ? map[i] : -1
    const mark = p >= 0 ? marks[p] : -1
    return mark >= 0 && mark < atoms.length ? mark : -1
  }
  const pos = sourcePosition(input, shift, shift + tex.length, atoms, atomOf, clicked, after)
  return pos === null ? null : Math.max(0, Math.min(tex.length, pos - shift))
}

/** `from`..`to` is the part of `input` written by the user (inside any added environment). */
function sourcePosition(
  input: string,
  from: number,
  to: number,
  atoms: Atom[],
  atomOf: (glyph: number) => number,
  clicked: number,
  after: boolean
): number | null {
  const atom = atomOf(clicked)
  if (atom >= 0) return after ? atoms[atom].end : atoms[atom].start

  // A glyph with no atom of its own comes from a macro (\ne), a delimiter (\left( \right),
  // a matrix's parentheses) or similar: use the command written between its neighbors.
  let prev = -1
  let next = -1
  for (let i = clicked - 1; i >= 0 && prev < 0; i--) prev = atomOf(i)
  for (let i = clicked + 1; i <= clicked + 500 && next < 0; i++) next = atomOf(i)
  if (prev < 0 || next < 0 || atoms[prev].end <= atoms[next].start) {
    // With no atom before, the glyph opens the math (\left( …): take the first command.
    // Otherwise take the last command before the next atom (or the end).
    const gapFrom = prev >= 0 ? atoms[prev].end : from
    const gapTo = next >= 0 ? atoms[next].start : to
    const commands = [...input.slice(gapFrom, gapTo).matchAll(/\\[a-zA-Z]+/g)]
    const command = prev < 0 ? commands[0] : commands[commands.length - 1]
    if (command) {
      const start = gapFrom + command.index
      return after ? start + command[0].length : start
    }
  }
  if (prev >= 0) return atoms[prev].end
  if (next >= 0) return atoms[next].start
  return null
}
