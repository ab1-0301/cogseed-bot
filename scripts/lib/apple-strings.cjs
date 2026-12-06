'use strict';

function parseAppleStrings(text, label = 'InfoPlist.strings') {
  text = String(text || '').replace(/^\uFEFF/, '');
  let offset = 0;
  const values = {};

  function fail(message) {
    throw new Error(`[packaged-resource-gate] invalid ${label} at offset ${offset}: ${message}`);
  }

  function skipTrivia() {
    while (offset < text.length) {
      if (/\s/.test(text[offset])) {
        offset += 1;
        continue;
      }
      if (text.startsWith('//', offset)) {
        const end = text.indexOf('\n', offset + 2);
        offset = end < 0 ? text.length : end + 1;
        continue;
      }
      if (text.startsWith('/*', offset)) {
        const end = text.indexOf('*/', offset + 2);
        if (end < 0) fail('unterminated block comment');
        offset = end + 2;
        continue;
      }
      break;
    }
  }

  function quoted() {
    skipTrivia();
    if (text[offset] !== '"') fail('expected a quoted string');
    offset += 1;
    let value = '';
    while (offset < text.length) {
      const char = text[offset++];
      if (char === '"') return value;
      if (char !== '\\') {
        value += char;
        continue;
      }
      if (offset >= text.length) fail('unterminated escape sequence');
      const escaped = text[offset++];
      const simple = { n: '\n', r: '\r', t: '\t', '"': '"', '\\': '\\' };
      if (Object.prototype.hasOwnProperty.call(simple, escaped)) {
        value += simple[escaped];
        continue;
      }
      if (escaped === 'u' || escaped === 'U') {
        const hex = text.slice(offset, offset + 4);
        if (!/^[0-9a-fA-F]{4}$/.test(hex)) fail('invalid Unicode escape');
        value += String.fromCharCode(Number.parseInt(hex, 16));
        offset += 4;
        continue;
      }
      fail(`unsupported escape \\${escaped}`);
    }
    fail('unterminated quoted string');
  }

  skipTrivia();
  while (offset < text.length) {
    const key = quoted();
    skipTrivia();
    if (text[offset] !== '=') fail('expected = after key');
    offset += 1;
    const value = quoted();
    skipTrivia();
    if (text[offset] !== ';') fail('expected ; after value');
    offset += 1;
    if (Object.prototype.hasOwnProperty.call(values, key)) fail(`duplicate key ${key}`);
    values[key] = value;
    skipTrivia();
  }
  return values;
}

module.exports = { parseAppleStrings };
