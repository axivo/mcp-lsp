/**
 * Tests of the requests the client sends to a language server, over a JSON-RPC pair in memory
 *
 * @module test/client
 * @author AXIVO
 * @license BSD-3-Clause
 */

import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';
import { createMessageConnection, type MessageConnection, StreamMessageReader, StreamMessageWriter } from 'vscode-jsonrpc/node.js';
import { Client } from '../../dist/server/client.js';

type Pair = { language: MessageConnection; mcp: MessageConnection };

/**
 * Makes two linked JSON-RPC connections: the client's side, and a made up language server
 */
function getPair(): Pair {
  const up = new PassThrough();
  const down = new PassThrough();
  const mcp = createMessageConnection(new StreamMessageReader(down), new StreamMessageWriter(up));
  const language = createMessageConnection(new StreamMessageReader(up), new StreamMessageWriter(down));
  return { language, mcp };
}

/**
 * Makes a client that holds one connection, for project `fixture`, with no process and no rate limit
 */
function getClient(connection: MessageConnection): Client {
  return Object.assign(Object.create(Client.prototype), {
    checkRateLimit: () => true,
    connections: new Map([['fixture', { connection, initialized: true, name: 'fixture', process: { stdin: {} } }]])
  });
}

test('an aborted tool call sends $/cancelRequest, and the language server sees it', async () => {
  const pair = getPair();
  let cancelled = false;
  let started: () => void = () => undefined;
  const running = new Promise<void>((resolve) => {
    started = resolve;
  });
  pair.language.onRequest('textDocument/hover', (_params, token) => new Promise((resolve) => {
    started();
    token.onCancellationRequested(() => {
      cancelled = true;
      resolve(null);
    });
  }));
  pair.language.listen();
  pair.mcp.listen();
  const controller = new AbortController();
  const answer = getClient(pair.mcp).sendRequest('typescript', 'fixture', 'textDocument/hover', {}, controller.signal);
  await running;
  controller.abort();
  await answer;
  assert.equal(cancelled, true);
  pair.mcp.dispose();
  pair.language.dispose();
});

test('a call that was already aborted sends nothing', async () => {
  const pair = getPair();
  let asked = false;
  pair.language.onRequest('textDocument/hover', () => {
    asked = true;
    return null;
  });
  pair.language.listen();
  pair.mcp.listen();
  const controller = new AbortController();
  controller.abort();
  const answer = await getClient(pair.mcp).sendRequest('typescript', 'fixture', 'textDocument/hover', {}, controller.signal);
  assert.deepEqual(answer, { content: [{ text: "Request cancelled for 'textDocument/hover' method.", type: 'text' }] });
  assert.equal(asked, false);
  pair.mcp.dispose();
  pair.language.dispose();
});

test('a call that is not aborted answers what the language server answers', async () => {
  const pair = getPair();
  pair.language.onRequest('textDocument/hover', () => ({ contents: 'greet' }));
  pair.language.listen();
  pair.mcp.listen();
  const answer = await getClient(pair.mcp).sendRequest('typescript', 'fixture', 'textDocument/hover', {}, new AbortController().signal);
  assert.deepEqual(answer, { contents: 'greet' });
  pair.mcp.dispose();
  pair.language.dispose();
});
