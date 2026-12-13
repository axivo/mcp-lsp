/**
 * Tests of the server factory: the tools it registers and the answer of a call, with no language server
 *
 * @module test/mcp
 * @author AXIVO
 * @license BSD-3-Clause
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Client } from '../../dist/server/client.js';
import { Reply } from '../../dist/server/answer.js';
import { Config } from '../../dist/server/config.js';
import { Logger } from '../../dist/server/logger.js';
import { Mcp } from '../../dist/server/mcp.js';
import { call, connect, getConfig, project } from '../fixture/setup.ts';

type ToolResult = { content: { text: string; type: string }[]; isError?: boolean };

const baseline: { name: string }[] = JSON.parse(readFileSync(new URL('../fixture/tools.json', import.meta.url), 'utf8'));
const config = Config.validate(fileURLToPath(new URL('../fixture/lsp.json', import.meta.url)));
const logger = new Logger(config);
const client = new Client(config, logger, '');
const mcp = new Mcp(client, config, logger, 250, '');

test('createServer() registers the 37 tools of the tool list, each with a title, annotations and an output schema', async () => {
  const peer = await connect(mcp.createServer());
  const answer = await peer.request('tools/list');
  const tools = (answer.result as { tools: { annotations?: object; name: string; outputSchema?: { properties?: Record<string, unknown> }; title?: string }[] }).tools;
  assert.equal(tools.length, 37);
  assert.deepEqual(tools.map((tool) => tool.name).sort(), baseline.map((row) => row.name));
  for (const tool of tools) {
    assert.ok(tool.title, tool.name);
    assert.ok(tool.annotations, tool.name);
    assert.ok(tool.outputSchema?.properties?.result, tool.name);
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

test("the bridge's own errors say what to do next, a language server error stays as it wrote it", async () => {
  const config = getConfig();
  const logger = new Logger(config);
  const client = new Client(config, logger, '');
  const peer = await connect(new Mcp(client, config, logger, 250, '').createServer());
  const text = async (name: string, args: Record<string, unknown>) => (await call(peer, name, args)).content[0]?.text;
  try {
    assert.equal(await text('get_server_capabilities', { language_id: 'typescript' }), "Language server 'typescript' is not running: start_server with language_id 'typescript' starts it.");
    assert.equal(await text('get_server_capabilities', { language_id: 'cobol' }), "Language server 'cobol' is not configured: the configured languages are 'typescript'.");
    assert.equal(await text('start_server', { language_id: 'typescript', project: 'nowhere' }), "Project 'nowhere' not found in 'typescript' language server configuration: its projects are 'fixture'.");
    await call(peer, 'start_server', { language_id: 'typescript', project: 'fixture' });
    assert.equal(await text('get_project_files', { language_id: 'typescript', project: 'other' }), "Language server 'typescript' for project 'other' is not running: it runs project 'fixture', and restart_server with project 'other' switches it.");
    assert.match(await text('get_editor_feature', { feature: 'colors', file_path: join(project, 'greet.ts') }) ?? '', /^Request failed for 'textDocument\/documentColor' method: .*Unhandled method textDocument\/documentColor/);
  } finally {
    await client.stopServer('fixture');
    await peer.close();
  }
});

test('a message answers as plain text, as in 1.1.0', async () => {
  const peer = await connect(mcp.createServer());
  const result = await call(peer, 'stop_server', { language_id: 'typescript' });
  assert.deepEqual(result.content, [{ text: "Language server 'typescript' is not running.", type: 'text' }]);
  await peer.close();
});

test('a file no running server owns answers in words, with no language server started', async () => {
  const peer = await connect(mcp.createServer());
  const result = await call(peer, 'get_hover', { character: 1, file_path: '/nowhere/a.ts', line: 1 });
  assert.equal(result.content[0]?.text, "No language server is running, so nothing can answer for 'a.ts': start_server with language_id 'typescript' starts one.");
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

test('guard() sends readable text, the raw answer as structuredContent, and names the tool of an error', async () => {
  const guard = (Mcp.prototype as unknown as { guard: (name: string, handler: (...args: unknown[]) => Promise<unknown>) => (...args: unknown[]) => Promise<ToolResult> }).guard;
  assert.deepEqual(await guard('t', async () => 'plain')(), { content: [{ text: 'plain', type: 'text' }], structuredContent: {} });
  assert.deepEqual(await guard('t', async () => ({ a: 1 }))(), { content: [{ text: '{"a":1}', type: 'text' }], structuredContent: { result: { a: 1 } } });
  const position = { character: 0, line: 4 };
  assert.deepEqual(await guard('t', async () => position)(), { content: [{ text: '{"character":1,"line":5}', type: 'text' }], structuredContent: { result: position } });
  assert.deepEqual(await guard('t', async () => new Reply('Read it', [position]))(), { content: [{ text: 'Read it', type: 'text' }], structuredContent: { result: [position] } });
  assert.deepEqual(await guard('t', async () => ({ content: [{ text: 'Page 1', type: 'text' }], data: { pid: 7 } }))(), { content: [{ text: 'Page 1\n{"pid":7}', type: 'text' }], structuredContent: { result: { pid: 7 } } });
  assert.deepEqual(await guard('t', async () => ({ content: [{ text: 'Not running', type: 'text' }] }))(), { content: [{ text: 'Not running', type: 'text' }], structuredContent: {} });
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
  assert.equal(listing.length, 37);
  const hover = listing.find((row) => row.tool.name === 'get_hover');
  assert.equal(hover?.capability, 'hoverProvider');
  assert.equal(hover?.tool.inputSchema.type, 'object');
});

test('a language server that answers null is named with the place it was asked, not a bare null', async () => {
  const config = getConfig();
  const logger = new Logger(config);
  const client = new Client(config, logger, '');
  const peer = await connect(new Mcp(client, config, logger, 250, '').createServer());
  try {
    await call(peer, 'start_server', { language_id: 'typescript', project: 'fixture' });
    const byPosition = await call(peer, 'get_signature', { character: 17, file_path: join(project, 'greet.ts'), line: 1 });
    assert.equal(byPosition.content[0]?.text, 'get_signature found nothing at greet.ts:1:17: the language server returned nothing for it.');
    const byName = await call(peer, 'get_signature', { file_path: join(project, 'greet.ts'), symbol: 'greet' });
    assert.equal(byName.content[0]?.text, "get_signature found nothing for 'greet' in greet.ts: the language server returned nothing for it.");
  } finally {
    await client.stopServer('fixture');
    await peer.close();
  }
});
