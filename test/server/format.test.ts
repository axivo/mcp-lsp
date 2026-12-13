/**
 * Tests of preview_format and preview_range_format: the project preferences set the indent
 *
 * @module test/format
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
 * Previews a format with the given project preferences, answering the options the language server received
 */
async function format(tool: string, preferences?: { insertSpaces?: boolean; tabSize?: number }): Promise<unknown> {
  const config = getConfig(preferences ? { preferences } : {});
  const logger = new Logger(config);
  const client = new Client(config, logger, '');
  const mcp = new Mcp(client, config, logger, 250, '');
  const peer = await connect(mcp.createServer());
  try {
    await call(peer, 'start_server', { language_id: 'typescript', project: 'fixture' });
    const args = tool === 'preview_format' ? { file_path: join(project, 'greet.ts') } : { file_path: join(project, 'greet.ts'), symbol: 'greet' };
    const result = await call(peer, tool, args);
    const edits = JSON.parse(result.content[0]?.text ?? '[]') as { newText: string }[];
    return JSON.parse(edits[0]?.newText ?? '{}');
  } finally {
    await client.stopServer('fixture');
    await peer.close();
  }
}

test('a format preview indents with two spaces when the project sets no preferences', async () => {
  assert.deepEqual(await format('preview_format'), { insertSpaces: true, tabSize: 2 });
});

test('a format preview uses the project tabSize and insertSpaces', async () => {
  assert.deepEqual(await format('preview_format', { insertSpaces: false, tabSize: 4 }), { insertSpaces: false, tabSize: 4 });
});

test('a range format preview uses the project preferences, filling the one left out', async () => {
  assert.deepEqual(await format('preview_range_format', { tabSize: 8 }), { insertSpaces: true, tabSize: 8 });
});
