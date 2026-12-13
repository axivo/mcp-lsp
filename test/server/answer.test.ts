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
    const result = await call(peer, 'get_symbol_references', { character: 18, file_path: greet, line: 1 });
    const lines = (result.content[0]?.text ?? '').split('\n');
    assert.ok(lines.includes('greet.ts:1: export function greet(name: string): string {'), lines.join('\n'));
    assert.ok(lines.includes('index.ts:6: return greet(name);'));
    assert.ok(lines.includes('with space #1/util.ts:4: return greet(name).toUpperCase();'));
    assert.match(lines.at(-1) ?? '', /^Checked: references of the symbol at greet\.ts:1 in project 'fixture', \d+ locations in 4 files$/);
    const raw = result.structuredContent?.result as { range: { start: { line: number } }; uri: string }[];
    assert.ok(raw.some((place) => place.uri.endsWith('/greet.ts') && place.range.start.line === 0), 'the raw answer counts lines from 0, as the protocol does');
  } finally {
    await client.stopServer('fixture');
    await peer.close();
  }
});

test('a raw answer counts its positions from 1, folding ranges included, and nothing else moves', () => {
  const answer = [
    { location: { range: { end: { character: 21, line: 0 }, start: { character: 16, line: 0 } }, uri: 'file:///a.ts' }, kind: 12, name: 'greet' },
    { endLine: 2, kind: 'region', startCharacter: 0, startLine: 0 },
    { data: [0, 4, 5, 1, 0], resultId: '7' }
  ];
  assert.deepEqual(Answer.fromOne(answer), [
    { location: { range: { end: { character: 22, line: 1 }, start: { character: 17, line: 1 } }, uri: 'file:///a.ts' }, kind: 12, name: 'greet' },
    { endLine: 3, kind: 'region', startCharacter: 1, startLine: 1 },
    { data: [0, 4, 5, 1, 0], resultId: '7' }
  ]);
  assert.equal(answer[0]?.location?.range.start.line, 0, 'the answer itself is left as it was');
});

test('a line read in one answer is the line to pass to the next tool', async () => {
  const config = getConfig();
  const logger = new Logger(config);
  const client = new Client(config, logger, '');
  const peer = await connect(new Mcp(client, config, logger, 250, '').createServer());
  try {
    await call(peer, 'start_server', { language_id: 'typescript', project: 'fixture' });
    const references = (await call(peer, 'get_symbol_references', { file_path: greet, symbol: 'greet' })).content[0]?.text ?? '';
    const line = Number(/^index\.ts:(\d+): return greet\(name\);$/m.exec(references)?.[1]);
    const hover = (await call(peer, 'get_hover', { character: 10, file_path: join(project, 'index.ts'), line })).content[0]?.text ?? '';
    assert.equal(hover, `index.ts:${line} greet\n\`greet\` [null,null]`);
  } finally {
    await client.stopServer('fixture');
    await peer.close();
  }
});
