/** SOAP 1.2 envelope, faults and the namespaces of the ONVIF services the device answers. */
import { attribute, child, el, parseXml, XmlError } from './xml.ts'
import type { XmlChild, XmlElement, XmlFragment } from './xml.ts'

export const NS = {
  env: 'http://www.w3.org/2003/05/soap-envelope',
  soap11: 'http://schemas.xmlsoap.org/soap/envelope/',
  tt: 'http://www.onvif.org/ver10/schema',
  tds: 'http://www.onvif.org/ver10/device/wsdl',
  trt: 'http://www.onvif.org/ver10/media/wsdl',
  tr2: 'http://www.onvif.org/ver20/media/wsdl',
  tptz: 'http://www.onvif.org/ver20/ptz/wsdl',
  tev: 'http://www.onvif.org/ver10/events/wsdl',
  wsnt: 'http://docs.oasis-open.org/wsn/b-2',
  wstop: 'http://docs.oasis-open.org/wsn/t-1',
  wsa: 'http://www.w3.org/2005/08/addressing',
  tns1: 'http://www.onvif.org/ver10/topics',
  ter: 'http://www.onvif.org/ver10/error',
  xs: 'http://www.w3.org/2001/XMLSchema',
  wsse: 'http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-wssecurity-secext-1.0.xsd',
  wsu: 'http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-wssecurity-utility-1.0.xsd',
} as const

/** Prefixes declared on every response envelope. */
const DECLARED = ['env', 'tt', 'tds', 'trt', 'tr2', 'tptz', 'tev', 'wsnt', 'wstop', 'wsa', 'tns1', 'ter', 'xs'] as const

/** Header blocks the device understands. A different block with mustUnderstand gives a MustUnderstand fault. */
const KNOWN_HEADERS = new Set([
  `${NS.wsse}|Security`,
  `${NS.wsa}|To`,
  `${NS.wsa}|Action`,
  `${NS.wsa}|MessageID`,
  `${NS.wsa}|ReplyTo`,
])

export type FaultCode = 'Sender' | 'Receiver' | 'MustUnderstand' | 'VersionMismatch'

/** A SOAP fault. `subcodes` are local names in the ONVIF error namespace (`ter:`). */
export class SoapFault extends Error {
  readonly code: FaultCode
  readonly subcodes: readonly string[]
  readonly reason: string

  constructor(code: FaultCode, subcodes: readonly string[], reason: string) {
    super(reason)
    this.name = 'SoapFault'
    this.code = code
    this.subcodes = subcodes
    this.reason = reason
  }

  /** HTTP status of the SOAP 1.2 HTTP binding. */
  get httpStatus(): number {
    return this.code === 'Receiver' ? 500 : 400
  }
}

export const faults = {
  wellFormed: () => new SoapFault('Sender', ['WellFormed'], 'Well-formed Error'),
  notAuthorized: () => new SoapFault('Sender', ['NotAuthorized'], 'Sender not authorized'),
  actionNotSupported: () => new SoapFault('Receiver', ['ActionNotSupported'], 'Optional Action Not Implemented'),
  invalidArg: (sub: string, reason: string) => new SoapFault('Sender', ['InvalidArgVal', sub], reason),
  invalidArgs: (reason: string) => new SoapFault('Sender', ['InvalidArgs'], reason),
  action: (sub: string, reason: string) => new SoapFault('Receiver', ['Action', sub], reason),
}

export interface SoapRequest {
  envelope: XmlElement
  header: XmlElement | undefined
  /** First element of the body: the operation. */
  operation: XmlElement
}

/** Parses a SOAP 1.2 request. Throws `SoapFault` for malformed input. */
export function parseSoapRequest(body: Uint8Array): SoapRequest {
  let envelope: XmlElement
  try {
    envelope = parseXml(body)
  }
  catch (error) {
    if (error instanceof XmlError) throw faults.wellFormed()
    throw error
  }
  if (envelope.local === 'Envelope' && envelope.ns === NS.soap11) {
    throw new SoapFault('VersionMismatch', [], 'SOAP 1.1 is not supported, use SOAP 1.2')
  }
  if (envelope.ns !== NS.env || envelope.local !== 'Envelope') throw new SoapFault('Sender', ['WellFormed'], 'Not a SOAP 1.2 envelope')
  const header = child(envelope, NS.env, 'Header')
  const body12 = child(envelope, NS.env, 'Body')
  if (body12 === undefined) throw new SoapFault('Sender', ['WellFormed'], 'Missing SOAP body')
  for (const block of header?.children ?? []) {
    const must = attribute(block, 'mustUnderstand', NS.env) ?? attribute(block, 'mustUnderstand')
    if ((must === 'true' || must === '1') && !KNOWN_HEADERS.has(`${block.ns}|${block.local}`)) {
      throw new SoapFault('MustUnderstand', [], 'Header block not understood')
    }
  }
  const operation = body12.children[0]
  if (operation === undefined || body12.children.length !== 1) throw new SoapFault('Sender', ['WellFormed'], 'The body needs exactly one operation')
  return { envelope, header, operation }
}

function namespaceDeclarations(): Record<string, string> {
  const attrs: Record<string, string> = {}
  for (const prefix of DECLARED) attrs[`xmlns:${prefix}`] = NS[prefix]
  return attrs
}

export function soapEnvelope(body: XmlChild, header: XmlChild = null): string {
  return `<?xml version="1.0" encoding="UTF-8"?>${el('env:Envelope', namespaceDeclarations(),
    header === null ? null : el('env:Header', null, header),
    el('env:Body', null, body),
  ).xml}`
}

export function faultBody(fault: SoapFault): XmlFragment {
  // Nested subcodes: env:Subcode > env:Value + env:Subcode ...
  let subcode: XmlFragment | null = null
  for (const sub of [...fault.subcodes].reverse()) {
    subcode = el('env:Subcode', null, el('env:Value', null, `ter:${sub}`), subcode)
  }
  return el('env:Fault', null,
    el('env:Code', null, el('env:Value', null, `env:${fault.code}`), subcode),
    el('env:Reason', null, el('env:Text', { 'xml:lang': 'en' }, fault.reason)),
  )
}

export function faultEnvelope(fault: SoapFault): string {
  return soapEnvelope(faultBody(fault))
}

