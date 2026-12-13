/**
 * Tests of get_editor_feature: ten editor features behind one tool
 *
 * @module test/editor
 * @author AXIVO
 * @license BSD-3-Clause
 */

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { Client } from '../../dist/server/client.js';
import { Logger } from '../../dist/server/logger.js';
import { Mcp } from '../../dist/server/mcp.js';
import { McpTool } from '../../dist/server/tool.js';
import { call, connect, getConfig, project } from '../fixture/setup.ts';

const editorTools = ['get_code_resolves', 'get_colors', 'get_folding_ranges', 'get_highlights', 'get_inlay_hint', 'get_link_resolves', 'get_linked_editing_range', 'get_resolves', 'get_selection_range', 'get_semantic_tokens'];

test('the ten editor tools are gone from the list, and get_editor_feature offers each as a feature', async () => {
  const config = getConfig();
  const logger = new Logger(config);
  const mcp = new Mcp(new Client(config, logger, ''), config, logger, 250, '');
  const peer = await connect(mcp.createServer());
  const answer = await peer.request('tools/list');
  const names = (answer.result as { tools: { name: string }[] }).tools.map((tool) => tool.name);
  for (const name of editorTools) {
    assert.equal(names.includes(name), false, name);
  }
  assert.ok(names.includes('get_editor_feature'));
  const feature = new McpTool(250, '').getEditorFeature().inputSchema.shape.feature;
  assert.equal(feature.options.length, 10);
  await peer.close();
});

test('a feature that resolves an item asks for the item, and a position feature takes a symbol', async () => {
  const config = getConfig();
  const logger = new Logger(config);
  const client = new Client(config, logger, '');
  const mcp = new Mcp(client, config, logger, 250, '');
  const peer = await connect(mcp.createServer());
  try {
    await call(peer, 'start_server', { language_id: 'typescript', project: 'fixture' });
    const missing = await call(peer, 'get_editor_feature', { feature: 'inlay_hint_resolve', file_path: join(project, 'index.ts') });
    assert.equal(missing.isError, true);
    assert.match(missing.content[0]?.text ?? '', /Pass the `item` to resolve for the 'inlay_hint_resolve' feature/);
    const highlights = await call(peer, 'get_editor_feature', { feature: 'highlights', file_path: join(project, 'index.ts') });
    assert.match(highlights.content[0]?.text ?? '', /Pass `symbol`, or both `line` and `character`/);
  } finally {
    await client.stopServer('fixture');
    await peer.close();
  }
});
