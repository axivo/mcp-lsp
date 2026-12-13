/**
 * Tests of get_type_hierarchy: one call walks the supertypes and the subtypes
 *
 * @module test/hierarchy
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
 * Asks the type hierarchy of a symbol, answering the text
 */
async function hierarchy(args: Record<string, unknown>): Promise<string> {
  const config = getConfig();
  const logger = new Logger(config);
  const client = new Client(config, logger, '');
  const mcp = new Mcp(client, config, logger, 250, '');
  const peer = await connect(mcp.createServer());
  try {
    await call(peer, 'start_server', { language_id: 'typescript', project: 'fixture' });
    const result = await call(peer, 'get_type_hierarchy', args);
    return result.content[0]?.text ?? '';
  } finally {
    await client.stopServer('fixture');
    await peer.close();
  }
}

test('a type hierarchy lists both directions in one call', async () => {
  const answer = await hierarchy({ file_path: join(project, 'greet.ts'), symbol: 'Greeter' });
  assert.match(answer, /^Type hierarchy of Greeter \(greet\.ts:5\):$/m);
  assert.match(answer, /^No supertypes within 1 level\.$/m);
  assert.match(answer, /^Subtypes, 1:\n {2}Polite \(polite\.ts:3\)$/m);
  assert.match(answer, /^Checked: supertypes and subtypes up to 1 level, 3 requests$/m);
});

test('a type hierarchy walks one direction when asked', async () => {
  const answer = await hierarchy({ direction: 'supertypes', file_path: join(project, 'polite.ts'), symbol: 'Polite' });
  assert.match(answer, /^Supertypes, 1:\n {2}Greeter \(greet\.ts:5\)$/m);
  assert.doesNotMatch(answer, /Subtypes/);
});
