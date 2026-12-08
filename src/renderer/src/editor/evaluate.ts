// "Evaluate" in the context menu: shown when the selection lies inside math ($…$, $$…$$ or a
// ```latex block); computes the selected LaTeX with latexEval.

import { syntaxTree } from '@codemirror/language'
import type { EditorState } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import type { SyntaxNode } from '@lezer/common'
import { noteContext } from './context'
import { evaluateLatex, formatNumber, lastSide, MathError } from './latexEval'
import { fenceLanguage, isLatexFence } from './math'

function mathNodeAt(state: EditorState, pos: number): SyntaxNode | null {
  for (let node: SyntaxNode | null = syntaxTree(state).resolveInner(pos, 1); node; node = node.parent) {
    if (node.name === 'InlineMath' || node.name === 'BlockMath') return node
    if (node.name === 'FencedCode') return isLatexFence(fenceLanguage(state, node)) ? node : null
  }
  return null
}

/** The selected LaTeX when the whole selection lies inside one math element, else null. */
export function selectedMath(state: EditorState): string | null {
  const { from, to } = state.selection.main
  if (from === to) return null
  const node = mathNodeAt(state, from)
  if (!node || to > node.to) return null
  let tex = state.sliceDoc(from, to)
  const quoted = (() => {
    for (let n: SyntaxNode | null = node.parent; n; n = n.parent) if (n.name === 'Blockquote') return true
    return false
  })()
  if (quoted) tex = tex.replace(/^[ \t]*(>[ \t]?)+/gm, '')
  // A selection that takes in the delimiters or fences still means the math inside.
  tex = tex
    .split('\n')
    .filter((line) => !/^\s*(`{3,}|~{3,})/.test(line))
    .join('\n')
    .trim()
    .replace(/^\$+|\$+$/g, '')
  return tex.trim() ? tex : null
}

export type Evaluation =
  | { ok: true; tex: string; value: string; exact: boolean }
  | { ok: false; tex: string; error: string }

function evaluate(tex: string): Evaluation {
  try {
    const { text, exact } = formatNumber(evaluateLatex(tex))
    return { ok: true, tex, value: text, exact }
  } catch (err) {
    const error = err instanceof MathError ? err.message : 'this expression can\'t be evaluated'
    return { ok: false, tex, error }
  }
}

export function evaluateSelection(state: EditorState): Evaluation | null {
  const tex = selectedMath(state)
  if (tex === null) return null
  const result = evaluate(tex)
  if (result.ok) return result
  // A whole equation selected ("E = \frac{1}{2} \cdot 3^2"): evaluate its right-hand side.
  const side = lastSide(tex)
  if (side !== null && side !== tex) {
    const rhs = evaluate(side)
    if (rhs.ok) return rhs
  }
  return result
}

/** Tells the main process to add "Evaluate" to the coming context menu. */
export const evaluateContextMenu = EditorView.domEventHandlers({
  contextmenu(_event, view) {
    if (selectedMath(view.state) !== null) view.state.facet(noteContext).markMathContextMenu()
    return false
  }
})
