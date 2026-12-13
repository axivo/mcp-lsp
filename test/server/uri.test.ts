/**
 * Tests of file URIs: a path with a space or a # survives the trip to the language server and back
 *
 * @module test/uri
 * @author AXIVO
 * @license BSD-3-Clause
 */

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { Client } from '../../dist/server/client.js';
import { Logger } from '../../dist/server/logger.js';
import { Mcp } from '../../dist/server/mcp.js';
import { Uri } from '../../dist/server/uri.js';
import { call, connect, getConfig, project } from '../fixture/setup.ts';

test('a path with a space, a # and a % is encoded, and decoded back the same', () => {
  const path = '/work/with space #1/50% done.ts';
  const uri = Uri.fromPath(path);
  assert.equal(uri, 'file:///work/with%20space%20%231/50%25%20done.ts');
  assert.equal(Uri.toPath(uri), path);
});

test('a relative path is taken from the working directory, and a URI of another scheme is kept', () => {
  assert.equal(Uri.toPath(Uri.fromPath('a.ts')), join(process.cwd(), 'a.ts'));
  assert.equal(Uri.toPath('untitled:Untitled-1'), 'untitled:Untitled-1');
});

test('the symbols of a file whose folder has a space and a # reach the language server', async () => {
  const config = getConfig();
  const logger = new Logger(config);
  const client = new Client(config, logger, '');
  const mcp = new Mcp(client, config, logger, 250, '');
  const peer = await connect(mcp.createServer());
  try {
    await call(peer, 'start_server', { language_id: 'typescript', project: 'fixture' });
    const result = await call(peer, 'get_symbols', { file_path: join(project, 'with space #1', 'util.ts') });
    assert.match(result.content[0]?.text ?? '', /shout/);
  } finally {
    await client.stopServer('fixture');
    await peer.close();
  }
});
