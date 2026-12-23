/**
 * Small, strict XML reader and writer for the SOAP subset of the simulated ONVIF device.
 * No dependency. Safe by construction against XXE and entity expansion:
 * - DOCTYPE, ENTITY and every other `<!` construct except comments and CDATA are rejected.
 * - Processing instructions are rejected. Only the XML declaration at the very start is accepted.
 * - Only the 5 predefined entities and numeric character references are decoded. Nothing is expanded twice.
 * - Hard limits: input bytes, depth, element count, attributes per element and name length.
 * Namespaces are resolved: every element and attribute gets its namespace URI and local name.
 */

export const XML_LIMITS = {
  maxBytes: 64 * 1024,
  maxDepth: 32,
  maxElements: 2000,
  maxAttributes: 32,
  maxNameLength: 128,
} as const

export const XML_NS = 'http://www.w3.org/XML/1998/namespace'
const XMLNS_NS = 'http://www.w3.org/2000/xmlns/'

export interface XmlAttribute {
  readonly ns: string
  readonly local: string
  readonly value: string
}

export interface XmlElement {
  /** Namespace URI, or '' when the element has no namespace. */
  readonly ns: string
  readonly local: string
  readonly attributes: readonly XmlAttribute[]
  readonly children: readonly XmlElement[]
  /** Concatenated character data of this element (not of its children). */
  readonly text: string
  /** In-scope namespace prefixes ('' is the default namespace). Used to resolve QName values. */
  readonly scope: ReadonlyMap<string, string>
}

export class XmlError extends Error {
  override name = 'XmlError'
}

interface MutableElement {
  ns: string
  local: string
  attributes: XmlAttribute[]
  children: MutableElement[]
  text: string
  scope: ReadonlyMap<string, string>
  qname: string
}

const NAME = /^[A-Za-z_][A-Za-z0-9._-]*(?::[A-Za-z_][A-Za-z0-9._-]*)?$/
const DECLARATION = /^<\?xml\s+version\s*=\s*(["'])1\.[0-9]\1(?:\s+encoding\s*=\s*(["'])([A-Za-z0-9._-]+)\2)?(?:\s+standalone\s*=\s*(["'])(?:yes|no)\4)?\s*\?>/
const WS = /[ \t\r\n]/
const ROOT_SCOPE: ReadonlyMap<string, string> = new Map([['xml', XML_NS]])

function fail(message: string): never {
  throw new XmlError(message)
}

function isAllowedCodePoint(cp: number): boolean {
  return cp === 0x9 || cp === 0xa || cp === 0xd || (cp >= 0x20 && cp <= 0xd7ff) || (cp >= 0xe000 && cp <= 0xfffd) || (cp >= 0x10000 && cp <= 0x10ffff)
}

/** Decodes the 5 predefined entities and numeric references. Any other `&` is an error. */
function decodeEntities(raw: string): string {
  if (!raw.includes('&')) return raw
  return raw.replace(/&([^;&<]{0,12});?/g, (match, body: string) => {
    if (!match.endsWith(';')) throw new XmlError('unterminated entity reference')
    switch (body) {
      case 'lt': return '<'
      case 'gt': return '>'
      case 'amp': return '&'
      case 'quot': return '"'
      case 'apos': return '\''
    }
    const numeric = /^#(?:x([0-9A-Fa-f]{1,6})|([0-9]{1,7}))$/.exec(body)
    if (numeric === null) throw new XmlError('undeclared entity')
    const cp = numeric[1] !== undefined ? Number.parseInt(numeric[1], 16) : Number.parseInt(numeric[2] ?? '', 10)
    if (!isAllowedCodePoint(cp)) throw new XmlError('invalid character reference')
    return String.fromCodePoint(cp)
  })
}

function checkChars(text: string): void {
  for (const ch of text) {
    const cp = ch.codePointAt(0) ?? 0
    if (!isAllowedCodePoint(cp)) throw new XmlError('invalid character')
  }
}

