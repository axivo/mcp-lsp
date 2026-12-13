/**
 * Tests of get_hover: a language server that asks for its configuration gets an answer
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
async function hover(configuration?: Record<string, unknown>): Promise<string> {
  const config = getConfig(configuration ? { configuration } : {});
  const logger = new Logger(config);
  const client = new Client(config, logger, '');
  const mcp = new Mcp(client, config, logger, 250, '');
  const peer = await connect(mcp.createServer());
  try {
    await call(peer, 'start_server', { language_id: 'typescript', project: 'fixture' });
    const result = await call(peer, 'get_hover', { file_path: join(project, 'greet.ts'), symbol: 'greet' });
    return result.content[0]?.text ?? '';
  } finally {
    await client.stopServer('fixture');
    await peer.close();
  }
}

test('a hover works when the settings give the language server no configuration', async () => {
  const text = await hover();
  assert.doesNotMatch(text, /Unhandled method/);
  assert.match(text, /`greet` \[null,null\]/);
});

test('each configuration item gets its own section of the settings, or null', async () => {
  const text = await hover({ typescript: { format: { indentSize: 4 } } });
  assert.match(text, /`greet` \[\{\\"indentSize\\":4\},null\]/);
});
