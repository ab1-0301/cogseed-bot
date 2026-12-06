'use strict';

const fs = require('node:fs');
const path = require('node:path');

function peLayout(file, options = {}) {
  const buffer = fs.readFileSync(file);
  if (buffer.length < 0x40 || buffer.toString('ascii', 0, 2) !== 'MZ') {
    throw new Error(`[native-deps-gate] Windows native file is not PE: ${file}`);
  }
  const peOffset = buffer.readUInt32LE(0x3c);
  if (peOffset <= 0 || peOffset + 24 > buffer.length || buffer.toString('ascii', peOffset, peOffset + 4) !== 'PE\0\0') {
    throw new Error(`[native-deps-gate] Windows native file has an invalid PE header: ${file}`);
  }
  const sectionCount = buffer.readUInt16LE(peOffset + 6);
  const optionalSize = buffer.readUInt16LE(peOffset + 20);
  if (optionalSize === 0 && options.allowMinimalPe) return { buffer, minimal: true };
  const optionalOffset = peOffset + 24;
  if (optionalSize < 96 || optionalOffset + optionalSize > buffer.length) {
    throw new Error(`[native-deps-gate] Windows native file has an invalid optional header: ${file}`);
  }
  const magic = buffer.readUInt16LE(optionalOffset);
  const is64 = magic === 0x20b;
  if (!is64 && magic !== 0x10b) {
    throw new Error(`[native-deps-gate] Windows native file has an unsupported PE optional header: ${file}`);
  }
  const dataDirectoryOffset = optionalOffset + (is64 ? 112 : 96);
  const sectionOffset = optionalOffset + optionalSize;
  if (dataDirectoryOffset + 16 > optionalOffset + optionalSize || sectionOffset + sectionCount * 40 > buffer.length) {
    throw new Error(`[native-deps-gate] Windows native file has truncated PE metadata: ${file}`);
  }
  const sections = [];
  for (let index = 0; index < sectionCount; index += 1) {
    const offset = sectionOffset + index * 40;
    sections.push({
      virtualSize: buffer.readUInt32LE(offset + 8),
      virtualAddress: buffer.readUInt32LE(offset + 12),
      rawSize: buffer.readUInt32LE(offset + 16),
      rawOffset: buffer.readUInt32LE(offset + 20),
    });
  }
  return {
    buffer,
    file,
    is64,
    dataDirectoryOffset,
    sizeOfHeaders: buffer.readUInt32LE(optionalOffset + 60),
    sections,
  };
}

function peRvaOffset(layout, rva, size = 1) {
  if (rva < layout.sizeOfHeaders && rva + size <= layout.buffer.length) return rva;
  for (const section of layout.sections) {
    const extent = Math.max(section.virtualSize, section.rawSize);
    if (rva < section.virtualAddress || rva + size > section.virtualAddress + extent) continue;
    const offset = section.rawOffset + (rva - section.virtualAddress);
    if (offset >= 0 && offset + size <= layout.buffer.length) return offset;
  }
  throw new Error(`[native-deps-gate] PE RVA 0x${rva.toString(16)} is outside file sections: ${layout.file}`);
}

function peCString(layout, rva) {
  const offset = peRvaOffset(layout, rva);
  let end = offset;
  while (end < layout.buffer.length && layout.buffer[end] !== 0) end += 1;
  if (end >= layout.buffer.length) {
    throw new Error(`[native-deps-gate] unterminated PE string at RVA 0x${rva.toString(16)}: ${layout.file}`);
  }
  return layout.buffer.toString('utf8', offset, end);
}

