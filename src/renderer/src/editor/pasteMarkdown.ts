// "Paste as Markdown": converts rich clipboard content (web pages, documents, emails) to
// Markdown with Turndown, plus rules for what Notely supports beyond plain Markdown —
// tables, task lists, strikethrough, code-block languages and math.

import TurndownService from 'turndown'
import { serializeTable, type Align, type TableModel } from './table'

const isElement = (node: Node): node is HTMLElement => node.nodeType === 1
const styleOf = (node: HTMLElement): string => (node.getAttribute('style') ?? '').toLowerCase()

/** TeX source of KaTeX or MathJax output, from its <annotation> or alttext. */
function texSource(node: HTMLElement): string {
  for (const annotation of Array.from(node.getElementsByTagName('annotation'))) {
    if (annotation.getAttribute('encoding') === 'application/x-tex') return annotation.textContent ?? ''
  }
  return node.getAttribute('alttext') ?? ''
}

function isDisplayMath(node: HTMLElement): boolean {
  if (node.getAttribute('display') === 'block') return true
  for (let el: HTMLElement | null = node; el; el = el.parentElement) {
    if (/\bkatex-display\b|\bMathJax_Display\b/.test(el.getAttribute('class') ?? '')) return true
  }
  return false
}

/** Converts a cell's HTML to one line of Markdown that is safe inside a table. */
function cellMarkdown(service: TurndownService, cell: HTMLElement): string {
  return service
    .turndown(cell.innerHTML)
    .replace(/\s*\n+\s*/g, ' ')
    .replace(/(?<!\\)\|/g, '\\|')
    .trim()
}

function cellAlign(cell: HTMLElement): Align {
  const value = (cell.getAttribute('align') ?? /text-align:\s*(\w+)/.exec(styleOf(cell))?.[1] ?? '').toLowerCase()
  return value === 'center' || value === 'right' || value === 'left' ? value : null
}

function tableMarkdown(service: TurndownService, table: HTMLElement): string {
  // Rows of this table only (not of tables nested inside its cells).
  const rows = Array.from(table.getElementsByTagName('tr')).filter((tr) => {
    let el = tr.parentElement
    while (el && el.nodeName !== 'TABLE') el = el.parentElement
    return el === table
  })
  const cells = rows.map((tr) =>
    Array.from(tr.childNodes).filter((n): n is HTMLElement => isElement(n) && (n.nodeName === 'TD' || n.nodeName === 'TH'))
  )
  const nonEmpty = cells.filter((r) => r.length)
  if (!nonEmpty.length) return ''
  const width = Math.max(...nonEmpty.map((r) => r.length))
  const fit = (r: string[]): string[] => [...r, ...Array<string>(width - r.length).fill('')]
  // GFM tables need a header row; the first row is used even when the HTML has no <th>.
  const [head, ...body] = nonEmpty
  const model: TableModel = {
    header: fit(head.map((c) => cellMarkdown(service, c))),
    align: fit(head.map(cellAlign) as string[]).map((a) => (a || null) as Align),
    rows: body.map((r) => fit(r.map((c) => cellMarkdown(service, c))))
  }
  return `\n\n${serializeTable(model)}\n\n`
}

let service: TurndownService | null = null

function createService(): TurndownService {
  const td = new TurndownService({
    headingStyle: 'atx',
    hr: '---',
    bulletListMarker: '-',
    codeBlockStyle: 'fenced',
    fence: '```',
    emDelimiter: '*',
    strongDelimiter: '**',
    linkStyle: 'inlined'
  })
  td.remove(['script', 'style', 'noscript', 'meta', 'link', 'title', 'head', 'template'])

  td.addRule('math', {
    filter: (node) =>
      (node.nodeName === 'SPAN' && /\bkatex\b/.test(node.getAttribute('class') ?? '')) || node.nodeName === 'MATH',
    replacement: (content, node) => {
      const tex = texSource(node as HTMLElement).trim()
      if (!tex) return content
      return isDisplayMath(node as HTMLElement) ? `\n\n$$\n${tex}\n$$\n\n` : `$${tex}$`
    }
  })

  td.addRule('table', {
    filter: 'table',
    replacement: (_content, node) => tableMarkdown(td, node as HTMLElement)
  })

  td.addRule('strikethrough', {
    filter: ['del', 's', 'strike'] as TurndownService.Filter,
    replacement: (content) => (content.trim() ? `~~${content}~~` : content)
  })

  td.addRule('taskCheckbox', {
    filter: (node) =>
      node.nodeName === 'INPUT' && node.getAttribute('type') === 'checkbox' && !!node.closest?.('li'),
    replacement: (_content, node) => ((node as HTMLInputElement).hasAttribute('checked') ? '[x] ' : '[ ] ')
  })

  td.addRule('fencedCodeWithLanguage', {
    filter: (node) => node.nodeName === 'PRE',
    replacement: (_content, node) => {
      const pre = node as HTMLElement
      const code = pre.getElementsByTagName('code')[0] ?? pre
      const classes = `${code.getAttribute('class') ?? ''} ${pre.getAttribute('class') ?? ''}`
      const lang = /(?:language|lang|highlight-source)-([\w+#.-]+)/.exec(classes)?.[1] ?? ''
      const text = (code.textContent ?? '').replace(/\n$/, '')
      const longestRun = Math.max(0, ...(text.match(/`+/g) ?? []).map((run) => run.length))
      const fence = '`'.repeat(Math.max(3, longestRun + 1))
      return `\n\n${fence}${lang}\n${text}\n${fence}\n\n`
    }
  })

  // Google Docs wraps everything in <b style="font-weight:normal"> and marks real formatting
  // with inline styles on spans.
  td.addRule('notReallyBold', {
    filter: (node) => node.nodeName === 'B' && /font-weight:\s*(normal|400)/.test(styleOf(node)),
    replacement: (content) => content
  })
  td.addRule('styledSpan', {
    filter: (node) =>
      node.nodeName === 'SPAN' && /font-weight:\s*(bold|[6-9]00)|font-style:\s*italic/.test(styleOf(node)),
    replacement: (content, node) => {
      if (!content.trim()) return content
      const style = styleOf(node as HTMLElement)
      let out = content.trim()
      if (/font-style:\s*italic/.test(style)) out = `*${out}*`
      if (/font-weight:\s*(bold|[6-9]00)/.test(style)) out = `**${out}**`
      // Keep the whitespace that surrounded the styled text.
      return `${/^\s/.test(content) ? ' ' : ''}${out}${/\s$/.test(content) ? ' ' : ''}`
    }
  })

  // Embedded (data:) or local images would put megabytes of base64 or dead paths in the note.
  td.addRule('remoteImagesOnly', {
    filter: (node) => node.nodeName === 'IMG' && !/^https?:/i.test(node.getAttribute('src') ?? ''),
    replacement: (_content, node) => {
      const alt = (node as HTMLElement).getAttribute('alt')
      return alt ? alt : ''
    }
  })

  return td
}

/** Converts clipboard HTML to Markdown. */
export function htmlToMarkdown(html: string): string {
  service ??= createService()
  return service
    .turndown(html)
    .replace(/[ \t]+$/gm, (spaces) => (spaces === '  ' ? spaces : '')) // keep hard breaks only
    // Turndown writes "-   item"; use the usual "- item" (nested lists keep their indentation).
    .replace(/^(\s*)([-*+]|\d+\.) {2,}/gm, '$1$2 ')
    .replace(/^(\s*[-*+] \[[ x]\]) {2,}/gm, '$1 ')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}
