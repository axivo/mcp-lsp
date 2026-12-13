/**
 * Tests of readable answers: a path relative to the project, a line from 1, the code line and a checked line
 *
 * @module test/answer
 * @author AXIVO
 * @license BSD-3-Clause
 */

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { Answer } from '../../dist/server/answer.js';
import { Client } from '../../dist/server/client.js';
import { Logger } from '../../dist/server/logger.js';
import { Mcp } from '../../dist/server/mcp.js';
import { Uri } from '../../dist/server/uri.js';
import { call, connect, getConfig, project } from '../fixture/setup.ts';

const greet = join(project, 'greet.ts');

test('a location and a location link both become a relative path, a line from 1 and the code', () => {
  const range = { end: { character: 21, line: 0 }, start: { character: 16, line: 0 } };
  const places = Answer.getPlaces([
    { range, uri: Uri.fromPath(greet) },
    { targetRange: range, targetSelectionRange: range, targetUri: Uri.fromPath(greet) }
  ], project);
  assert.deepEqual(places, [{ code: 'export function greet(name: string): string {', line: 1, path: 'greet.ts' }]);
});

test('a file outside the project keeps its absolute path, and nothing found says so', () => {
  const places = Answer.getPlaces({ range: { end: { character: 0, line: 0 }, start: { character: 0, line: 0 } }, uri: 'file:///elsewhere/a.ts' }, project);
  assert.equal(places[0]?.path, '/elsewhere/a.ts');
  assert.equal(Answer.write([], 'references of x', 'No references found.'), 'No references found.\nChecked: references of x, 0 locations in 0 files');
});

test('an answer that is not a location is not a location', () => {
  assert.equal(Answer.isLocations(null), true);
  assert.equal(Answer.isLocations([]), true);
  assert.equal(Answer.isLocations({ contents: 'x' }), false);
  assert.equal(Answer.isLocations([{ name: 'x' }]), false);
});

test('get_symbol_references answers each place in words, with a checked line', async () => {
  const config = getConfig();
  const logger = new Logger(config);
  const client = new Client(config, logger, '');
  const mcp = new Mcp(client, config, logger, 250, '');
  const peer = await connect(mcp.createServer());
  try {
    await call(peer, 'start_server', { language_id: 'typescript', project: 'fixture' });
    const result = await call(peer, 'get_symbol_references', { character: 17, file_path: greet, line: 0 });
    const lines = (result.content[0]?.text ?? '').split('\n');
    assert.ok(lines.includes('greet.ts:1: export function greet(name: string): string {'), lines.join('\n'));
    assert.ok(lines.includes('index.ts:6: return greet(name);'));
    assert.ok(lines.includes('with space #1/util.ts:4: return greet(name).toUpperCase();'));
    assert.match(lines.at(-1) ?? '', /^Checked: references of the symbol at greet\.ts:1 in project 'fixture', \d+ locations in 4 files$/);
  } finally {
    await client.stopServer('fixture');
    await peer.close();
  }
});