/** Parses a UTF-8 document. Throws `XmlError` on anything outside the accepted subset or the limits. */
export function parseXml(input: Uint8Array | string): XmlElement {
  let source: string
  if (typeof input === 'string') {
    if (Buffer.byteLength(input, 'utf8') > XML_LIMITS.maxBytes) throw new XmlError('document too large')
    source = input
  }
  else {
    if (input.byteLength > XML_LIMITS.maxBytes) throw new XmlError('document too large')
    try {
      source = new TextDecoder('utf-8', { fatal: true }).decode(input)
    }
    catch {
      throw new XmlError('invalid UTF-8')
    }
  }
  if (source.startsWith('﻿')) source = source.slice(1)
  checkChars(source)

  let pos = 0
  const declaration = DECLARATION.exec(source)
  if (declaration !== null) {
    const encoding = declaration[3]
    if (encoding !== undefined && encoding.toLowerCase() !== 'utf-8') throw new XmlError('only UTF-8 is accepted')
    pos = declaration[0].length
  }

  const stack: MutableElement[] = []
  let root: MutableElement | null = null
  let elements = 0
  const len = source.length

  while (pos < len) {
    const lt = source.indexOf('<', pos)
    const textEnd = lt === -1 ? len : lt
    if (textEnd > pos) {
      const raw = source.slice(pos, textEnd)
      const current = stack.at(-1)
      if (current === undefined) {
        if (!/^[ \t\r\n]*$/.test(raw)) fail('text outside the root element')
      }
      else {
        if (raw.includes(']]>')) fail('invalid character data')
        current.text += decodeEntities(raw)
      }
      pos = textEnd
      continue
    }
    // pos is at '<'
    if (source.startsWith('<!--', pos)) {
      const end = source.indexOf('-->', pos + 4)
      if (end === -1) fail('unterminated comment')
      if (source.slice(pos + 4, end).includes('--')) fail('invalid comment')
      pos = end + 3
      continue
    }
    if (source.startsWith('<![CDATA[', pos)) {
      const current = stack.at(-1)
      if (current === undefined) fail('CDATA outside the root element')
      const end = source.indexOf(']]>', pos + 9)
      if (end === -1) fail('unterminated CDATA')
      current.text += source.slice(pos + 9, end)
      pos = end + 3
      continue
    }
    if (source.startsWith('<!', pos)) fail('DOCTYPE and declarations are not accepted')
    if (source.startsWith('<?', pos)) fail('processing instructions are not accepted')

    if (source.startsWith('</', pos)) {
      const end = source.indexOf('>', pos)
      if (end === -1) fail('unterminated end tag')
      const name = source.slice(pos + 2, end).replace(/[ \t\r\n]+$/, '')
      const current = stack.pop()
      if (current === undefined || current.qname !== name) fail('mismatched end tag')
      pos = end + 1
      continue
    }

    // Start tag.
    pos++
    const nameMatch = /^[^\s/>]+/.exec(source.slice(pos, pos + XML_LIMITS.maxNameLength + 1))
    const qname = nameMatch?.[0] ?? ''
    if (qname.length === 0 || qname.length > XML_LIMITS.maxNameLength || !NAME.test(qname)) fail('invalid element name')
    pos += qname.length
    const rawAttributes: { qname: string, value: string }[] = []
    let selfClosing = false
    for (;;) {
      const start = pos
      while (pos < len && WS.test(source[pos] ?? '')) pos++
      if (pos >= len) fail('unterminated start tag')
      const ch = source[pos]
      if (ch === '>') { pos++; break }
      if (ch === '/') {
        if (source[pos + 1] !== '>') fail('invalid start tag')
        pos += 2
        selfClosing = true
        break
      }
      if (pos === start) fail('attributes need white space')
      const attrName = /^[^\s=/>]+/.exec(source.slice(pos, pos + XML_LIMITS.maxNameLength + 1))?.[0] ?? ''
      if (attrName.length === 0 || attrName.length > XML_LIMITS.maxNameLength || !NAME.test(attrName)) fail('invalid attribute name')
      pos += attrName.length
      while (pos < len && WS.test(source[pos] ?? '')) pos++
      if (source[pos] !== '=') fail('attribute without value')
      pos++
      while (pos < len && WS.test(source[pos] ?? '')) pos++
      const quote = source[pos]
      if (quote !== '"' && quote !== '\'') fail('unquoted attribute value')
      const close = source.indexOf(quote ?? '"', pos + 1)
      if (close === -1) fail('unterminated attribute value')
      const rawValue = source.slice(pos + 1, close)
      if (rawValue.includes('<')) fail('invalid attribute value')
      rawAttributes.push({ qname: attrName, value: decodeEntities(rawValue.replace(/[\t\r\n]/g, ' ')) })
      if (rawAttributes.length > XML_LIMITS.maxAttributes) fail('too many attributes')
      pos = close + 1
    }

    elements++
    if (elements > XML_LIMITS.maxElements) fail('too many elements')
    if (stack.length + 1 > XML_LIMITS.maxDepth) fail('document too deep')
    const parent = stack.at(-1)
    if (parent === undefined && root !== null) fail('more than one root element')

    // Namespace declarations first, then resolution.
    const seen = new Set<string>()
    let scope: ReadonlyMap<string, string> = parent?.scope ?? ROOT_SCOPE
    let own: Map<string, string> | null = null
    for (const a of rawAttributes) {
      if (seen.has(a.qname)) fail('duplicate attribute')
      seen.add(a.qname)
      if (a.qname === 'xmlns' || a.qname.startsWith('xmlns:')) {
        const prefix = a.qname === 'xmlns' ? '' : a.qname.slice(6)
        if (prefix === 'xmlns' || (prefix === 'xml' && a.value !== XML_NS)) fail('reserved namespace prefix')
        if (prefix !== '' && a.value === '') fail('empty namespace for a prefix')
        own ??= new Map(scope)
        own.set(prefix, a.value)
      }
    }
    if (own !== null) scope = own
    const resolve = (name: string, isAttribute: boolean): { ns: string, local: string } => {
      const colon = name.indexOf(':')
      if (colon === -1) return { ns: isAttribute ? '' : (scope.get('') ?? ''), local: name }
      const prefix = name.slice(0, colon)
      const ns = scope.get(prefix)
      if (ns === undefined) fail('unbound namespace prefix')
      return { ns, local: name.slice(colon + 1) }
    }
    const attributes: XmlAttribute[] = []
    const expanded = new Set<string>()
    for (const a of rawAttributes) {
      if (a.qname === 'xmlns' || a.qname.startsWith('xmlns:')) continue
      const r = resolve(a.qname, true)
      if (r.ns === XMLNS_NS) fail('reserved namespace')
      const key = `${r.ns}|${r.local}`
      if (expanded.has(key)) fail('duplicate attribute')
      expanded.add(key)
      attributes.push({ ns: r.ns, local: r.local, value: a.value })
    }
    const r = resolve(qname, false)
    const element: MutableElement = { ns: r.ns, local: r.local, attributes, children: [], text: '', scope, qname }
    if (parent === undefined) root = element
    else parent.children.push(element)
    if (!selfClosing) stack.push(element)
  }
  if (stack.length > 0) fail('unclosed element')
  if (root === null) fail('no root element')
  return root
}

