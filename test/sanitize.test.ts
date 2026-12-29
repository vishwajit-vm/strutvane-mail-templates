/**
 * The HTML sanitiser, attack by attack, then fuzzed: whatever goes in, a spec-compliant parser
 * (parse5) reading the output finds only allowlisted elements and attributes, safe URLs, no
 * comments, and sanitising the output again changes nothing (idempotence).
 */
import * as fc from 'fast-check'
import { type DefaultTreeAdapterMap, parseFragment } from 'parse5'
import { describe, expect, it } from 'vitest'
import { sanitizeStyle } from '../src/html/css.ts'
import { decodeAttribute, escapeAttribute } from '../src/html/entities.ts'
import {
  ALLOWED_ELEMENTS,
  escapeVisibleText,
  IMAGE_SCHEMES,
  LINK_SCHEMES,
  safeUrl,
  sanitizeHtml,
} from '../src/html/sanitize.ts'
import { asciiLower, tokenize } from '../src/html/tokenizer.ts'

type Node = DefaultTreeAdapterMap['childNode']

const URL_ATTRIBUTES = new Set(['href', 'src'])
const SAFE_URL = /^(?:https?:|mailto:|cid:|#)/i

/** Walk parse5's tree of `html` and return every violation of the output invariant. */
function violations(html: string): string[] {
  const found: string[] = []
  const walk = (nodes: readonly Node[]): void => {
    for (const node of nodes) {
      if (node.nodeName === '#comment') found.push('comment')
      if ('tagName' in node) {
        if (!ALLOWED_ELEMENTS.has(node.tagName)) found.push(`element ${node.tagName}`)
        for (const attribute of node.attrs) {
          if (/^on/i.test(attribute.name)) found.push(`handler ${attribute.name}`)
          if (URL_ATTRIBUTES.has(attribute.name)) {
            // biome-ignore lint/suspicious/noControlCharactersInRegex: URL parsers strip these.
            const value = attribute.value.replace(/[\u0000-\u0020]/g, '')
            if (!SAFE_URL.test(value)) found.push(`url ${attribute.value}`)
          }
          if (
            attribute.name === 'style' &&
            /url\(|expression|@import|behavior|binding/i.test(attribute.value)
          )
            found.push('style')
        }
      }
      if ('childNodes' in node) walk(node.childNodes)
    }
  }
  walk(parseFragment(html).childNodes)
  return found
}

describe('sanitizeHtml: attacks', () => {
  it.each([
    ['<script>alert(1)</script>', '', 'script'],
    ['<SCRIPT SRC=//x.js></SCRIPT>', '', 'script'],
    ['<img src=x onerror=alert(1)>', '<img>', 'img@src'],
    [
      '<img src="https://x/y.png" onerror="alert(1)">',
      '<img src="https://x/y.png">',
      'img@onerror',
    ],
    ['<a href="javascript:alert(1)">x</a>', '<a>x</a>', 'a@href'],
    ['<a href="&#106;avascript:alert(1)">x</a>', '<a>x</a>', 'a@href'],
    ['<a href="java&#x09;script:alert(1)">x</a>', '<a>x</a>', 'a@href'],
    ['<a href=" javascript:alert(1)">x</a>', '<a>x</a>', 'a@href'],
    ['<a href="jav\nascript:alert(1)">x</a>', '<a>x</a>', 'a@href'],
    ['<a href="javascript&colon;alert(1)">x</a>', '<a>x</a>', 'a@href'],
    ['<a href="data:text/html;base64,PHNjcmlwdD4=">x</a>', '<a>x</a>', 'a@href'],
    ['<a href="vbscript:msgbox">x</a>', '<a>x</a>', 'a@href'],
    ['<a href="&unknownentity;javascript:x">x</a>', '<a>x</a>', 'a@href'],
    ['<svg><script>alert(1)</script></svg>', '', 'svg'],
    ['<math><mi xlink:href="javascript:x">x</mi></math>', '', 'math'],
    ['<iframe src="https://evil"></iframe>', '', 'iframe'],
    ['<style>body{background:url(x)}</style>', '', 'style'],
    ['<p style="background:url(https://track/x)">x</p>', '<p>x</p>', 'p@style'],
    ['<p style="width: expression(alert(1))">x</p>', '<p>x</p>', 'p@style'],
    ['<p style="-moz-binding: url(x)">x</p>', '<p>x</p>', 'p@style'],
    ['<p style="position: fixed">x</p>', '<p>x</p>', 'p@style'],
    ['<!-- secret --><p>x</p>', '<p>x</p>', 'comment'],
    ['<!--><script>alert(1)</script>-->', '--&gt;', 'comment'],
    ['<form action="https://evil"><input name="password"></form>', '', 'form'],
    ['<meta http-equiv="refresh" content="0;url=https://evil">', '', 'meta'],
    ['<base href="https://evil/">', '', 'base'],
    ['<link rel=stylesheet href=https://evil>', '', 'link'],
    ['<object data="x"></object>', '', 'object'],
    ['<template><img src=x onerror=alert(1)></template>', '', 'template'],
    // Browsers with scripting read <noscript> as raw text: the <img> after </noscript> is real
    // markup, so it is checked like any other tag (its relative src and its handler go).
    [
      '<noscript><p title="</noscript><img src=x onerror=alert(1)>"></noscript>',
      '<img>"&gt;',
      'img@onerror',
    ],
    ['<textarea><img src=x onerror=alert(1)></textarea>', '', 'textarea'],
    ['<title><img src=x onerror=alert(1)></title>', '', 'title'],
    ['<xmp><img src=x onerror=alert(1)></xmp>', '', 'xmp'],
    ['<a href="https://x" target="_top">x</a>', '<a href="https://x">x</a>', 'a@target'],
    ['<p id="x">x</p>', '<p>x</p>', 'p@id'],
    ['<img src="javascript:alert(1)">', '<img>', 'img@src'],
    ['<img src="mailto:x@y">', '<img>', 'img@src'],
  ])('%s', (input, html, removed) => {
    const result = sanitizeHtml(input)
    expect(result.html).toBe(html)
    expect(result.removed).toContain(removed)
    expect(violations(result.html)).toEqual([])
  })

  it('keeps allowed markup, rewritten canonically', () => {
    const result = sanitizeHtml(
      '<P CLASS=lead>Hi <B>there</B><BR/><a HREF=\'https://example.com/?a=1&b=2\' target=_blank>go</a><img src=cid:logo alt="Logo"></P>',
    )
    expect(result.removed).toEqual([])
    expect(result.html).toBe(
      '<p class="mt-lead">Hi <b>there</b><br><a href="https://example.com/?a=1&amp;b=2" target="_blank" rel="noopener noreferrer">go</a><img src="cid:logo" alt="Logo"></p>',
    )
  })

  it('keeps tables, lists and inline styles mail clients rely on', () => {
    const input =
      '<table width="100%" cellpadding="0" bgcolor="#ffffff"><tr><td style="color: #333; font-family: \'Helvetica Neue\', Arial; padding: 8px 4px;" align="center">x</td></tr></table><ul><li>a</li></ul>'
    const result = sanitizeHtml(input)
    expect(result.removed).toEqual([])
    expect(result.html).toContain(
      'style="color: #333; font-family: &#39;Helvetica Neue&#39;, Arial; padding: 8px 4px;"',
    )
    expect(violations(result.html)).toEqual([])
  })

  it('closes what is left open and drops stray end tags', () => {
    expect(sanitizeHtml('<p><b>x').html).toBe('<p><b>x</b></p>')
    expect(sanitizeHtml('</b>x</p><br></br>').html).toBe('x<br>')
    expect(sanitizeHtml('<p><b>x</p>y').html).toBe('<p><b>x</b></p>y')
    expect(sanitizeHtml('<p>x</>y').html).toBe('<p>xy</p>')
  })

  it('escapes text but keeps well-formed references', () => {
    expect(sanitizeHtml('a < b & c &eacute; &#8364; &amp; 1>0').html).toBe(
      'a &lt; b &amp; c &eacute; &#8364; &amp; 1&gt;0',
    )
    expect(sanitizeHtml('&lt;script&gt;').html).toBe('&lt;script&gt;')
  })

  it('drops tags whose input ends inside them', () => {
    expect(sanitizeHtml('<p>x<a href="').html).toBe('<p>x</p>')
    expect(sanitizeHtml('<p>x<a href=x').html).toBe('<p>x</p>')
    expect(sanitizeHtml('x</p').html).toBe('x')
    expect(sanitizeHtml('<script>never closed').html).toBe('')
  })

  it('handles nested dropped subtrees of the same name', () => {
    expect(sanitizeHtml('<svg><svg></svg><script>x</script></svg><p>after</p>').html).toBe(
      '<p>after</p>',
    )
  })

  it('keeps the first of two attributes with one name (as browsers do)', () => {
    expect(sanitizeHtml('<a href="https://ok" href="javascript:x">x</a>').html).toBe(
      '<a href="https://ok">x</a>',
    )
  })

  it('treats a < that starts no tag as text, and bogus comments as comments', () => {
    expect(sanitizeHtml('1 < 2 <3 <').html).toBe('1 &lt; 2 &lt;3 &lt;')
    expect(sanitizeHtml('<?php echo 1 ?>x</3>y<!doctype html>z').html).toBe('xyz')
  })

  it('reports removed items deduplicated, bounded and with safe names only', () => {
    const many = Array.from({ length: 30 }, (_, i) => `<x${i}a></x${i}a>`).join('')
    expect(sanitizeHtml(many).removed.length).toBeLessThanOrEqual(20)
    expect(sanitizeHtml('<scr\u00efpt>x').removed).toEqual(['other'])
    expect(sanitizeHtml('<p onclick=a onclick=b>x</p>').removed).toEqual(['p@onclick'])
  })
})

describe('sanitizeHtml: attribute rules', () => {
  it.each([
    ['<p class="a b-c_d">x</p>', '<p class="mt-a mt-b-c_d">x</p>'],
    ['<p class="a;b">x</p>', '<p>x</p>'],
    ['<p title="Hello &quot;you&quot;">x</p>', '<p title="Hello &quot;you&quot;">x</p>'],
    ['<p dir="RTL" lang="pt-BR">x</p>', '<p dir="rtl" lang="pt-BR">x</p>'],
    ['<p dir="sideways" lang="&lt;x&gt;">x</p>', '<p>x</p>'],
    [
      '<td align="CENTER" valign="top" width="50%" height="20" colspan="2" rowspan="3">x</td>',
      '<td align="center" valign="top" width="50%" height="20" colspan="2" rowspan="3">x</td>',
    ],
    ['<td align="middle" valign="x" width="50px" colspan="-1">x</td>', '<td>x</td>'],
    [
      '<table border="1" cellpadding="2" cellspacing="0" bgcolor="#fff">',
      '<table border="1" cellpadding="2" cellspacing="0" bgcolor="#fff"></table>',
    ],
    ['<table border="x" cellpadding="a" cellspacing="-" bgcolor="url(x)">', '<table></table>'],
    ['<img src="https://x/y.png" alt="A logo">', '<img src="https://x/y.png" alt="A logo">'],
    [`<img alt="${'a'.repeat(501)}">`, '<img>'],
    [`<p title="${'a'.repeat(501)}">x</p>`, '<p>x</p>'],
    ['<a href="#section">x</a>', '<a href="#section">x</a>'],
    ['<a href="mailto:help@example.com">x</a>', '<a href="mailto:help@example.com">x</a>'],
    ['<p style="">x</p>', '<p>x</p>'],
  ])('%s', (input, html) => {
    expect(sanitizeHtml(input).html).toBe(html)
  })
})

describe('sanitizeHtml: invariants (fuzz)', () => {
  const fragments = fc.constantFrom(
    '<',
    '>',
    '/',
    '"',
    "'",
    '=',
    ' ',
    '\n',
    '\t',
    '&',
    ';',
    '#',
    '!',
    '-',
    '?',
    'x',
    'script',
    'style',
    'svg',
    'a',
    'img',
    'p',
    'b',
    'href',
    'src',
    'onerror',
    'javascript:',
    'https:',
    'style',
    '<!--',
    '-->',
    '--!>',
    '</',
    '&#x6a;',
    '&colon;',
    '&#9;',
    'url(',
    'expression(',
    'textarea',
    'noscript',
    'iframe',
    'title',
    'template',
    'math',
    '<![CDATA[',
    ']]>',
    'xmp',
    'plaintext',
    'target',
    '_blank',
    'cid:',
    'mailto:',
    'data:',
  )

  it('never emits anything outside the allowlist and is idempotent', async () => {
    await fc.assert(
      fc.property(fc.array(fragments, { maxLength: 60 }), (parts) => {
        const input = parts.join('')
        const once = sanitizeHtml(input).html
        expect(violations(once)).toEqual([])
        expect(sanitizeHtml(once).html).toBe(once)
        expect(sanitizeHtml(once).removed).toEqual([])
      }),
      { numRuns: 3000 },
    )
  })

  it('never throws on arbitrary strings', async () => {
    await fc.assert(
      fc.property(fc.string({ maxLength: 400 }), (input) => {
        const once = sanitizeHtml(input).html
        expect(violations(once)).toEqual([])
        expect(sanitizeHtml(once).html).toBe(once)
      }),
      { numRuns: 1000 },
    )
  })

  it('stays fast on large hostile input', () => {
    const started = performance.now()
    sanitizeHtml('<a '.repeat(20_000))
    sanitizeHtml('<!--'.repeat(20_000))
    sanitizeHtml('<p title="'.repeat(20_000))
    sanitizeHtml(`<textarea>${'</textare'.repeat(20_000)}`)
    sanitizeHtml('&'.repeat(100_000))
    expect(performance.now() - started).toBeLessThan(5_000)
  })
})

describe('helpers', () => {
  it('decodes references in attribute values', () => {
    expect(decodeAttribute('&#106;&#x61;&#X76;a&colon;&amp;&lt;&quot;&nbsp;')).toBe(
      'java:&<"\u00a0',
    )
    expect(decodeAttribute('&#106avascript')).toBe('javascript')
    expect(decodeAttribute('a & b &; &#;')).toBe('a & b &; &#;')
    expect(decodeAttribute('&#0;&#xD800;&#x110000;')).toBe('\ufffd\ufffd\ufffd')
    expect(decodeAttribute('&bogus;')).toBeUndefined()
    expect(decodeAttribute('&constructor;')).toBeUndefined()
  })

  it('escapes attributes and text', () => {
    expect(escapeAttribute('a"b\'c<d>e&\u0000')).toBe('a&quot;b&#39;c&lt;d&gt;e&amp;')
    expect(escapeVisibleText('<&amp;&x &#1;\u0000').text).toBe('&lt;&amp;&amp;x &#1;')
  })

  it('checks URLs', () => {
    expect(safeUrl('#top', LINK_SCHEMES, true)).toBe('#top')
    expect(safeUrl('#top', IMAGE_SCHEMES, false)).toBeUndefined()
    expect(safeUrl(' https://x ', LINK_SCHEMES, true)).toBe('https://x')
    expect(safeUrl('https://', LINK_SCHEMES, true)).toBeUndefined()
    expect(safeUrl('https://[bad', LINK_SCHEMES, true)).toBeUndefined()
    expect(safeUrl('https://x/\u0001y', LINK_SCHEMES, true)).toBeUndefined()
    expect(safeUrl('https://x/\u0001', LINK_SCHEMES, true)).toBe('https://x/')
    expect(safeUrl('/relative', LINK_SCHEMES, true)).toBeUndefined()
    expect(safeUrl('', LINK_SCHEMES, true)).toBeUndefined()
  })

  it('sanitises styles', () => {
    expect(sanitizeStyle('color: red; background: url(x)')).toEqual({
      style: 'color: red;',
      dropped: 1,
    })
    expect(sanitizeStyle('COLOR: Red;;')).toEqual({ style: 'color: Red;', dropped: 0 })
    expect(sanitizeStyle('color: rgb(1, 2, 3); width: calc(100% - 4px)').dropped).toBe(0)
    expect(sanitizeStyle('color').dropped).toBe(1)
    expect(sanitizeStyle('color: ').dropped).toBe(1)
    expect(sanitizeStyle('color: "red"').dropped).toBe(1)
    expect(sanitizeStyle("font-family: 'Open Sans', serif").dropped).toBe(0)
    expect(sanitizeStyle("font-family: 'a;b'").dropped).toBeGreaterThan(0)
    expect(sanitizeStyle("font-family: 'unclosed").dropped).toBe(1)
    expect(sanitizeStyle('width: min(1px, 2px))').dropped).toBe(1)
    expect(sanitizeStyle('width: (1px').dropped).toBe(1)
    expect(sanitizeStyle('color: red\\9').dropped).toBe(1)
    expect(sanitizeStyle(`color: ${'a'.repeat(400)}`).dropped).toBe(1)
    expect(sanitizeStyle('color: var(--x)').dropped).toBe(1)
  })

  it('tokenizes and lowercases ASCII only', () => {
    expect(asciiLower('ABCİ')).toBe('abcİ')
    expect(tokenize('<P a=1 B="2" c=\'3\' d>x</P>')).toMatchObject([
      {
        type: 'start',
        name: 'p',
        attrs: [
          { name: 'a', value: '1', quoted: false },
          { name: 'b', value: '2', quoted: true },
          { name: 'c', value: '3' },
          { name: 'd', value: '' },
        ],
      },
      { type: 'text', raw: 'x' },
      { type: 'end', name: 'p' },
    ])
    expect(tokenize('<plaintext><b>')).toMatchObject([
      { type: 'start', name: 'plaintext' },
      { type: 'rawtext' },
    ])
    expect(tokenize('<!---->x')).toMatchObject([{ type: 'comment' }, { type: 'text', raw: 'x' }])
    expect(tokenize('<!-- a --!>x')).toMatchObject([
      { type: 'comment' },
      { type: 'text', raw: 'x' },
    ])
    expect(tokenize('<!-- open')).toMatchObject([{ type: 'comment' }])
    expect(tokenize('<p =a=b>')).toMatchObject([
      { type: 'start', attrs: [{ name: '=a', value: 'b' }] },
    ])
  })
})
