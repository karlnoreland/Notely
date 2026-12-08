// A small calculator for LaTeX math, behind "Evaluate" in the editor's context menu.
//
// Supports numbers, + − · × ÷ / and implicit multiplication (2\pi, 3(4+1)), powers, \frac,
// \sqrt[n]{}, \binom, factorial, \%, degrees (30^\circ), |x| / \left| \right|, \lfloor \rceil,
// \pi and e, functions (\sin^2 x, \sin^{-1}, \log_2 8, \ln, \exp, \max(a, b)…), and \sum / \prod
// with their index variable bound (\sum_{i=1}^{10} i^2). Any other variable makes the
// expression unevaluable, and the error names it.
//
// Conventions: angles are in radians, \log is base 10, and a function without parentheses
// takes the following product as its argument (\sin 2x = sin(2x), \sin x + 1 = sin(x) + 1).

export class MathError extends Error {}

type Env = Map<string, number>
type Node = (env: Env) => number

interface Token {
  kind: 'num' | 'cmd' | 'chr'
  text: string
}

const IGNORED = new Set(['\\,', '\\;', '\\:', '\\!', '\\ ', '~', '\\quad', '\\qquad', '\\displaystyle', '\\textstyle', '\\limits', '\\nolimits', '\\left.', '\\right.'])

function tokenize(tex: string): Token[] {
  const tokens: Token[] = []
  for (let i = 0; i < tex.length; ) {
    const c = tex[i]
    if (/\s/.test(c)) {
      i++
    } else if (c === '\\') {
      const name = /^\\([a-zA-Z]+|.)/.exec(tex.slice(i))?.[0] ?? '\\'
      i += name.length
      tokens.push({ kind: 'cmd', text: name })
    } else if (/[0-9.]/.test(c)) {
      const num = /^(\d+\.?\d*|\.\d+)/.exec(tex.slice(i))?.[0]
      if (!num) throw new MathError('stray "."')
      i += num.length
      tokens.push({ kind: 'num', text: num })
    } else {
      i++
      tokens.push({ kind: 'chr', text: c })
    }
  }
  // \left. and \right. are invisible delimiters: drop them along with spacing commands.
  const out: Token[] = []
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i]
    if ((t.text === '\\left' || t.text === '\\right') && tokens[i + 1]?.text === '.') {
      i++
      continue
    }
    if (!IGNORED.has(t.text)) out.push(t)
  }
  return out
}

// ---- Functions ---------------------------------------------------------------------------------

/** Trig results this close to zero are rounding noise (sin π = 1.2e-16): show 0. */
const snap = (x: number): number => (Math.abs(x) < 1e-14 ? 0 : x)

const FUNCTIONS: Record<string, (x: number) => number> = {
  '\\sin': (x) => snap(Math.sin(x)),
  '\\cos': (x) => snap(Math.cos(x)),
  '\\tan': (x) => snap(Math.tan(x)),
  '\\cot': (x) => 1 / Math.tan(x),
  '\\sec': (x) => 1 / Math.cos(x),
  '\\csc': (x) => 1 / Math.sin(x),
  '\\arcsin': Math.asin,
  '\\arccos': Math.acos,
  '\\arctan': Math.atan,
  '\\sinh': Math.sinh,
  '\\cosh': Math.cosh,
  '\\tanh': Math.tanh,
  '\\ln': Math.log,
  '\\log': Math.log10,
  '\\lg': Math.log10,
  '\\exp': Math.exp
}
const INVERSES: Record<string, string> = { '\\sin': '\\arcsin', '\\cos': '\\arccos', '\\tan': '\\arctan' }

const gcd = (a: number, b: number): number => {
  a = Math.abs(a)
  b = Math.abs(b)
  while (b) [a, b] = [b, a % b]
  return a
}
const MULTI: Record<string, (xs: number[]) => number> = {
  '\\max': (xs) => Math.max(...xs),
  '\\min': (xs) => Math.min(...xs),
  '\\gcd': (xs) => xs.reduce(gcd)
}

function factorial(n: number): number {
  if (!Number.isInteger(n) || n < 0) throw new MathError('factorial needs a whole number ≥ 0')
  if (n > 170) return Infinity
  let r = 1
  for (let i = 2; i <= n; i++) r *= i
  return r
}

function binomial(n: number, k: number): number {
  if (!Number.isInteger(n) || !Number.isInteger(k)) throw new MathError('\\binom needs whole numbers')
  if (k < 0 || k > n) return 0
  k = Math.min(k, n - k)
  let r = 1
  for (let i = 1; i <= k; i++) r = (r * (n - k + i)) / i
  return Math.round(r)
}

