/**
 * Tests of the tool definitions: names, descriptions, inputs, defaults and annotations
 *
 * @module test/tool
 * @author AXIVO
 * @license BSD-3-Clause
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { z } from 'zod';
import { McpTool } from '../../dist/server/tool.js';

type Baseline = {
  description: string;
  inputs: Record<string, { description: string; required: boolean; type: string }>;
  name: string;
  usage: string[];
};
type Config = {
  _meta?: { usage: string[] };
  annotations: { destructiveHint?: boolean; idempotentHint?: boolean; openWorldHint?: boolean; readOnlyHint?: boolean };
  description: string;
  inputSchema: z.ZodObject;
  title: string;
};

const baseline: Baseline[] = JSON.parse(readFileSync(new URL('../fixture/tools.json', import.meta.url), 'utf8'));
const limit = 250;
const maxChars = 120;
const tool = new McpTool(limit, '') as unknown as Record<string, () => Config>;

/**
 * Gets every tool definition of `McpTool`, by tool name
 *
 * A method name is the tool name in camelCase, `getTypeHierarchy` for `get_type_hierarchy`.
 */
function getTools(): Map<string, Config> {
  const tools = new Map<string, Config>();
  for (const method of Object.getOwnPropertyNames(McpTool.prototype)) {
    if (method === 'constructor') {
      continue;
    }
    const name = method.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`);
    tools.set(name, tool[method]());
  }
  return tools;
}

const tools = getTools();

test('there are 37 tools, the names in the tool list', () => {
  assert.equal(tools.size, 37);
  assert.deepEqual([...tools.keys()].sort(), baseline.map((row) => row.name));
});

test('every description, input description and usage line is the one in the tool list', () => {
  for (const row of baseline) {
    const config = tools.get(row.name);
    assert.ok(config, row.name);
    assert.equal(config.description, row.description, row.name);
    assert.deepEqual(config._meta?.usage ?? [], row.usage, `usage of ${row.name}`);
    const shape = config.inputSchema.shape as Record<string, z.ZodType>;
    assert.deepEqual(Object.keys(shape).sort(), Object.keys(row.inputs), `inputs of ${row.name}`);
    for (const [key, input] of Object.entries(row.inputs)) {
      assert.equal(shape[key]?.description, input.description, `${row.name}.${key}`);
    }
  }
});

test('an input is required exactly where the tool list says, an input with a default is optional', () => {
  for (const row of baseline) {
    const schema = z.toJSONSchema(tools.get(row.name)?.inputSchema ?? z.object({}), { io: 'input' }) as { properties: Record<string, { type: string }>; required?: string[] };
    const required = Object.entries(row.inputs).filter(([, input]) => input.required).map(([key]) => key);
    assert.deepEqual(schema.required ?? [], required, `required of ${row.name}`);
    for (const [key, input] of Object.entries(row.inputs)) {
      const type = input.type === 'object' ? 'object' : input.type;
      assert.ok([type, 'integer'].includes(schema.properties[key]?.type ?? ''), `${row.name}.${key} is ${schema.properties[key]?.type}`);
    }
  }
});

test('every tool has a title, and its input keys are in code point order', () => {
  for (const [name, config] of tools) {
    assert.ok(config.title.length > 0, name);
    const keys = Object.keys(config.inputSchema.shape);
    assert.deepEqual(keys, [...keys].sort(), `input keys of ${name}`);
  }
});

test('the usage lines of each tool are sorted, and none passes 120 characters', () => {
  for (const [name, config] of tools) {
    const usage = config._meta?.usage ?? [];
    assert.deepEqual(usage, [...usage].sort(), `${name} is out of order`);
    for (const line of usage) {
      assert.ok(line.length <= maxChars, `${name}, ${line.length} characters: ${line}`);
    }
  }
});

test('the annotations say the truth: reads and previews only read, stop_server is destructive', () => {
  for (const [name, config] of tools) {
    assert.equal(config.annotations.openWorldHint, false, name);
    if (name.startsWith('find_') || name.startsWith('get_') || name.startsWith('preview_')) {
      assert.equal(config.annotations.readOnlyHint, true, name);
      assert.equal(config.annotations.destructiveHint, undefined, name);
    } else {
      assert.equal(config.annotations.readOnlyHint, false, name);
    }
  }
  assert.equal(tools.get('stop_server')?.annotations.destructiveHint, true);
  assert.equal(tools.get('start_server')?.annotations.destructiveHint, false);
  assert.equal(tools.get('restart_server')?.annotations.destructiveHint, false);
});

test('the defaults are in the schemas, so no handler injects them', () => {
  const parse = (name: string, input: unknown) => tools.get(name)?.inputSchema.parse(input);
  assert.deepEqual(parse('get_symbols', { file_path: '/a.ts' }), { file_path: '/a.ts', limit, offset: 0 });
  assert.deepEqual(parse('get_completions', { character: 1, file_path: '/a.ts', line: 2 }), { character: 1, file_path: '/a.ts', limit, line: 2, offset: 0 });
  assert.deepEqual(parse('get_project_files', { language_id: 'go', project: 'p' }), { language_id: 'go', limit, offset: 0, project: 'p' });
  assert.deepEqual(parse('get_project_symbols', { language_id: 'go', project: 'p' }), { language_id: 'go', limit, offset: 0, project: 'p', query: '' });
  assert.deepEqual(parse('get_symbol_references', { character: 1, file_path: '/a.ts', line: 1 }), { character: 1, file_path: '/a.ts', include_declaration: true, line: 1 });
});

test('a tool whose inputs are all optional takes an empty call', () => {
  assert.deepEqual(tools.get('get_server_status')?.inputSchema.parse({}), {});
});

test('a required input refuses what 1.1.0 refused: missing, empty text, an empty item', () => {
  const completions = tools.get('get_completions')?.inputSchema;
  assert.ok(completions);
  assert.equal(completions.safeParse({ file_path: '/a.ts' }).success, false);
  assert.equal(completions.safeParse({ character: 1, file_path: '', line: 1 }).success, false);
  assert.equal(completions.safeParse({ character: 1, file_path: '/a.ts', line: 1 }).success, true);
  assert.equal(completions.safeParse({ character: 0, file_path: '/a.ts', line: 1 }).success, false, 'a character counts from 1');
  assert.equal(tools.get('get_hover')?.inputSchema.safeParse({ file_path: '/a.ts', symbol: '' }).success, false);
  const feature = tools.get('get_editor_feature')?.inputSchema;
  assert.ok(feature);
  assert.equal(feature.safeParse({ feature: 'inlay_hint_resolve', file_path: '/a.ts', item: {} }).success, false);
  const hierarchy = tools.get('get_type_hierarchy')?.inputSchema;
  assert.ok(hierarchy);
  assert.equal(hierarchy.safeParse({ direction: 'up', file_path: '/a.ts', symbol: 'Greeter' }).success, false);
  assert.equal(hierarchy.parse({ file_path: '/a.ts', symbol: 'Greeter' }).direction, 'both');
});

test('a position is a whole number from zero', () => {
  const hover = tools.get('get_hover')?.inputSchema;
  assert.ok(hover);
  assert.equal(hover.safeParse({ character: 0, file_path: '/a.ts', line: 1 }).success, false);
  assert.equal(hover.safeParse({ character: 1.5, file_path: '/a.ts', line: 1 }).success, false);
});

test('a name says what happens: previews are named so, and the old names are gone', () => {
  for (const name of ['get_format', 'get_inlay_hint', 'get_range_format', 'get_symbol_renames']) {
    assert.equal(tools.has(name), false, name);
  }
  for (const name of ['preview_format', 'preview_range_format', 'preview_rename']) {
    assert.equal(tools.get(name)?.annotations.readOnlyHint, true, name);
    assert.match(tools.get(name)?.description ?? '', /without changing/);
  }
});
