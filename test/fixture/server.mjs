/**
 * Language server stand-in for the tests
 *
 * Speaks enough of the Language Server Protocol over stdio for the client to
 * start, query and stop it: symbols come from `function`, `class` and `const`
 * lines, references from every whole word match in the opened files, and
 * calls from a declared function's name followed by `(` inside a body that
 * ends at the first `}` line with the declaration's indent. Like
 * typescript-language-server, a hover first asks the client for its
 * `workspace/configuration`. With `FIXTURE_STUBBORN=1` it ignores SIGTERM and
 * the exit notification, as a server that hangs on shutdown would, and with
 * `FIXTURE_NOISY=1` it writes more to stderr than a pipe holds. `FIXTURE_HOVER`
 * picks the shape of a hover: `array`, `empty`, `marked`, `plaintext` or
 * `string`, markdown `MarkupContent` otherwise, and `uses` answers null on a
 * declaring line, as bash-language-server does. With `FIXTURE_WIDE=1` the
 * document symbols are flat and start a line above the name, as pyright
 * starts a decorated class at its decorator. `FIXTURE_FAIL` is written to
 * stderr before the stand-in exits with code 1, as a server that cannot start.
 * With `FIXTURE_ALIASES=1` the workspace symbols also list imported names.
 *
 * @module test/fixture/server
 * @author AXIVO
 * @license BSD-3-Clause
 */

import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createMessageConnection, StreamMessageReader, StreamMessageWriter } from 'vscode-jsonrpc/node.js';

const connection = createMessageConnection(new StreamMessageReader(process.stdin), new StreamMessageWriter(process.stdout));
const documents = new Map();
const stubborn = process.env.FIXTURE_STUBBORN === '1';
const wide = process.env.FIXTURE_WIDE === '1';
const aliases = process.env.FIXTURE_ALIASES === '1';
const declaration = /\b(?:class|const|function|interface)\s+([A-Za-z_$][\w$]*)/;

/**
 * Gets the text of a document, read from disk when it was not opened, as a real server would
 */
function getText(uri) {
  if (!documents.has(uri)) {
    try {
      return readFileSync(fileURLToPath(uri), 'utf8');
    } catch {
      return '';
    }
  }
  return documents.get(uri);
}

/**
 * Lists the names a document imports, as typescript-language-server lists them among workspace symbols
 */
function getImports(uri) {
  const imports = [];
  getText(uri).split('\n').forEach((text, line) => {
    const names = /^import (?:type )?\{([^}]*)\}/.exec(text);
    for (const name of names ? names[1].split(',').map((part) => part.trim()).filter(Boolean) : []) {
      const character = text.indexOf(name);
      imports.push({ kind: 13, location: { range: { end: { character: character + name.length, line }, start: { character, line } }, uri }, name });
    }
  });
  return imports;
}

/**
 * Lists the symbols a document declares, one per declaring line
 */
function getSymbols(uri) {
  const symbols = [];
  getText(uri).split('\n').forEach((text, line) => {
    const match = declaration.exec(text);
    if (match) {
      const character = text.indexOf(match[1], match.index);
      const kind = text.includes('class') ? 5 : text.includes('function') ? 12 : 13;
      const range = { end: { character: character + match[1].length, line }, start: { character, line } };
      symbols.push({ kind, location: { range, uri }, name: match[1] });
    }
  });
  return symbols;
}

/**
 * Builds the call hierarchy item of a declared symbol, its range running to the end of its body
 */
function getItem(symbol) {
  const lines = getText(symbol.location.uri).split('\n');
  const start = symbol.location.range.start.line;
  const indent = /^\s*/.exec(lines[start] ?? '')[0];
  let end = start;
  while (end < lines.length - 1 && lines[end] !== `${indent}}` && !(end === start && /;\s*$/.test(lines[end]))) {
    end += 1;
  }
  return { kind: symbol.kind, name: symbol.name, range: { end: { character: 1, line: end }, start: { character: 0, line: start } }, selectionRange: symbol.location.range, uri: symbol.location.uri };
}

/**
 * Lists the declared functions, as call hierarchy items
 */
function getItems() {
  return [...documents.keys()].flatMap(getSymbols).filter((symbol) => symbol.kind === 12).map(getItem);
}

