/**
 * Tests of symbol names: a tool takes a name instead of a position, and a name that matches several symbols lists them
 *
 * @module test/symbol
 * @author AXIVO
 * @license BSD-3-Clause
 */

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { Client } from '../../dist/server/client.js';
import { Logger } from '../../dist/server/logger.js';
import { Mcp } from '../../dist/server/mcp.js';
import { call, connect, getConfig, project } from '../fixture/setup.ts';

const config = getConfig();
const logger = new Logger(config);
const client = new Client(config, logger, '');
const mcp = new Mcp(client, config, logger, 250, '');
const peer = await connect(mcp.createServer());
const index = join(project, 'index.ts');

before(async () => {
  await call(peer, 'start_server', { language_id: 'typescript', project: 'fixture' });
});

after(async () => {
  await client.stopServer('fixture');
  await peer.close();
});

test('a symbol declared in the file is found by name', async () => {
  const result = await call(peer, 'get_symbol_references', { file_path: join(project, 'greet.ts'), symbol: 'greet' });
  const byName = result.content[0]?.text ?? '';
  const byPosition = (await call(peer, 'get_symbol_references', { character: 17, file_path: join(project, 'greet.ts'), line: 1 })).content[0]?.text ?? '';
  assert.equal(byName, byPosition);
  assert.match(byName, /index\.ts:6: return greet\(name\);/);
});

test('a symbol declared elsewhere in the project is found through the workspace symbols', async () => {
  const result = await call(peer, 'get_symbol_definitions', { file_path: index, symbol: 'shout' });
  assert.match(result.content[0]?.text ?? '', /^with space #1\/util\.ts:3: export function shout\(name: string\): string \{$/m);
});

test('a name that matches several symbols lists them, and picks none', async () => {
  const result = await call(peer, 'get_symbol_references', { file_path: join(project, 'greet.ts'), symbol: 'welcome' });
  const text = result.content[0]?.text ?? '';
  assert.match(text, /^'welcome' names 2 symbols/);
  assert.match(text, /^index\.ts:5: export function welcome/m);
  assert.match(text, /^with space #1\/util\.ts:7: export function welcome/m);
});

test('a name that matches nothing says so, and asks for a position', async () => {
  const result = await call(peer, 'get_hover', { file_path: index, symbol: 'nowhere' });
  assert.match(result.content[0]?.text ?? '', /^No symbol named 'nowhere' was found, pass line and character instead\.\nChecked: /);
});

test('a range tool takes the whole declaration of a symbol as its range', async () => {
  const result = await call(peer, 'preview_range_format', { file_path: index, symbol: 'welcome' });
  assert.notEqual(result.isError, true);
});

test('a call with neither a symbol nor a whole position is refused, naming both ways', async () => {
  const result = await call(peer, 'get_hover', { file_path: index, line: 3 });
  assert.equal(result.isError, true);
  assert.match(result.content[0]?.text ?? '', /Pass `symbol`, or both `line` and `character`/);
});

test('an imported name is not counted as a second symbol of that name', async () => {
  const aliased = getConfig({ env: { FIXTURE_ALIASES: '1' } });
  const own = new Logger(aliased);
  const other = new Client(aliased, own, '');
  const second = await connect(new Mcp(other, aliased, own, 250, '').createServer());
  try {
    await call(second, 'start_server', { language_id: 'typescript', project: 'fixture' });
    const byFile = (await call(second, 'get_symbol_definitions', { file_path: join(project, 'polite.ts'), symbol: 'Greeter' })).content[0]?.text ?? '';
    assert.match(byFile, /^greet\.ts:5: export class Greeter \{$/m);
    const byName = (await call(second, 'get_symbol', { language_id: 'typescript', symbol: 'Greeter' })).content[0]?.text ?? '';
    assert.match(byName, /^Greeter at greet\.ts:5\b/m);
  } finally {
    await other.stopServer('fixture');
    await second.close();
  }
});
