// Bracket helpers for code and LaTeX (fenced/indented code, inline code, inline and display math):
//
//   - pair colors: (), [] and {} are colored by nesting depth, unmatched ones in red
//   - the bracket next to the cursor and its partner are highlighted
//   - double-clicking a bracket selects everything between it and its partner
//
// Brackets inside strings and comments of the code's language are ignored, as are escaped
// braces in LaTeX (\{ \} are literal characters, not grouping).

import { syntaxTree } from '@codemirror/language'
import { RangeSetBuilder, type EditorState } from '@codemirror/state'
import { Decoration, EditorView, ViewPlugin, type DecorationSet, type ViewUpdate } from '@codemirror/view'
import { IterMode, type Tree } from '@lezer/common'
import { fenceLanguage, isLatexFence } from './math'

const PAIRS: Record<string, string> = { '(': ')', '[': ']', '{': '}' }
const CLOSERS = new Set(Object.values(PAIRS))
const COLORS = 3

interface Region {
  kind: 'code' | 'math'
  /** Scanned in order; display math is split into one range per line. */
  ranges: { from: number; to: number }[]
}

export interface BracketInfo {
  pos: number
  char: string
  /** Nesting depth of the pair; -1 when unmatched. */
  depth: number
  /** Position of the matching bracket, or null when unmatched. */
  partner: number | null
}

const regionFrom = (r: Region): number => r.ranges[0].from
const regionTo = (r: Region): number => r.ranges[r.ranges.length - 1].to

/** Code and math regions overlapping [from, to]. */
function regionsIn(state: EditorState, from: number, to: number): Region[] {
  const regions: Region[] = []
  syntaxTree(state).iterate({
    from,
    to,
    mode: IterMode.IgnoreMounts,
    enter: (ref) => {
      switch (ref.name) {
        case 'FencedCode':
        case 'CodeBlock': {
          const text = ref.node.getChild('CodeText')
          // ```latex blocks are math: escaped braces like \{ don't count.
          const kind = ref.name === 'FencedCode' && isLatexFence(fenceLanguage(state, ref.node)) ? 'math' : 'code'
          if (text) regions.push({ kind, ranges: [{ from: text.from, to: text.to }] })
          return false
        }
        case 'InlineCode': {
          const marks = ref.node.getChildren('CodeMark')
          if (marks.length === 2 && marks[1].from > marks[0].to) {
            regions.push({ kind: 'code', ranges: [{ from: marks[0].to, to: marks[1].from }] })
          }
          return false
        }
        case 'InlineMath':
        case 'BlockMath': {
          const parts = ref.node.getChildren('MathContent').map((c) => ({ from: c.from, to: c.to }))
          if (parts.length) regions.push({ kind: 'math', ranges: parts })
          return false
        }
      }
      return undefined
    }
  })
  return regions
}

/** The region containing `pos` (its edges included, so a cursor after the last bracket counts). */
function regionAt(state: EditorState, pos: number): Region | null {
  return regionsIn(state, pos, pos).find((r) => pos >= regionFrom(r) && pos <= regionTo(r)) ?? null
}

/** True for positions inside a string, comment or regexp of the embedded language. */
function inStringOrComment(tree: Tree, pos: number): boolean {
  for (let node: ReturnType<Tree['resolveInner']> | null = tree.resolveInner(pos, 1), i = 0; node && i < 4; node = node.parent, i++) {
    if (/string|comment|regexp|char/i.test(node.name)) return true
    if (node.name === 'Document' || node.name === 'FencedCode') break
  }
  return false
}

function isEscaped(state: EditorState, pos: number): boolean {
  let backslashes = 0
  while (pos - backslashes - 1 >= 0 && state.doc.sliceString(pos - backslashes - 1, pos - backslashes) === '\\') {
    backslashes++
  }
  return backslashes % 2 === 1
}

/** All brackets of a region, paired up with a stack. */
export function scanRegion(state: EditorState, region: Region): BracketInfo[] {
  const tree = syntaxTree(state)
  const out: BracketInfo[] = []
  const stack: BracketInfo[] = []
  for (const { from, to } of region.ranges) {
    const text = state.doc.sliceString(from, to)
    for (let i = 0; i < text.length; i++) {
      const char = text[i]
      const opening = char in PAIRS
      if (!opening && !CLOSERS.has(char)) continue
      const pos = from + i
      if (region.kind === 'math' ? isEscaped(state, pos) : inStringOrComment(tree, pos)) continue
      if (opening) {
        const info: BracketInfo = { pos, char, depth: stack.length, partner: null }
        stack.push(info)
        out.push(info)
        continue
      }
      const top = stack[stack.length - 1]
      if (top && PAIRS[top.char] === char) {
        stack.pop()
        top.partner = pos
        out.push({ pos, char, depth: top.depth, partner: top.pos })
      } else {
        out.push({ pos, char, depth: -1, partner: null })
      }
    }
  }
  for (const open of stack) open.depth = -1 // never closed
  return out
}