function root(x: number, n: number): number {
  // Odd roots of negative numbers are real: \sqrt[3]{-8} = -2.
  if (x < 0 && Number.isInteger(n) && n % 2 === 1) return -Math.pow(-x, 1 / n)
  return Math.pow(x, 1 / n)
}

/** a + b, with cancellation noise (0.1 + 0.2 - 0.3 = 5.5e-17) shown as 0. */
function add(a: number, b: number): number {
  const sum = a + b
  return Math.abs(sum) < 1e-14 * Math.max(Math.abs(a), Math.abs(b)) ? 0 : sum
}

const GREEK = new Set(
  'alpha beta gamma delta epsilon varepsilon zeta eta theta vartheta iota kappa lambda mu nu xi rho varrho sigma tau upsilon phi varphi chi psi omega Gamma Delta Theta Lambda Xi Sigma Upsilon Phi Psi Omega'
    .split(' ')
    .map((g) => `\\${g}`)
)
const FONTS = new Set(['\\mathrm', '\\mathit', '\\mathbf', '\\boldsymbol', '\\mathsf', '\\mathnormal'])
const MUL = new Set(['\\cdot', '\\times', '*', '\\ast'])
const DIV = new Set(['\\div', '/'])
const MOD = new Set(['\\bmod', '\\mod'])
const RELATIONS = new Set(['=', '<', '>', '\\approx', '\\neq', '\\ne', '\\leq', '\\geq', '\\le', '\\ge', '\\equiv', '\\sim', '\\to'])
const FRACS = new Set(['\\frac', '\\dfrac', '\\tfrac', '\\cfrac'])
const BINOMS = new Set(['\\binom', '\\dbinom', '\\tbinom'])
const ABS_OPEN = new Set(['|', '\\vert', '\\lvert'])
const ABS_CLOSE = new Set(['|', '\\vert', '\\rvert'])
const CLOSERS: Record<string, string> = { '(': ')', '[': ']', '\\{': '\\}', '\\lfloor': '\\rfloor', '\\lceil': '\\rceil', '|': '|', '\\vert': '\\vert', '\\lvert': '\\rvert', '\\langle': '\\rangle' }

// ---- Parser ------------------------------------------------------------------------------------

class Parser {
  private pos = 0
  /** Variables bound by an enclosing \sum or \prod. */
  private readonly bound: string[] = []
  readonly free = new Set<string>()
  private absDepth = 0

  constructor(private readonly tokens: Token[]) {}

  private peek(offset = 0): Token | undefined {
    return this.tokens[this.pos + offset]
  }

  private next(): Token {
    const t = this.tokens[this.pos++]
    if (!t) throw new MathError('the expression is incomplete')
    return t
  }

  private is(text: string): boolean {
    return this.peek()?.text === text
  }

  private expect(text: string): void {
    const t = this.peek()
    if (t?.text !== text) throw new MathError(t ? `expected "${text}" but found "${t.text}"` : `missing "${text}"`)
    this.pos++
  }

  get done(): boolean {
    return this.pos >= this.tokens.length
  }

  get rest(): Token[] {
    return this.tokens.slice(this.pos)
  }

  expression(): Node {
    let node = this.term()
    for (;;) {
      if (this.is('+')) {
        this.pos++
        const [a, b] = [node, this.term()]
        node = (env) => add(a(env), b(env))
      } else if (this.is('-')) {
        this.pos++
        const [a, b] = [node, this.term()]
        node = (env) => add(a(env), -b(env))
      } else if (this.is('\\pm') || this.is('\\mp')) {
        throw new MathError('± has two results')
      } else {
        return node
      }
    }
  }

  private term(): Node {
    let node = this.unary()
    for (;;) {
      const t = this.peek()
      if (!t) return node
      const a = node
      if (MUL.has(t.text)) {
        this.pos++
        const b = this.unary()
        node = (env) => a(env) * b(env)
      } else if (DIV.has(t.text)) {
        this.pos++
        const b = this.unary()
        node = (env) => a(env) / b(env)
      } else if (MOD.has(t.text)) {
        this.pos++
        const b = this.unary()
        node = (env) => {
          const m = b(env)
          return ((a(env) % m) + m) % m
        }
      } else if (this.startsOperand(t)) {
        const b = this.power() // implicit multiplication: 2\pi, 3(4 + 1)
        node = (env) => a(env) * b(env)
      } else {
        return node
      }
    }
  }

