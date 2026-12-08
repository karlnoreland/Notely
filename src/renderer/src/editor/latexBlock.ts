// ```latex code blocks (also ```math and ```tex) in live preview, like Claude's docs:
//
//   ┌ ⌄ Source                       ⧉ ┐
//   │          rendered math           │   <- block widget replacing the opening fence line
//   ├──────────────────────────────────┤
//   │ LaTeX                            │
//   │ \sum_{i=0}^{n} x_i               │   <- the real source lines, editable at all times
//   └──────────────────────────────────┘   <- closing fence line hidden
//
// The math re-renders on every keystroke. The fences only appear when the cursor is on one of
// them (reached with the arrow keys, or by clicking an empty block); the block then looks like
// any code block, with the rendered math below it. "Source" collapses the source lines.

import { syntaxTree } from '@codemirror/language'
import { MapMode, StateEffect, StateField, type EditorState, type Range } from '@codemirror/state'
import { Decoration, EditorView, WidgetType } from '@codemirror/view'
import type { SyntaxNode } from '@lezer/common'
import { texOffsetAtPoint } from './mathSourceMap'
import { renderTex } from './widgets'

const noSpell = { spellcheck: 'false' }

// ---- Collapsed blocks ------------------------------------------------------------------------

/** Toggles "Source" for the block whose opening fence starts at this position. */
const toggleLatexSource = StateEffect.define<number>()

/** Opening-fence positions of blocks whose source is collapsed. Not saved with the note. */
export const latexCollapsedField = StateField.define<readonly number[]>({
  create: () => [],
  update(value, tr) {
    if (tr.docChanged && value.length) {
      value = value.flatMap((pos) => {
        // Drop the entry when the fence line itself is deleted.
        const mapped = tr.changes.mapPos(pos, 1, MapMode.TrackDel)
        return mapped === null ? [] : [mapped]
      })
    }
    for (const effect of tr.effects) {
      if (!effect.is(toggleLatexSource)) continue
      value = value.includes(effect.value) ? value.filter((p) => p !== effect.value) : [...value, effect.value]
    }
    return value
  }
})

// ---- Structure -------------------------------------------------------------------------------

interface LatexBlock {
  /** Opening and closing fence lines (closing is null while the block is unclosed). */
  open: { from: number; to: number; number: number }
  close: { from: number; to: number; number: number } | null
  /** Source line numbers; lastSrc < firstSrc when the block is empty. */
  firstSrc: number
  lastSrc: number
  tex: string
  /** Width of the container prefix stripped from each source line (0 at top level). */
  column: number
}

function parseBlock(state: EditorState, node: SyntaxNode): LatexBlock {
  const { doc } = state
  const open = doc.lineAt(node.from)
  const marks = node.getChildren('CodeMark')
  const lastMark = marks.length > 1 ? marks[marks.length - 1] : null
  const close = lastMark && doc.lineAt(lastMark.from).number > open.number ? doc.lineAt(lastMark.from) : null
  const firstSrc = open.number + 1
  const lastSrc = close ? close.number - 1 : doc.lineAt(node.to).number
  // Inside a list item or block quote, drop the container's prefix ("> ", indentation).
  const column = node.from - open.from
  const lines: string[] = []
  for (let n = firstSrc; n <= lastSrc; n++) lines.push(doc.line(n).text.slice(column))
  return { open, close, firstSrc, lastSrc, tex: lines.join('\n'), column }
}

// ---- Widgets ---------------------------------------------------------------------------------

const CHEVRON =
  '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>'
const COPY_ICON =
  '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V6a2 2 0 0 1 2-2h9"/></svg>'
const CHECK_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>'

function iconButton(className: string, title: string, html: string): HTMLButtonElement {
  const button = document.createElement('button')
  button.type = 'button'
  button.className = className
  button.title = title
  button.innerHTML = html
  // Keep the cursor where it is: don't let the click reach the editor.
  button.addEventListener('mousedown', (event) => event.preventDefault())
  return button
}

