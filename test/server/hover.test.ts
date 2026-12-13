/**
 * Tests of get_hover: the answer reads as lines whatever shape the hover takes, and the configuration is answered
 *
 * @module test/hover
 * @author AXIVO
 * @license BSD-3-Clause
 */

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { Client } from '../../dist/server/client.js';
import { Logger } from '../../dist/server/logger.js';
import { Mcp } from '../../dist/server/mcp.js';
import { call, connect, getConfig, project } from '../fixture/setup.ts';

/**
 * Hovers over `greet` with the given language server configuration
 */
async function hover(configuration?: Record<string, unknown>, shape?: string, symbol = 'greet', env: Record<string, string> = {}): Promise<string> {
  const config = getConfig({ ...(configuration ? { configuration } : {}), env: { ...env, ...(shape ? { FIXTURE_HOVER: shape } : {}) } });
  const logger = new Logger(config);
  const client = new Client(config, logger, '');
  const mcp = new Mcp(client, config, logger, 250, '');
  const peer = await connect(mcp.createServer());
  try {
    await call(peer, 'start_server', { language_id: 'typescript', project: 'fixture' });
    const result = await call(peer, 'get_hover', { file_path: join(project, 'greet.ts'), symbol });
    return result.content[0]?.text ?? '';
  } finally {
    await client.stopServer('fixture');
    await peer.close();
  }
}

test('a hover works when the settings give the language server no configuration', async () => {
  const text = await hover();
  assert.doesNotMatch(text, /Unhandled method/);
  assert.equal(text, 'greet.ts:1 greet\n`greet` [null,null]');
});

test('each configuration item gets its own section of the settings, or null', async () => {
  const text = await hover({ typescript: { format: { indentSize: 4 } } });
  assert.equal(text, 'greet.ts:1 greet\n`greet` [{"indentSize":4},null]');
});

test('a plain text hover is kept as the language server wrote it', async () => {
  assert.equal(await hover(undefined, 'plaintext'), 'greet.ts:1 greet\nfunction greet()\n  greets a name');
});

test('a marked string with a language becomes a fenced block in that language', async () => {
  assert.equal(await hover(undefined, 'marked'), 'greet.ts:1 greet\n```typescript\nfunction greet()\n```');
});

test('a markdown string keeps its own sections, unchanged', async () => {
  assert.equal(await hover(undefined, 'string'), 'greet.ts:1 greet\n**greet**\n\n---\nSection one');
});

test('a list of parts is written part by part, with a blank line between them', async () => {
  assert.equal(await hover(undefined, 'array'), 'greet.ts:1 greet\n```typescript\nfunction greet()\n```\n\nThe *greeting* of a name.');
});

test('an empty hover says there is nothing to show', async () => {
  assert.equal(await hover(undefined, 'empty'), 'The language server has nothing to show at greet.ts:1.');
});

test('a symbol whose range starts above its name, as a decorated class, is found on the line of its name', async () => {
  assert.equal(await hover(undefined, undefined, 'Greeter', { FIXTURE_WIDE: '1' }), 'greet.ts:5 Greeter\n`Greeter` [null,null]');
});

test('a server with no hover on a declaration is asked at the first use of the symbol', async () => {
  assert.equal(await hover(undefined, 'uses'), 'greet.ts:1 greet\n`greet` [null,null]');
});