  private unary(): Node {
    if (this.is('-')) {
      this.pos++
      const a = this.unary()
      return (env) => -a(env)
    }
    if (this.is('+')) {
      this.pos++
      return this.unary()
    }
    return this.power()
  }

  private power(): Node {
    const base = this.postfix()
    if (!this.is('^')) return base
    this.pos++
    if (this.is('\\circ') || (this.is('{') && this.peek(1)?.text === '\\circ' && this.peek(2)?.text === '}')) {
      this.pos += this.is('{') ? 3 : 1
      return (env) => (base(env) * Math.PI) / 180
    }
    const exponent = this.argument()
    return (env) => Math.pow(base(env), exponent(env))
  }

  private postfix(): Node {
    let node = this.primary()
    for (;;) {
      const a = node
      if (this.is('!')) {
        this.pos++
        node = (env) => factorial(a(env))
      } else if (this.is('\\%')) {
        this.pos++
        node = (env) => a(env) / 100
      } else {
        return node
      }
    }
  }

  /** Can this token start a factor, for implicit multiplication? */
  private startsOperand(t: Token): boolean {
    if (t.kind === 'num') return true
    if (t.kind === 'chr') return /[a-zA-Z([{]/.test(t.text) || (t.text === '|' && this.absDepth === 0)
    if (t.text === '\\vert') return this.absDepth === 0
    return (
      t.text in FUNCTIONS || t.text in MULTI || GREEK.has(t.text) || FONTS.has(t.text) || FRACS.has(t.text) ||
      BINOMS.has(t.text) || ['\\pi', '\\infty', '\\sqrt', '\\left', '\\lfloor', '\\lceil', '\\{', '\\lvert', '\\sum', '\\prod'].includes(t.text)
    )
  }

  /**
   * A command argument or script, as LaTeX reads it: a braced group, or a single token, so
   * 2^10 is 2^1 followed by 0 and \frac12 is 1/2.
   */
  private argument(): Node {
    const t = this.peek()
    if (!t) throw new MathError('the expression is incomplete')
    if (t.text === '{') {
      this.pos++
      const node = this.expression()
      this.expect('}')
      return node
    }
    this.splitNumber()
    if (t.text === '-') {
      this.pos++
      const a = this.argument()
      return (env) => -a(env)
    }
    return this.primary()
  }

  /** An unbraced argument is one character: split "10" into "1", "0" (2^10 is 2^1 · 0 in LaTeX). */
  private splitNumber(): void {
    const t = this.peek()
    if (t?.kind === 'num' && t.text.length > 1) {
      this.tokens.splice(this.pos, 1, { kind: 'num', text: t.text[0] }, { kind: 'num', text: t.text.slice(1) })
    }
  }

  /** The raw text of an argument (for subscripted variable names like x_{12}). */
  private rawArgument(): string {
    this.splitNumber()
    if (!this.is('{')) return this.next().text
    this.pos++
    let depth = 1
    let text = ''
    while (depth > 0) {
      const t = this.next()
      if (t.text === '{') depth++
      else if (t.text === '}' && --depth === 0) break
      text += t.text
    }
    return `{${text}}`
  }

  private group(close: string): Node {
    const node = this.expression()
    this.expect(close)
    return node
  }

  private delimited(open: string, close: string): Node {
    const inner = open === '|' || open === '\\vert' || open === '\\lvert'
    if (inner) this.absDepth++
    const node = this.expression()
    if (inner) this.absDepth--
    this.expect(close)
    switch (open) {
      case '|':
      case '\\vert':
      case '\\lvert':
        return (env) => Math.abs(node(env))
      case '\\lfloor':
        return (env) => Math.floor(node(env))
      case '\\lceil':
        return (env) => Math.ceil(node(env))
      case '\\langle':
        throw new MathError('⟨…⟩ isn\'t a number')
      default:
        return node
    }
  }

  private variable(name: string): Node {
    if (this.is('_')) {
      this.pos++
      name += `_${this.rawArgument()}`
    }
    if (this.bound.includes(name)) return (env) => env.get(name)!
    if (name === 'e') return () => Math.E
    this.free.add(name)
    return () => NaN
  }

  private primary(): Node {
    const t = this.next()
    const text = t.text
    if (t.kind === 'num') {
      const value = Number(text)
      return () => value
    }
    if (t.kind === 'chr') {
      if (/[a-zA-Z]/.test(text)) return this.variable(text)
      if (text === '(') return this.group(')')
      if (text === '[') return this.group(']')
      if (text === '{') return this.group('}')
      if (text === '|') return this.delimited('|', '|')
      if (RELATIONS.has(text)) throw new MathError('select an expression, not an equation')
      if (text === '&') throw new MathError('select a single expression')
      throw new MathError(`unexpected "${text}"`)
    }

    // Commands
    if (text === '\\pi') return () => Math.PI
    if (text === '\\infty') return () => Infinity
    if (text === '\\{') return this.group('\\}')
    if (ABS_OPEN.has(text) && text !== '|') return this.delimited(text, text === '\\lvert' ? '\\rvert' : '\\vert')
    if (text === '\\lfloor' || text === '\\lceil') return this.delimited(text, CLOSERS[text])
    if (text === '\\left') {
      const open = this.next().text
      const close = CLOSERS[open]
      if (!close) throw new MathError(`unsupported delimiter \\left${open}`)
      if (ABS_OPEN.has(open)) this.absDepth++
      const node = this.expression()
      if (ABS_OPEN.has(open)) this.absDepth--
      this.expect('\\right')
      const end = this.next().text
      if (end !== close && !(ABS_CLOSE.has(close) && ABS_CLOSE.has(end))) throw new MathError(`\\left${open} closed by \\right${end}`)
      if (ABS_OPEN.has(open)) return (env) => Math.abs(node(env))
      if (open === '\\lfloor') return (env) => Math.floor(node(env))
      if (open === '\\lceil') return (env) => Math.ceil(node(env))
      if (open === '\\langle') throw new MathError('⟨…⟩ isn\'t a number')
      return node
    }
    if (FRACS.has(text)) {
      const [a, b] = [this.argument(), this.argument()]
      return (env) => a(env) / b(env)
    }
    if (BINOMS.has(text)) {
      const [n, k] = [this.argument(), this.argument()]
      return (env) => binomial(n(env), k(env))
    }
    if (text === '\\sqrt') {
      let degree: Node = () => 2
      if (this.is('[')) {
        this.pos++
        degree = this.group(']')
      }
      const x = this.argument()
      return (env) => root(x(env), degree(env))
    }
    if (FONTS.has(text)) return this.argument() // \mathrm{e} is e
    if (GREEK.has(text)) return this.variable(text)
    if (text in FUNCTIONS) return this.func(text)
    if (text in MULTI) return this.multi(text)
    if (text === '\\sum' || text === '\\prod') return this.bigOperator(text === '\\sum')
    if (RELATIONS.has(text)) throw new MathError('select an expression, not an equation')
    if (text === '\\\\') throw new MathError('select a single expression')
    if (text === '\\text' || text === '\\operatorname') throw new MathError(`${text} can't be evaluated`)
    throw new MathError(`${text} isn't supported`)
  }

  /** \sin x, \sin(x), \sin^2 x, \sin^{-1} x, \log_2 x. */
  private func(name: string): Node {
    let exponent: Node | null = null
    let base: Node | null = null
    for (let i = 0; i < 2; i++) {
      if (this.is('^') && !exponent) {
        this.pos++
        exponent = this.argument()
      } else if (this.is('_') && !base && name === '\\log') {
        this.pos++
        base = this.argument()
      }
    }
    // \sin^{-1} is the inverse function, not 1/sin.
    if (exponent && name in INVERSES) {
      let value: number | null = null
      try {
        value = exponent(new Map())
      } catch {
        // Not a constant.
      }
      if (value === -1) {
        name = INVERSES[name]
        exponent = null
      }
    }
    const arg = this.functionArgument()
    const f = FUNCTIONS[name]
    const apply: Node = base ? ((b) => (env) => Math.log(arg(env)) / Math.log(b(env)))(base) : (env) => f(arg(env))
    if (!exponent) return apply
    const e = exponent
    return (env) => Math.pow(apply(env), e(env))
  }

  /** (x) as a group, otherwise the following product: \sin 2x = sin(2x), \sin x \cos x = sin(x)cos(x). */
  private functionArgument(): Node {
    if (this.is('(') || (this.is('\\left') && this.peek(1)?.text === '(')) return this.primary()
    if (this.is('-')) {
      this.pos++
      const a = this.functionArgument()
      return (env) => -a(env)
    }
    let node = this.power()
    for (let t = this.peek(); t && this.startsOperand(t) && !(t.text in FUNCTIONS); t = this.peek()) {
      const [a, b] = [node, this.power()]
      node = (env) => a(env) * b(env)
    }
    return node
  }

  /** \max(a, b, …), \min, \gcd. */
  private multi(name: string): Node {
    const left = this.is('\\left')
    if (left) this.pos++
    this.expect('(')
    const args = [this.expression()]
    while (this.is(',')) {
      this.pos++
      args.push(this.expression())
    }
    if (left) this.expect('\\right')
    this.expect(')')
    const f = MULTI[name]
    return (env) => f(args.map((a) => a(env)))
  }

  /** \sum_{i=1}^{n} body and \prod: the body is the following product, with i bound. */
  private bigOperator(sum: boolean): Node {
    let variable = ''
    let from: Node | null = null
    let to: Node | null = null
    for (let i = 0; i < 2; i++) {
      if (this.is('_') && !from) {
        this.pos++
        this.expect('{')
        const v = this.next()
        if (!(v.kind === 'chr' && /[a-zA-Z]/.test(v.text)) && !GREEK.has(v.text)) {
          throw new MathError(`${sum ? '\\sum' : '\\prod'} needs a lower limit like i=1`)
        }
        variable = v.text
        if (!this.is('=')) throw new MathError(`${sum ? '\\sum' : '\\prod'} needs a numeric range like ${variable}=1 to n`)
        this.pos++
        from = this.group('}')
      } else if (this.is('^') && !to) {
        this.pos++
        to = this.argument()
      }
    }
    if (!from || !to) throw new MathError(`${sum ? '\\sum' : '\\prod'} needs both limits to be evaluated`)
    this.bound.push(variable)
    const body = this.functionArgument()
    this.bound.pop()
    const [lo, hi] = [from, to]
    return (env) => {
      const a = lo(env)
      const b = hi(env)
      if (!Number.isFinite(a) || !Number.isFinite(b)) throw new MathError('can\'t add up infinitely many terms')
      if (!Number.isInteger(a) || !Number.isInteger(b)) throw new MathError('the limits must be whole numbers')
      if (b - a > 1e6) throw new MathError('too many terms')
      const inner = new Map(env)
      let acc = sum ? 0 : 1
      for (let i = a; i <= b; i++) {
        inner.set(variable, i)
        acc = sum ? add(acc, body(inner)) : acc * body(inner)
      }
      return acc
    }
  }
}

// ---- Entry points --------------------------------------------------------------------------------

/** Evaluates a LaTeX expression; throws MathError when it can't. */
export function evaluateLatex(tex: string): number {
  const tokens = tokenize(tex)
  // "2 + 3 =" asks for the value; drop the trailing relation.
  while (tokens.length && (tokens[tokens.length - 1].text === '=' || tokens[tokens.length - 1].text === '\\approx')) tokens.pop()
  if (!tokens.length) throw new MathError('nothing to evaluate')
  const parser = new Parser(tokens)
  const node = parser.expression()
  if (!parser.done) {
    const t = parser.rest[0]
    if (RELATIONS.has(t.text)) throw new MathError('select an expression, not an equation')
    throw new MathError(`unexpected "${t.text}"`)
  }
  if (parser.free.size) {
    const names = [...parser.free]
    throw new MathError(`unknown variable${names.length > 1 ? 's' : ''} ${names.join(', ')}`)
  }
  const value = node(new Map())
  if (Number.isNaN(value)) throw new MathError('the result is undefined')
  return value
}

/**
 * The part after the last top-level relation (=, <, \approx, \leq…), or null when there is
 * none: for "E = \frac{1}{2} m v^2" that's the right-hand side.
 */
export function lastSide(tex: string): string | null {
  let depth = 0
  let cut = -1
  for (let i = 0; i < tex.length; i++) {
    const c = tex[i]
    if (c === '\\') {
      const name = /^\\([a-zA-Z]+|.)/.exec(tex.slice(i))![0]
      if (depth === 0 && RELATIONS.has(name)) cut = i + name.length
      if (name === '\\left') depth++
      else if (name === '\\right') depth--
      i += name.length - 1
    } else if ('{(['.includes(c)) depth++
    else if ('})]'.includes(c)) depth--
    else if (depth === 0 && '=<>'.includes(c)) cut = i + 1
  }
  if (cut < 0) return null
  const side = tex.slice(cut).trim()
  return side || null
}

/**
 * The value as text (12 significant digits) and whether that text is exact. Infinity is "∞".
 */
export function formatNumber(value: number): { text: string; exact: boolean } {
  if (!Number.isFinite(value)) return { text: value > 0 ? '∞' : '−∞', exact: true }
  if (Object.is(value, -0)) value = 0
  if (Number.isInteger(value) && Math.abs(value) < 1e15) return { text: String(value), exact: true }
  const text = String(Number(value.toPrecision(12)))
  return { text, exact: Math.abs(Number(text) - value) <= 1e-15 * Math.abs(value) }
}