/** The block whose opening fence starts at `pos` (a widget's position), read at click time. */
function blockAt(view: EditorView, pos: number, side: -1 | 1 = 1): LatexBlock | null {
  for (let node: SyntaxNode | null = syntaxTree(view.state).resolve(pos, side); node; node = node.parent) {
    if (node.name === 'FencedCode') return parseBlock(view.state, node)
  }
  return null
}

/**
 * Clicking rendered math puts the cursor at the matching spot in the source: before or after
 * the clicked symbol's LaTeX, depending on which half of it was clicked. Elsewhere (empty
 * space, a fraction line) it goes to the end of the source; an empty block reveals its fences
 * so you can type a first line.
 */
function cursorFromClick(view: EditorView, block: LatexBlock, rendered: HTMLElement, event: MouseEvent): void {
  const { doc } = view.state
  let anchor = block.open.to
  if (block.lastSrc >= block.firstSrc) {
    anchor = doc.line(block.lastSrc).to
    const offset = texOffsetAtPoint(block.tex, true, rendered, event.clientX, event.clientY)
    if (offset !== null) {
      const before = block.tex.slice(0, offset).split('\n')
      const line = doc.line(block.firstSrc + before.length - 1)
      anchor = Math.min(line.to, line.from + block.column + before[before.length - 1].length)
    }
  }
  view.dispatch({ selection: { anchor }, scrollIntoView: true })
  view.focus()
}

/** Header, rendered math and the "LaTeX" label; replaces the opening fence line. */
export class LatexCardWidget extends WidgetType {
  constructor(
    readonly tex: string,
    /** Source lines hidden by "Source". */
    readonly collapsed: boolean,
    /** No visible source lines below, so the widget draws the bottom of the card itself. */
    readonly closed: boolean
  ) {
    super()
  }

  eq(other: LatexCardWidget): boolean {
    return other.tex === this.tex && other.collapsed === this.collapsed && other.closed === this.closed
  }

  /** Typing only changes the math: swap it in place instead of rebuilding the card. */
  updateDOM(dom: HTMLElement, _view: EditorView, from: WidgetType): boolean {
    if (!(from instanceof LatexCardWidget) || from.collapsed !== this.collapsed || from.closed !== this.closed) {
      return false
    }
    const preview = dom.querySelector('.cm-latex-preview')
    if (!preview) return false
    preview.innerHTML = renderTex(this.tex, true)
    return true
  }

  toDOM(view: EditorView): HTMLElement {
    const card = document.createElement('div')
    card.className = 'cm-latex-card'
    if (this.collapsed) card.classList.add('cm-latex-collapsed')
    if (this.closed) card.classList.add('cm-latex-closed')

    const bar = document.createElement('div')
    bar.className = 'cm-latex-bar'
    const toggle = iconButton('cm-latex-toggle', this.collapsed ? 'Show source' : 'Hide source', CHEVRON)
    toggle.append('Source')
    toggle.addEventListener('click', (event) => {
      event.preventDefault()
      view.dispatch({ effects: toggleLatexSource.of(view.posAtDOM(card)) })
    })
    const copy = iconButton('cm-latex-copy', 'Copy LaTeX', COPY_ICON)
    let timer: number | undefined
    copy.addEventListener('click', async (event) => {
      event.preventDefault()
      try {
        await navigator.clipboard.writeText(blockAt(view, view.posAtDOM(card))?.tex ?? this.tex)
        copy.innerHTML = CHECK_ICON
        copy.classList.add('copied')
        copy.title = 'Copied!'
      } catch {
        copy.title = 'Copy failed'
      }
      clearTimeout(timer)
      timer = window.setTimeout(() => {
        copy.innerHTML = COPY_ICON
        copy.classList.remove('copied')
        copy.title = 'Copy LaTeX'
      }, 1500)
    })
    bar.append(toggle, copy)

    const preview = document.createElement('div')
    preview.className = 'cm-latex-preview cm-math-rendered cm-math-display'
    preview.innerHTML = renderTex(this.tex, true)
    // Clicking the math starts editing there (a collapsed block shows its source while the
    // cursor is in it).
    preview.addEventListener('mousedown', (event) => {
      if (event.button !== 0) return
      event.preventDefault()
      const block = blockAt(view, view.posAtDOM(card))
      if (block) cursorFromClick(view, block, preview, event)
    })

    card.append(bar, preview)
    if (!this.collapsed && !this.closed) {
      const label = document.createElement('div')
      label.className = 'cm-latex-label'
      label.textContent = 'LaTeX'
      card.append(label)
    }
    return card
  }

