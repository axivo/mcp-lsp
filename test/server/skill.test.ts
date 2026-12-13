/**
 * Tests of the skill files: built from the rows of the skill table, the way mcp-slack builds its own
 *
 * @module test/skill
 * @author AXIVO
 * @license BSD-3-Clause
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { memorySkillFiles, SkillsExtension } from '@modelcontextprotocol/server/ext/skills';
import { Skill } from '../../dist/server/skill.js';

const bundled = readFileSync(new URL('../../migrations/R_001_skill.sql', import.meta.url), 'utf8');

test('a skill row becomes a SKILL.md with its name and a quoted one-line description', () => {
  const files = Skill.getFiles([{ body: '# Graph\n\nRead the Checked line.\n\n', description: 'Use the graph tools.\nBefore a change.', name: 'code-graph' }]);
  assert.deepEqual(Object.keys(files), ['code-graph/SKILL.md']);
  assert.equal(files['code-graph/SKILL.md'], '---\nname: code-graph\ndescription: "Use the graph tools. Before a change."\n---\n\n# Graph\n\nRead the Checked line.\n');
});

test('a skill row with no description is left out', () => {
  assert.deepEqual(Skill.getFiles([{ body: '# Empty', description: ' ', name: 'empty' }]), {});
});

test('the bundled skills load as a catalog, each named for its folder', async () => {
  const rows = [...bundled.matchAll(/\('([a-z-]+)', '((?:[^']|'')+)', \$skill\$([\s\S]*?)\$skill\$\)/g)].map((match) => ({ body: match[3] ?? '', description: (match[2] ?? '').replace(/''/g, "'"), name: match[1] ?? '' }));
  assert.deepEqual(rows.map((row) => row.name), ['code-graph', 'code-notes']);
  const catalog = await SkillsExtension.load(memorySkillFiles(Skill.getFiles(rows)), { strict: true });
  assert.deepEqual(catalog.entries.map((entry) => entry.frontmatter.name).sort(), ['code-graph', 'code-notes']);
});

test('a description with a colon stays one value', async () => {
  const catalog = await SkillsExtension.load(memorySkillFiles(Skill.getFiles([{ body: '# Graph', description: 'Pick the tool: where, what, who calls it', name: 'code-graph' }])), { strict: true });
  assert.equal(catalog.entries[0]?.frontmatter.description, 'Pick the tool: where, what, who calls it');
});