/**
 * Lists the calls of declared functions inside lines of a document, each with its range
 */
function getCalls(uri, from, to) {
  const names = new Set(getItems().map((item) => item.name));
  const calls = [];
  (documents.get(uri) ?? '').split('\n').forEach((text, line) => {
    if (line < from || line > to) {
      return;
    }
    for (const match of text.matchAll(/([A-Za-z_$][\w$]*)\(/g)) {
      if (names.has(match[1]) && !/\bfunction\s+$/.test(text.slice(0, match.index))) {
        calls.push({ name: match[1], range: { end: { character: match.index + match[1].length, line }, start: { character: match.index, line } } });
      }
    }
  });
  return calls;
}

/**
 * Lists the classes of the files beside a document, read from disk, each with the class it extends
 */
function getClasses(uri) {
  const folder = dirname(fileURLToPath(uri));
  return readdirSync(folder).filter((name) => name.endsWith('.ts')).flatMap((name) => {
    const file = pathToFileURL(join(folder, name)).href;
    return getText(file).split('\n').flatMap((text, line) => {
      const match = /\bclass\s+([A-Za-z_$][\w$]*)(?:\s+extends\s+([A-Za-z_$][\w$]*))?/.exec(text);
      if (!match) {
        return [];
      }
      const character = text.indexOf(match[1], match.index);
      const range = { end: { character: character + match[1].length, line }, start: { character, line } };
      return [{ base: match[2], item: { kind: 5, name: match[1], range, selectionRange: range, uri: file } }];
    });
  });
}

/**
 * Gets the word under a position
 */
function getWord(uri, position) {
  const text = (documents.get(uri) ?? '').split('\n')[position.line] ?? '';
  const words = [...text.matchAll(/[A-Za-z_$][\w$]*/g)];
  const word = words.find((match) => match.index <= position.character && position.character <= match.index + match[0].length);
  return word ? word[0] : undefined;
}

if (process.env.FIXTURE_FAIL) {
  process.stderr.write(`${process.env.FIXTURE_FAIL}\n`);
  process.exit(1);
}
if (stubborn) {
  process.on('SIGTERM', () => undefined);
}
connection.onRequest('initialize', () => {
  if (process.env.FIXTURE_NOISY === '1') {
    process.stderr.write(`${'noise '.repeat(20)}\n`.repeat(4000));
  }
  return initialize;
});
const initialize = ({
  capabilities: {
    callHierarchyProvider: true,
    definitionProvider: true,
    documentFormattingProvider: true,
    documentRangeFormattingProvider: true,
    documentSymbolProvider: true,
    hoverProvider: true,
    referencesProvider: true,
    signatureHelpProvider: { triggerCharacters: ['('] },
    textDocumentSync: 1,
    typeHierarchyProvider: true,
    workspaceSymbolProvider: true
  },
  serverInfo: { name: 'fixture', version: '1.0.0' }
});
connection.onNotification('textDocument/didOpen', (params) => {
  documents.set(params.textDocument.uri, params.textDocument.text);
});
connection.onRequest('textDocument/documentSymbol', (params) => getSymbols(params.textDocument.uri).map((symbol) => wide ? {
  kind: symbol.kind,
  location: { range: { end: getItem(symbol).range.end, start: { character: 0, line: Math.max(symbol.location.range.start.line - 1, 0) } }, uri: symbol.location.uri },
  name: symbol.name
} : {
  kind: symbol.kind,
  name: symbol.name,
  range: getItem(symbol).range,
  selectionRange: symbol.location.range
}));
connection.onRequest('workspace/symbol', (params) => [...documents.keys()].flatMap((uri) => [...getSymbols(uri), ...(aliases ? getImports(uri) : [])]).filter((symbol) => symbol.name.includes(params.query ?? '')));
connection.onRequest('textDocument/definition', (params) => {
  const word = getWord(params.textDocument.uri, params.position);
  return [...documents.keys()].flatMap(getSymbols).filter((symbol) => symbol.name === word).map((symbol) => symbol.location);
});
connection.onRequest('textDocument/references', (params) => {
  const word = getWord(params.textDocument.uri, params.position);
  if (!word) {
    return [];
  }
  const locations = [];
  for (const [uri, text] of documents) {
    text.split('\n').forEach((line, index) => {
      for (const match of line.matchAll(new RegExp(`\\b${word}\\b`, 'g'))) {
        locations.push({ range: { end: { character: match.index + word.length, line: index }, start: { character: match.index, line: index } }, uri });
      }
    });
  }
  return locations;
});
connection.onRequest('textDocument/hover', async (params) => {
  const settings = await connection.sendRequest('workspace/configuration', { items: [{ section: 'typescript.format' }, { section: 'missing' }] });
  const word = getWord(params.textDocument.uri, params.position);
  if (!word || (process.env.FIXTURE_HOVER === 'uses' && getSymbols(params.textDocument.uri).some((symbol) => symbol.location.range.start.line === params.position.line))) {
    return null;
  }
  const value = `\`${word}\` ${JSON.stringify(settings)}`;
  const range = { end: { character: params.position.character, line: params.position.line }, start: { character: 0, line: params.position.line } };
  switch (process.env.FIXTURE_HOVER) {
    case 'array':
      return { contents: [{ language: 'typescript', value: `function ${word}()` }, 'The *greeting* of a name.'] };
    case 'empty':
      return { contents: '' };
    case 'marked':
      return { contents: { language: 'typescript', value: `function ${word}()` }, range };
    case 'plaintext':
      return { contents: { kind: 'plaintext', value: `function ${word}()\n  greets a name` } };
    case 'string':
      return { contents: `**${word}**\n\n---\nSection one` };
    default:
      return { contents: { kind: 'markdown', value } };
  }
});
connection.onRequest('textDocument/signatureHelp', () => null);
connection.onRequest('textDocument/prepareCallHierarchy', (params) => {
  const word = getWord(params.textDocument.uri, params.position);
  return getItems().filter((item) => item.name === word && item.uri === params.textDocument.uri);
});
connection.onRequest('callHierarchy/incomingCalls', (params) => {
  const incoming = [];
  for (const from of getItems()) {
    const fromRanges = getCalls(from.uri, from.range.start.line, from.range.end.line).filter((call) => call.name === params.item.name).map((call) => call.range);
    if (fromRanges.length) {
      incoming.push({ from, fromRanges });
    }
  }
  return incoming;
});
connection.onRequest('callHierarchy/outgoingCalls', (params) => {
  const outgoing = new Map();
  for (const call of getCalls(params.item.uri, params.item.range.start.line, params.item.range.end.line)) {
    const text = documents.get(params.item.uri) ?? '';
    const named = getItems().filter((item) => item.name === call.name);
    const to = named.find((item) => item.uri === params.item.uri) ?? named.find((item) => text.includes(`/${item.uri.split('/').at(-1).replace(/\.ts$/, '.js')}'`)) ?? named[0];
    if (to) {
      const entry = outgoing.get(to.name) ?? { fromRanges: [], to };
      entry.fromRanges.push(call.range);
      outgoing.set(to.name, entry);
    }
  }
  return [...outgoing.values()];
});
connection.onRequest('textDocument/prepareTypeHierarchy', (params) => {
  const word = getWord(params.textDocument.uri, params.position);
  return getClasses(params.textDocument.uri).filter((entry) => entry.item.name === word).map((entry) => entry.item);
});
connection.onRequest('typeHierarchy/supertypes', (params) => {
  const classes = getClasses(params.item.uri);
  const base = classes.find((entry) => entry.item.name === params.item.name)?.base;
  return classes.filter((entry) => entry.item.name === base).map((entry) => entry.item);
});
connection.onRequest('typeHierarchy/subtypes', (params) => getClasses(params.item.uri).filter((entry) => entry.base === params.item.name).map((entry) => entry.item));
connection.onRequest('textDocument/formatting', (params) => [{ newText: JSON.stringify(params.options), range: { end: { character: 0, line: 0 }, start: { character: 0, line: 0 } } }]);
connection.onRequest('textDocument/rangeFormatting', (params) => [{ newText: JSON.stringify(params.options), range: params.range }]);
connection.onRequest('shutdown', () => null);
connection.onNotification('exit', () => {
  if (!stubborn) {
    process.exit(0);
  }
});
connection.listen();
