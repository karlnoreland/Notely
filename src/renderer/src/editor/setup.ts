import { acceptCompletion } from '@codemirror/autocomplete'
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands'
import { markdown, markdownLanguage } from '@codemirror/lang-markdown'
import { LanguageDescription, syntaxHighlighting, type Language } from '@codemirror/language'
import { languages } from '@codemirror/language-data'
import { search, searchKeymap } from '@codemirror/search'
import { Annotation, Compartment, EditorState } from '@codemirror/state'
import { drawSelection, dropCursor, EditorView, keymap, type ViewUpdate } from '@codemirror/view'
import { bracketTools } from './brackets'
import { completions } from './completion'
import { noteContext, type NoteContext } from './context'
import { evaluateContextMenu } from './evaluate'
import { linkClickHandler } from './links'
import { livePreview } from './livePreview'
import { isLatexFence, latex, mathExtension } from './math'
import { imagePaste } from './paste'
import { notelyHighlight, notelyTheme } from './theme'

/**
 * Marks transactions that come from outside this editor — content loaded from disk, or edits
 * mirrored from another tab showing the same note — so they don't trigger a save or a mirror.
 */
export const externalChange = Annotation.define<boolean>()

const previewMode = new Compartment()

/** ```latex blocks hold math, so they get the same math-mode highlighting as $$…$$. */
const codeLanguages = (info: string): Language | LanguageDescription | null =>
  isLatexFence(info) ? latex : LanguageDescription.matchLanguageName(languages, info, true)

// Ctrl/Cmd+I (italic) and Ctrl/Cmd+L (task) belong to the app menu, not CodeMirror's defaults.
const MENU_KEYS = new Set(['Mod-i', 'Mod-l'])
const editorKeymap = defaultKeymap.filter((binding) => !binding.key || !MENU_KEYS.has(binding.key))

export interface EditorOptions {
  context: NoteContext
  livePreview: boolean
  onChange: (update: ViewUpdate) => void
}

export function createEditorState(doc: string, options: EditorOptions): EditorState {
  return EditorState.create({
    doc,
    extensions: [
      history(),
      drawSelection(),
      dropCursor(),
      EditorView.lineWrapping,
      markdown({ base: markdownLanguage, codeLanguages, extensions: [mathExtension] }),
      syntaxHighlighting(notelyHighlight),
      search({ top: true }),
      completions,
      bracketTools,
      evaluateContextMenu,
      // Tab accepts a suggestion when the popup is open, otherwise indents.
      keymap.of([{ key: 'Tab', run: acceptCompletion }, ...searchKeymap, ...historyKeymap, ...editorKeymap, indentWithTab]),
      // CodeMirror turns the browser spellchecker off by default; Notely relies on it.
      EditorView.contentAttributes.of({ spellcheck: 'true', autocorrect: 'on', autocapitalize: 'sentences' }),
      noteContext.of(options.context),
      linkClickHandler,
      imagePaste,
      previewMode.of(options.livePreview ? livePreview : []),
      notelyTheme,
      EditorView.updateListener.of((update) => {
        if (update.docChanged && !update.transactions.some((tr) => tr.annotation(externalChange))) {
          options.onChange(update)
        }
      })
    ]
  })
}

export function setLivePreview(view: EditorView, enabled: boolean): void {
  view.dispatch({ effects: previewMode.reconfigure(enabled ? livePreview : []) })
}