  get estimatedHeight(): number {
    return 120
  }

  ignoreEvent(): boolean {
    return true
  }
}

/** The rendered math under a latex block whose fences are being edited. */
class LatexPreviewWidget extends WidgetType {
  constructor(readonly tex: string) {
    super()
  }

  eq(other: LatexPreviewWidget): boolean {
    return other.tex === this.tex
  }

  updateDOM(dom: HTMLElement): boolean {
    dom.innerHTML = renderTex(this.tex, true)
    return true
  }

  toDOM(view: EditorView): HTMLElement {
    const el = document.createElement('div')
    el.className = 'cm-latex-below cm-math-rendered cm-math-display'
    el.innerHTML = renderTex(this.tex, true)
    el.addEventListener('mousedown', (event) => {
      if (event.button !== 0) return
      event.preventDefault()
      // The widget sits right after the block's last line.
      const block = blockAt(view, view.posAtDOM(el), -1)
      if (block) cursorFromClick(view, block, el, event)
    })
    return el
  }

  get estimatedHeight(): number {
    return 56
  }

  ignoreEvent(): boolean {
    return true
  }
}

// ---- Decorations -----------------------------------------------------------------------------

const lineCache = new Map<string, Decoration>()
function sourceLine(cls: string): Decoration {
  let deco = lineCache.get(cls)
  if (!deco) lineCache.set(cls, (deco = Decoration.line({ class: cls, attributes: noSpell })))
  return deco
}
const hiddenBlock = Decoration.replace({ block: true })

/**
 * Decorates a latex FencedCode block as a card. Returns false when it should look like a plain
 * code block instead (cursor on a fence line, or the block sits in a quote/list item); the
 * caller then adds `latexPreviewBelow` so the math still renders.
 */
export function decorateLatexCard(
  state: EditorState,
  node: SyntaxNode,
  touches: (from: number, to: number) => boolean,
  out: Range<Decoration>[]
): boolean {
  const block = parseBlock(state, node)
  const { open, close, firstSrc, lastSrc } = block
  if (node.from !== open.from || node.parent?.name !== 'Document') return false
  if (touches(open.from, open.to) || (close && touches(close.from, close.to))) return false

  const { doc } = state
  const hasSource = lastSrc >= firstSrc
  const srcFrom = hasSource ? doc.line(firstSrc).from : open.to
  const srcTo = hasSource ? doc.line(lastSrc).to : open.to
  const end = close ? close.to : srcTo
  // Collapsed blocks reopen while the selection is inside their source (e.g. a search match).
  const collapsed = state.field(latexCollapsedField, false)?.includes(open.from) === true && !(hasSource && touches(srcFrom, srcTo))

  if (collapsed) {
    out.push(Decoration.replace({ widget: new LatexCardWidget(block.tex, true, true), block: true }).range(open.from, end))
    return true
  }

  const card = new LatexCardWidget(block.tex, false, !hasSource)
  out.push(Decoration.replace({ widget: card, block: true }).range(open.from, open.to))
  for (let n = firstSrc; n <= lastSrc; n++) {
    out.push(sourceLine(n === lastSrc ? 'cm-latex-line cm-latex-end' : 'cm-latex-line').range(doc.line(n).from))
  }
  if (close) out.push(hiddenBlock.range(close.from, close.to))
  return true
}

/** Rendered math below a latex block shown as plain code. */
export function latexPreviewBelow(state: EditorState, node: SyntaxNode): Range<Decoration> {
  const widget = new LatexPreviewWidget(parseBlock(state, node).tex)
  return Decoration.widget({ widget, block: true, side: 1 }).range(state.doc.lineAt(node.to).to)
}
