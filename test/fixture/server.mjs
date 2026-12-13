/**
 * Language server stand-in for the tests
 *
 * Speaks enough of the Language Server Protocol over stdio for the client to
 * start, query and stop it: symbols come from `function`, `class` and `const`
 * lines, references from every whole word match in the opened files. Like
 * typescript-language-server, a hover first asks the client for its
 * `workspace/configuration`. With `FIXTURE_STUBBORN=1` it ignores SIGTERM and
 * the exit notification, as a server that hangs on shutdown would, and with
 * `FIXTURE_NOISY=1` it writes more to stderr than a pipe holds.
 *
 * @module test/fixture/server
 * @author AXIVO
 * @license BSD-3-Clause
 */

import { createMessageConnection, StreamMessageReader, StreamMessageWriter } from 'vscode-jsonrpc/node.js';

const connection = createMessageConnection(new StreamMessageReader(process.stdin), new StreamMessageWriter(process.stdout));
const documents = new Map();
const stubborn = process.env.FIXTURE_STUBBORN === '1';
const declaration = /\b(?:class|const|function|interface)\s+([A-Za-z_$][\w$]*)/;

/**
 * Lists the symbols a document declares, one per declaring line
 */
function getSymbols(uri) {
  const symbols = [];
  (documents.get(uri) ?? '').split('\n').forEach((text, line) => {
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
 * Gets the word under a position
 */
function getWord(uri, position) {
  const text = (documents.get(uri) ?? '').split('\n')[position.line] ?? '';
  const words = [...text.matchAll(/[A-Za-z_$][\w$]*/g)];
  const word = words.find((match) => match.index <= position.character && position.character <= match.index + match[0].length);
  return word ? word[0] : undefined;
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
    definitionProvider: true,
    documentFormattingProvider: true,
    documentRangeFormattingProvider: true,
    documentSymbolProvider: true,
    hoverProvider: true,
    referencesProvider: true,
    textDocumentSync: 1,
    workspaceSymbolProvider: true
  },
  serverInfo: { name: 'fixture', version: '1.0.0' }
});
connection.onNotification('textDocument/didOpen', (params) => {
  documents.set(params.textDocument.uri, params.textDocument.text);
});
connection.onRequest('textDocument/documentSymbol', (params) => getSymbols(params.textDocument.uri).map((symbol) => ({
  kind: symbol.kind,
  name: symbol.name,
  range: symbol.location.range,
  selectionRange: symbol.location.range
})));
connection.onRequest('workspace/symbol', (params) => [...documents.keys()].flatMap(getSymbols).filter((symbol) => symbol.name.includes(params.query ?? '')));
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
  return word ? { contents: { kind: 'markdown', value: `\`${word}\` ${JSON.stringify(settings)}` } } : null;
});
connection.onRequest('textDocument/formatting', (params) => [{ newText: JSON.stringify(params.options), range: { end: { character: 0, line: 0 }, start: { character: 0, line: 0 } } }]);
connection.onRequest('textDocument/rangeFormatting', (params) => [{ newText: JSON.stringify(params.options), range: params.range }]);
connection.onRequest('shutdown', () => null);
connection.onNotification('exit', () => {
  if (!stubborn) {
    process.exit(0);
  }
});
connection.listen();