function readPeImports(file, options = {}) {
  const layout = peLayout(file, options);
  if (layout.minimal) return new Map();
  const directoryRva = layout.buffer.readUInt32LE(layout.dataDirectoryOffset + 8);
  const directorySize = layout.buffer.readUInt32LE(layout.dataDirectoryOffset + 12);
  const imports = new Map();
  if (!directoryRva || !directorySize) return imports;
  let descriptorOffset = peRvaOffset(layout, directoryRva, 20);
  const descriptorEnd = Math.min(layout.buffer.length, descriptorOffset + directorySize);
  for (let count = 0; descriptorOffset + 20 <= descriptorEnd && count < 4096; count += 1, descriptorOffset += 20) {
    const originalThunkRva = layout.buffer.readUInt32LE(descriptorOffset);
    const nameRva = layout.buffer.readUInt32LE(descriptorOffset + 12);
    const firstThunkRva = layout.buffer.readUInt32LE(descriptorOffset + 16);
    if (!originalThunkRva && !nameRva && !firstThunkRva) break;
    const dll = peCString(layout, nameRva);
    const symbols = [];
    const thunkRva = originalThunkRva || firstThunkRva;
    const stride = layout.is64 ? 8 : 4;
    let thunkOffset = peRvaOffset(layout, thunkRva, stride);
    for (let index = 0; index < 1_000_000; index += 1, thunkOffset += stride) {
      if (thunkOffset + stride > layout.buffer.length) {
        throw new Error(`[native-deps-gate] truncated PE import thunk table: ${file}`);
      }
      const value = layout.is64
        ? layout.buffer.readBigUInt64LE(thunkOffset)
        : BigInt(layout.buffer.readUInt32LE(thunkOffset));
      if (value === 0n) break;
      const ordinalFlag = layout.is64 ? (1n << 63n) : (1n << 31n);
      if (value & ordinalFlag) {
        symbols.push({ ordinal: Number(value & 0xFFFFn) });
      } else {
        const nameOffset = peRvaOffset(layout, Number(value), 3);
        let end = nameOffset + 2;
        while (end < layout.buffer.length && layout.buffer[end] !== 0) end += 1;
        if (end >= layout.buffer.length) throw new Error(`[native-deps-gate] unterminated PE import name: ${file}`);
        symbols.push({ name: layout.buffer.toString('utf8', nameOffset + 2, end) });
      }
    }
    imports.set(dll, symbols);
  }
  return imports;
}

function readPeExports(file, options = {}) {
  const layout = peLayout(file, options);
  if (layout.minimal) return { names: new Set(), ordinals: new Set() };
  const directoryRva = layout.buffer.readUInt32LE(layout.dataDirectoryOffset);
  const directorySize = layout.buffer.readUInt32LE(layout.dataDirectoryOffset + 4);
  const names = new Set();
  const ordinals = new Set();
  if (!directoryRva || directorySize < 40) return { names, ordinals };
  const directoryOffset = peRvaOffset(layout, directoryRva, 40);
  const ordinalBase = layout.buffer.readUInt32LE(directoryOffset + 16);
  const functionCount = layout.buffer.readUInt32LE(directoryOffset + 20);
  const nameCount = layout.buffer.readUInt32LE(directoryOffset + 24);
  const functionsRva = layout.buffer.readUInt32LE(directoryOffset + 28);
  const namesRva = layout.buffer.readUInt32LE(directoryOffset + 32);
  for (let index = 0; index < functionCount; index += 1) {
    const offset = peRvaOffset(layout, functionsRva + index * 4, 4);
    if (layout.buffer.readUInt32LE(offset) !== 0) ordinals.add(ordinalBase + index);
  }
  for (let index = 0; index < nameCount; index += 1) {
    const offset = peRvaOffset(layout, namesRva + index * 4, 4);
    names.add(peCString(layout, layout.buffer.readUInt32LE(offset)));
  }
  return { names, ordinals };
}