/** Brackets of the code or math region at `pos`, scanned on demand. */
export function bracketsAt(state: EditorState, pos: number): BracketInfo[] {
  const region = regionAt(state, pos)
  return region ? scanRegion(state, region) : []
}

/** The bracket right before the cursor, else the one right after it. */
function bracketNextTo(brackets: BracketInfo[], pos: number): BracketInfo | null {
  return brackets.find((b) => b.pos === pos - 1) ?? brackets.find((b) => b.pos === pos) ?? null
}

// ---- Pair colors ---------------------------------------------------------------------------

const depthMarks = Array.from({ length: COLORS }, (_, i) => Decoration.mark({ class: `cm-bracket cm-bracket-${i}` }))
const unmatchedMark = Decoration.mark({ class: 'cm-bracket cm-bracket-unmatched' })

const pairColors = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet

    constructor(view: EditorView) {
      this.decorations = this.build(view)
    }

    update(update: ViewUpdate): void {
      if (
        update.docChanged ||
        update.viewportChanged ||
        syntaxTree(update.state) !== syntaxTree(update.startState)
      ) {
        this.decorations = this.build(update.view)
      }
    }

    build(view: EditorView): DecorationSet {
      const marks: { pos: number; deco: Decoration }[] = []
      for (const { from, to } of view.visibleRanges) {
        for (const region of regionsIn(view.state, from, to)) {
          for (const b of scanRegion(view.state, region)) {
            if (b.pos < from || b.pos >= to) continue
            marks.push({ pos: b.pos, deco: b.partner === null ? unmatchedMark : depthMarks[b.depth % COLORS] })
          }
        }
      }
      marks.sort((a, b) => a.pos - b.pos)
      const builder = new RangeSetBuilder<Decoration>()
      let last = -1
      for (const { pos, deco } of marks) {
        if (pos === last) continue // regions seen from two visible ranges
        builder.add(pos, pos + 1, deco)
        last = pos
      }
      return builder.finish()
    }
  },
  { decorations: (plugin) => plugin.decorations }
)

// ---- Matching bracket next to the cursor ---------------------------------------------------

const matchMark = Decoration.mark({ class: 'cm-bracket-match' })
const noMatchMark = Decoration.mark({ class: 'cm-bracket-nomatch' })

const matchingBracket = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet = Decoration.none

    constructor(view: EditorView) {
      this.decorations = this.build(view.state)
    }

    update(update: ViewUpdate): void {
      if (update.docChanged || update.selectionSet || syntaxTree(update.state) !== syntaxTree(update.startState)) {
        this.decorations = this.build(update.state)
      }
    }

    build(state: EditorState): DecorationSet {
      const sel = state.selection.main
      if (!sel.empty) return Decoration.none
      const bracket = bracketNextTo(bracketsAt(state, sel.head), sel.head)
      if (!bracket) return Decoration.none
      if (bracket.partner === null) return Decoration.set([noMatchMark.range(bracket.pos, bracket.pos + 1)])
      const [a, b] = [bracket.pos, bracket.partner].sort((x, y) => x - y)
      return Decoration.set([matchMark.range(a, a + 1), matchMark.range(b, b + 1)])
    }
  },
  { decorations: (plugin) => plugin.decorations }
)

// ---- Double-click selects the bracket's contents --------------------------------------------

const selectInside = EditorView.domEventHandlers({
  mousedown(event, view) {
    if (event.detail !== 2 || event.button !== 0 || event.shiftKey || event.altKey) return false
    const pos = view.posAtCoords({ x: event.clientX, y: event.clientY })
    if (pos == null) return false
    // The click lands on one side of the bracket character; accept either.
    const brackets = bracketsAt(view.state, pos)
    const bracket = brackets.find((b) => b.pos === pos) ?? brackets.find((b) => b.pos === pos - 1)
    if (!bracket || bracket.partner === null) return false
    const from = Math.min(bracket.pos, bracket.partner) + 1
    const to = Math.max(bracket.pos, bracket.partner)
    event.preventDefault()
    view.dispatch({ selection: { anchor: from, head: to }, userEvent: 'select.pointer' })
    return true
  }
})

export const bracketTools = [pairColors, matchingBracket, selectInside]