// ------------------------------------------------------------------ reading helpers

export function child(element: XmlElement | undefined, ns: string, local: string): XmlElement | undefined {
  return element?.children.find(c => c.ns === ns && c.local === local)
}

export function childrenNamed(element: XmlElement | undefined, ns: string, local: string): XmlElement[] {
  return element === undefined ? [] : element.children.filter(c => c.ns === ns && c.local === local)
}

export function attribute(element: XmlElement | undefined, local: string, ns = ''): string | undefined {
  return element?.attributes.find(a => a.ns === ns && a.local === local)?.value
}

/** Trimmed text of the element, or undefined when the element is missing. */
export function textOf(element: XmlElement | undefined): string | undefined {
  return element === undefined ? undefined : element.text.trim()
}

/** Resolves a QName value (`prefix:local`) with the in-scope namespaces of the element. */
export function resolveQName(element: XmlElement, value: string): { ns: string, local: string } | null {
  const colon = value.indexOf(':')
  const prefix = colon === -1 ? '' : value.slice(0, colon)
  const local = colon === -1 ? value : value.slice(colon + 1)
  const ns = element.scope.get(prefix)
  return ns === undefined ? null : { ns, local }
}

// ------------------------------------------------------------------ writing

/** A fragment of XML already escaped. Only `el` and `raw` create it. */
export class XmlFragment {
  readonly xml: string
  constructor(xml: string) {
    this.xml = xml
  }

  toString(): string {
    return this.xml
  }
}

export type XmlChild = XmlFragment | string | number | boolean | null | undefined | readonly XmlChild[]
export type XmlAttrs = Record<string, string | number | boolean | undefined>

export function escapeText(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

export function escapeAttribute(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
    .replace(/\t/g, '&#9;')
    .replace(/\n/g, '&#10;')
    .replace(/\r/g, '&#13;')
}

/** Number as XML text: plain decimal notation (no exponent), at most 6 decimals. */
export function formatNumber(value: number): string {
  if (!Number.isFinite(value)) throw new RangeError('not a finite number')
  const fixed = value.toFixed(6).replace(/\.?0+$/, '')
  return fixed === '-0' ? '0' : fixed
}

function scalar(value: string | number | boolean): string {
  if (typeof value === 'number') return formatNumber(value)
  if (typeof value === 'boolean') return value ? 'true' : 'false'
  return value
}

function appendChildren(out: string[], items: readonly XmlChild[]): void {
  for (const item of items) {
    if (item === null || item === undefined) continue
    if (item instanceof XmlFragment) out.push(item.xml)
    else if (Array.isArray(item)) appendChildren(out, item)
    else out.push(escapeText(scalar(item as string | number | boolean)))
  }
}

/**
 * Builds an element. Text children and attribute values are escaped. Names are code constants and are
 * checked against the name pattern, so a caller cannot inject markup through a name.
 */
export function el(name: string, attrs: XmlAttrs | null = null, ...children: XmlChild[]): XmlFragment {
  if (!NAME.test(name)) throw new XmlError('invalid element name')
  let open = `<${name}`
  if (attrs !== null) {
    for (const [key, value] of Object.entries(attrs)) {
      if (value === undefined) continue
      if (!NAME.test(key)) throw new XmlError('invalid attribute name')
      open += ` ${key}="${escapeAttribute(scalar(value))}"`
    }
  }
  const body: string[] = []
  appendChildren(body, children)
  return new XmlFragment(body.length === 0 ? `${open}/>` : `${open}>${body.join('')}</${name}>`)
}

/** Concatenates fragments without a wrapper element. */
export function fragments(...children: XmlChild[]): XmlFragment {
  const body: string[] = []
  appendChildren(body, children)
  return new XmlFragment(body.join(''))
}
