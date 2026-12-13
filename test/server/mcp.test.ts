/**
 * Tests of the server factory: the 39 tools it registers and the answer of a call, with no language server
 *
 * @module test/mcp
 * @author AXIVO
 * @license BSD-3-Clause
 */

import { InMemoryTransport, type JSONRPCMessage, type McpServer } from '@modelcontextprotocol/server';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Client } from '../../dist/server/client.js';
import { Config } from '../../dist/server/config.js';
import { Logger } from '../../dist/server/logger.js';
import { Mcp } from '../../dist/server/mcp.js';

type Peer = {
  close: () => Promise<void>;
  notify: (method: string, params?: Record<string, unknown>) => Promise<void>;
  request: (method: string, params?: Record<string, unknown>) => Promise<Record<string, unknown>>;
};
type ToolResult = { content: { text: string; type: string }[]; isError?: boolean };

const baseline: { name: string }[] = JSON.parse(readFileSync(new URL('../fixture/tools.json', import.meta.url), 'utf8'));
const config = Config.validate(fileURLToPath(new URL('../fixture/lsp.json', import.meta.url)));
const logger = new Logger(config);
const client = new Client(config, logger, '');
const mcp = new Mcp(client, config, logger, 250, '');

/**
 * Connects a fresh server to an in-memory peer that speaks JSON-RPC, and initializes it
 */
async function connect(server: McpServer): Promise<Peer> {
  const [local, remote] = InMemoryTransport.createLinkedPair();
  const waiting = new Map<number, (message: Record<string, unknown>) => void>();
  let id = 0;
  local.onmessage = (message: JSONRPCMessage) => {
    const answer = message as Record<string, unknown>;
    const resolve = waiting.get(answer.id as number);
    if (resolve) {
      waiting.delete(answer.id as number);
      resolve(answer);
    }
  };
  await server.connect(remote);
  await local.start();
  const request = (method: string, params: Record<string, unknown> = {}) => new Promise<Record<string, unknown>>((resolve) => {
    id += 1;
    waiting.set(id, resolve);
    local.send({ jsonrpc: '2.0', id, method, params } as JSONRPCMessage);
  });
  const notify = (method: string, params?: Record<string, unknown>) => local.send({ jsonrpc: '2.0', method, ...(params ? { params } : {}) } as JSONRPCMessage);
  await request('initialize', { capabilities: {}, clientInfo: { name: 'test', version: '0' }, protocolVersion: '2025-06-18' });
  await notify('notifications/initialized');
  return { close: () => local.close(), notify, request };
}

/**
 * Calls a tool and returns its result
 */
async function call(peer: Peer, name: string, args?: Record<string, unknown>): Promise<ToolResult> {
  const answer = await peer.request('tools/call', args === undefined ? { name } : { arguments: args, name });
  return answer.result as ToolResult;
}

test('createServer() registers the 39 tools of 1.1.0, each with a title and annotations', async () => {
  const peer = await connect(mcp.createServer());
  const answer = await peer.request('tools/list');
  const tools = (answer.result as { tools: { annotations?: object; name: string; title?: string }[] }).tools;
  assert.equal(tools.length, 39);
  assert.deepEqual(tools.map((tool) => tool.name).sort(), baseline.map((row) => row.name));
  for (const tool of tools) {
    assert.ok(tool.title, tool.name);
    assert.ok(tool.annotations, tool.name);
  }
  await peer.close();
});

test('every tool registered is in the table of capabilities, and the other way round', async () => {
  const peer = await connect(mcp.createServer());
  const answer = await peer.request('tools/list');
  const names = (answer.result as { tools: { name: string }[] }).tools.map((tool) => tool.name).sort();
  const table = Object.keys((Mcp as unknown as { tools: Record<string, unknown> }).tools).sort();
  assert.deepEqual(names, table);
  await peer.close();
});

test('a call with no arguments reaches a tool whose inputs are all optional', async () => {
  const peer = await connect(mcp.createServer());
  const result = await call(peer, 'get_server_status');
  assert.equal(result.isError, undefined);
  assert.deepEqual(JSON.parse(result.content[0]?.text ?? ''), { typescript: { languageId: 'typescript', status: 'stopped', uptime: '0ms' } });
  await peer.close();
});

test('a message answers as plain text, as in 1.1.0', async () => {
  const peer = await connect(mcp.createServer());
  const result = await call(peer, 'stop_server', { language_id: 'typescript' });
  assert.deepEqual(result.content, [{ text: "Language server 'typescript' is not running.", type: 'text' }]);
  await peer.close();
});

test('a file no running server owns answers in words, with no language server started', async () => {
  const peer = await connect(mcp.createServer());
  const result = await call(peer, 'get_hover', { character: 0, file_path: '/nowhere/a.ts', line: 0 });
  assert.equal(result.content[0]?.text, 'No language servers are currently running.');
  await peer.close();
});

test('a missing input is refused by the schema, before the handler runs', async () => {
  const peer = await connect(mcp.createServer());
  const result = await call(peer, 'get_hover', { file_path: '/nowhere/a.ts' });
  assert.equal(result.isError, true);
  assert.match(result.content[0]?.text ?? '', /character/);
  await peer.close();
});

test('the factory builds a fresh server each time, around the same client', () => {
  const first = mcp.createServer();
  const second = mcp.createServer();
  assert.notEqual(first, second);
  assert.equal((mcp as unknown as { client: Client }).client, client);
});

test('guard() sends a message as it is, anything else as JSON, and names the tool of an error', async () => {
  const guard = (Mcp.prototype as unknown as { guard: (name: string, handler: (...args: unknown[]) => Promise<unknown>) => (...args: unknown[]) => Promise<ToolResult> }).guard;
  assert.deepEqual(await guard('t', async () => 'plain')(), { content: [{ text: 'plain', type: 'text' }] });
  assert.deepEqual(await guard('t', async () => ({ a: 1 }))(), { content: [{ text: '{"a":1}', type: 'text' }] });
  await assert.rejects(guard('get_hover', async () => {
    throw new Error('boom');
  })({}, { mcpReq: { signal: new AbortController().signal } }), /Tool 'get_hover' failed: boom/);
  const aborted = new AbortController();
  aborted.abort();
  await assert.rejects(guard('get_hover', async () => {
    throw new Error('boom');
  })({}, { mcpReq: { signal: aborted.signal } }), /Tool 'get_hover' was cancelled by the client/);
});

test('get_server_capabilities lists each tool with its name, description and input schema', () => {
  const listing = (mcp as unknown as { getToolCapabilities: () => { capability: string; tool: { description: string; inputSchema: { type: string }; name: string } }[] }).getToolCapabilities();
  assert.equal(listing.length, 39);
  const hover = listing.find((row) => row.tool.name === 'get_hover');
  assert.equal(hover?.capability, 'hoverProvider');
  assert.equal(hover?.tool.inputSchema.type, 'object');
});