function windowsNativeFiles(dir, arch, out = []) {
  // ONNX ships bindings for several OSes in one npm package. Its loader picks this exact directory.
  if (dir.endsWith(path.join(path.sep, 'node_modules', 'onnxruntime-node', 'bin', 'napi-v3'))) {
    return windowsNativeFiles(path.join(dir, 'win32', arch), arch, out);
  }
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const absolute = path.join(dir, entry.name);
    if (entry.isDirectory()) windowsNativeFiles(absolute, arch, out);
    else if (entry.isFile() && /\.(?:exe|dll|node|pyd)$/i.test(entry.name)) out.push(absolute);
  }
  return out;
}

function vcRuntimeDll(name) {
  return /^(?:msvcp|vcruntime|vcomp|concrt|mfc|mfcm|vcamp|vccorlib)\d[^/\\]*\.dll$/i.test(name);
}

function caseInsensitiveFile(dir, name, cache) {
  let entries = cache.get(dir);
  if (!entries) {
    try {
      entries = new Map(fs.readdirSync(dir).map((entry) => [entry.toLowerCase(), entry]));
    } catch {
      entries = new Map();
    }
    cache.set(dir, entries);
  }
  const actual = entries.get(name.toLowerCase());
  return actual ? path.join(dir, actual) : null;
}

function resolvePackagedVcDll(appDir, importer, dll, directoryCache) {
  const importerDir = path.dirname(importer);
  const candidates = [importerDir];
  if (!/\.exe$/i.test(importer)) {
    let current = importerDir;
    const appRoot = path.resolve(appDir);
    while (path.resolve(current) !== appRoot) {
      const parent = path.dirname(current);
      const relativeToRoot = path.relative(appRoot, parent);
      if (parent === current || relativeToRoot.startsWith('..') || path.isAbsolute(relativeToRoot)) break;
      current = parent;
      let entries = directoryCache.get(current);
      if (!entries) {
        try { entries = new Map(fs.readdirSync(current).map((entry) => [entry.toLowerCase(), entry])); }
        catch { entries = new Map(); }
        directoryCache.set(current, entries);
      }
      if ([...entries.keys()].some((name) => name.endsWith('.exe'))) {
        candidates.push(current);
        break;
      }
    }
    candidates.push(appRoot);
  }
  for (const dir of candidates) {
    const resolved = caseInsensitiveFile(dir, dll, directoryCache);
    if (resolved) return resolved;
  }
  return null;
}

function verifyWindowsVcImportClosure(appDir, targetArch = 'x64', options = {}) {
  const files = windowsNativeFiles(appDir, targetArch);
  const directoryCache = new Map();
  const exportsCache = new Map();
  let vcImporters = 0;
  for (const file of files) {
    const imports = readPeImports(file, options);
    for (const [dll, symbols] of imports) {
      if (!vcRuntimeDll(dll)) continue;
      vcImporters += 1;
      const runtime = resolvePackagedVcDll(appDir, file, dll, directoryCache);
      if (!runtime) {
        throw new Error(`[native-deps-gate] unresolved application-local VC dependency ${dll}: ${file}`);
      }
      let available = exportsCache.get(runtime);
      if (!available) {
        available = readPeExports(runtime, options);
        exportsCache.set(runtime, available);
      }
      if (options.allowMinimalPe && available.names.size === 0 && available.ordinals.size === 0) continue;
      for (const symbol of symbols) {
        if (symbol.name && !available.names.has(symbol.name)) {
          throw new Error(`[native-deps-gate] ${dll} does not export ${symbol.name} required by ${file}; resolved=${runtime}`);
        }
        if (symbol.ordinal && !available.ordinals.has(symbol.ordinal)) {
          throw new Error(`[native-deps-gate] ${dll} does not export ordinal ${symbol.ordinal} required by ${file}; resolved=${runtime}`);
        }
      }
    }
  }
  if (!options.allowNoVcImports && vcImporters === 0) {
    throw new Error(`[native-deps-gate] packaged Windows app has no detected VC runtime imports: ${appDir}`);
  }
  return `runtime:vc-import-closure:win32-${targetArch}`;
}

module.exports = { verifyWindowsVcImportClosure };
