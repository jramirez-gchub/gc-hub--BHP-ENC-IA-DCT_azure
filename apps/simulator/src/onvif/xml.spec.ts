import { describe, expect, it } from 'vitest'
import { attribute, child, el, escapeAttribute, formatNumber, parseXml, resolveQName, XML_LIMITS, XmlError } from './xml.ts'

describe('parseXml: accepted subset', () => {
  it('resolves prefixes, default namespaces and unprefixed attributes', () => {
    const root = parseXml(`<?xml version="1.0" encoding="utf-8"?>
      <s:Envelope xmlns:s="urn:s" xmlns="urn:default">
        <s:Body><Op a="1" s:b="2"><Inner xmlns="urn:other">text</Inner></Op></s:Body>
      </s:Envelope>`)
    expect([root.ns, root.local]).toEqual(['urn:s', 'Envelope'])
    const op = child(child(root, 'urn:s', 'Body'), 'urn:default', 'Op')
    expect(op).toBeDefined()
    expect(attribute(op, 'a')).toBe('1')
    expect(attribute(op, 'b', 'urn:s')).toBe('2')
    expect(child(op, 'urn:other', 'Inner')?.text).toBe('text')
  })

  it('decodes the 5 predefined entities, character references and CDATA, and skips comments', () => {
    const root = parseXml('<a t="&lt;&amp;&quot;&apos;&gt;&#65;&#x42;">x&lt;y<!-- note --><![CDATA[<raw>&amp;]]></a>')
    expect(attribute(root, 't')).toBe('<&"\'>AB')
    expect(root.text).toBe('x<y<raw>&amp;')
  })

  it('accepts a BOM and a byte buffer, and normalizes white space in attribute values', () => {
    const root = parseXml(Buffer.from('﻿<a v="1\n2\t3"/>', 'utf8'))
    expect(attribute(root, 'v')).toBe('1 2 3')
  })

  it('resolves QName values with the in-scope namespaces', () => {
    const root = parseXml('<a xmlns:t="urn:topics"><b>t:Video</b></a>')
    const b = root.children[0]!
    expect(resolveQName(b, 't:Video')).toEqual({ ns: 'urn:topics', local: 'Video' })
    expect(resolveQName(b, 'x:Video')).toBeNull()
  })
})

describe('parseXml: attacks and limits', () => {
  const rejects = (input: string | Buffer, message?: RegExp): void => {
    expect(() => parseXml(input)).toThrow(XmlError)
    if (message !== undefined) expect(() => parseXml(input)).toThrow(message)
  }

  it('rejects XXE: a DOCTYPE with an external entity', () => {
    rejects('<?xml version="1.0"?><!DOCTYPE a [<!ENTITY x SYSTEM "file:///etc/passwd">]><a>&x;</a>', /DOCTYPE/)
  })

  it('rejects entity expansion (billion laughs) and any undeclared entity', () => {
    rejects('<!DOCTYPE l [<!ENTITY a "aaaa"><!ENTITY b "&a;&a;&a;&a;">]><l>&b;</l>', /DOCTYPE/)
    rejects('<a>&nbsp;</a>', /undeclared entity/)
    rejects('<a>&amp</a>', /unterminated entity/)
    rejects('<a>&#0;</a>', /invalid character reference/)
    rejects('<a>&#xD800;</a>', /invalid character reference/)
  })

  it('rejects processing instructions other than the leading declaration, and non UTF-8 encodings', () => {
    rejects('<a><?php echo 1 ?></a>', /processing instructions/)
    rejects('<?xml-stylesheet href="x"?><a/>', /processing instructions/)
    rejects('<?xml version="1.0" encoding="ISO-8859-1"?><a/>', /UTF-8/)
    rejects(Buffer.from([0x3c, 0x61, 0x3e, 0xff, 0x3c, 0x2f, 0x61, 0x3e]), /UTF-8/)
  })

  it('enforces the size, depth, element and attribute limits', () => {
    rejects(`<a>${'x'.repeat(XML_LIMITS.maxBytes)}</a>`, /too large/)
    rejects(`${'<a>'.repeat(XML_LIMITS.maxDepth + 1)}${'</a>'.repeat(XML_LIMITS.maxDepth + 1)}`, /too deep/)
    rejects(`<a>${'<b/>'.repeat(XML_LIMITS.maxElements)}</a>`, /too many elements/)
    rejects(`<a ${Array.from({ length: XML_LIMITS.maxAttributes + 1 }, (_, i) => `a${i}="1"`).join(' ')}/>`, /too many attributes/)
    rejects(`<${'a'.repeat(XML_LIMITS.maxNameLength + 1)}/>`, /invalid element name/)
  })

  it('rejects malformed documents and namespace errors', () => {
    rejects('<a><b></a></b>', /mismatched/)
    rejects('<a>', /unclosed/)
    rejects('<a/><b/>', /more than one root/)
    rejects('text<a/>', /outside the root/)
    rejects('<a x="1" x="2"/>', /duplicate attribute/)
    rejects('<a xmlns:p="urn:x" xmlns:q="urn:x" p:x="1" q:x="2"/>', /duplicate attribute/)
    rejects('<p:a/>', /unbound namespace prefix/)
    rejects('<a x=1/>', /unquoted/)
    rejects('<a x="<"/>', /invalid attribute value/)
    rejects('<a><!-- a -- b --></a>', /invalid comment/)
    rejects('', /no root/)
    rejects('<a>\u0001</a>', /invalid character/)
  })
})

describe('writer', () => {
  it('escapes text and attribute values so a value cannot inject markup', () => {
    const xml = el('tt:Name', { v: '"/><evil a="' }, '</tt:Name><evil/>&').xml
    expect(xml).toBe('<tt:Name v="&quot;/&gt;&lt;evil a=&quot;">&lt;/tt:Name&gt;&lt;evil/&gt;&amp;</tt:Name>')
    const back = parseXml(`<r xmlns:tt="urn:tt">${xml}</r>`).children[0]!
    expect(back.text).toBe('</tt:Name><evil/>&')
    expect(attribute(back, 'v')).toBe('"/><evil a="')
    expect(escapeAttribute('a\nb\tc')).toBe('a&#10;b&#9;c')
  })

  it('refuses invalid element and attribute names', () => {
    expect(() => el('a b')).toThrow(XmlError)
    expect(() => el('a', { 'x"y': 1 })).toThrow(XmlError)
  })

  it('writes numbers in plain decimal notation', () => {
    expect(formatNumber(1e-7)).toBe('0')
    expect(formatNumber(-0)).toBe('0')
    expect(formatNumber(0.5)).toBe('0.5')
    expect(formatNumber(-1)).toBe('-1')
    expect(formatNumber(123456.1234567)).toBe('123456.123457')
    expect(() => formatNumber(Number.NaN)).toThrow(RangeError)
  })
})
