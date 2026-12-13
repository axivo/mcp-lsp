/**
 * @fileoverview Guards the shape of the migrations, which the other tests never
 * run: a database already at a version skips its file, so damage to a file
 * shows only on a fresh install. Each file is read as text, as mcp-slack reads
 * its own, so no database is needed.
 */

import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';

const folder = new URL('../migrations/', import.meta.url);
const files = readdirSync(folder).sort();
const versioned = files.filter((name) => /^\d{4}_\w+\.sql$/.test(name));
const read = (name: string) => readFileSync(new URL(name, folder), 'utf8');
const text = versioned.map(read).join('\n');
const tables = [...text.matchAll(/^create table (?:if not exists )?(\w+)/gm)].map((match) => match[1]);

test('every file is a versioned or a repeatable migration', () => {
  assert.deepEqual(files.filter((name) => !/^(?:\d{4}|R_\d{3})_[a-z_]+\.sql$/.test(name)), []);
});

test('the versioned files count up from 1 with no gap', () => {
  assert.deepEqual(versioned.map((name) => Number(name.slice(0, 4))), versioned.map((_, index) => index + 1));
});

test('each versioned file ends by recording its own version and name', () => {
  for (const name of versioned) {
    const [, version, label] = /^(\d{4})_(\w+)\.sql$/.exec(name) ?? [];
    assert.match(read(name).trimEnd(), new RegExp(`insert into platform_migrations \\(version, name\\) values \\(${Number(version)}, '${label}'\\);$`), name);
  }
});

test('the migrations define each table once', () => {
  assert.deepEqual(tables.filter((name, index) => tables.indexOf(name) !== index), []);
});

test('every table is named in a grant of a role', () => {
  const granted = [...text.matchAll(/grant [a-z ,()_]+ on ([a-z_, ]+) to %I/g)].flatMap((match) => (match[1] ?? '').split(', '));
  assert.deepEqual([...new Set(tables)].filter((table) => !granted.includes(table ?? '')), []);
});

test('every function pins its search path, so it works from any login', () => {
  const functions = text.split(/^create function /m).slice(1);
  assert.ok(functions.length > 0);
  for (const body of functions) {
    assert.match(body, /\nset search_path from current\n/, body.slice(0, 40));
  }
});

test('every function a role may call is granted to it with its argument types', () => {
  const functions = [...text.matchAll(/^create function (\w+)\(/gm)].map((match) => match[1]);
  const granted = [...text.matchAll(/%I\.(\w+)\(/g)].map((match) => match[1]);
  assert.deepEqual(functions.filter((name) => !granted.includes(name)), []);
});

test('the migrations close every quoted pattern on its line', () => {
  const open = text.split('\n').filter((line) => !line.trimStart().startsWith('--') && line.includes(' ~ ') && !/~ '\^[^']*\$'/.test(line));
  assert.deepEqual(open, []);
});

test('the note kinds of the table are the kinds save_note takes', () => {
  const table = /kind in \(([^)]*)\)/.exec(read('0003_note.sql'))?.[1] ?? '';
  const tool = /kind: z\.enum\(\[([^\]]*)\]\)/.exec(readFileSync(new URL('../src/server/tool.ts', import.meta.url), 'utf8'))?.[1] ?? '';
  const kinds = (list: string) => [...list.matchAll(/'(\w+)'/g)].map((match) => match[1]);
  assert.ok(kinds(table).length > 0);
  assert.deepEqual(kinds(table), kinds(tool));
});

test('the repeatable skill file empties the table before it writes, one row per name', () => {
  const sql = read('R_001_skill.sql');
  assert.match(sql, /^truncate skill;$/m);
  const names = [...sql.matchAll(/^ {2}\('([^']+)', '/gm)].map((match) => match[1]);
  assert.ok(names.length > 0);
  assert.deepEqual(names, [...new Set(names)].sort());
});

test('each skill is named as the table allows, its description fits on one line, and its body is closed', () => {
  const sql = read('R_001_skill.sql');
  const pattern = new RegExp(/name ~ '([^']+)'/.exec(read('0004_skill.sql'))?.[1] ?? '$^');
  const rows = [...sql.matchAll(/^ {2}\('([^']+)', '((?:[^'\n]|'')+)', \$skill\$([\s\S]*?)\$skill\$\)[,;]$/gm)];
  assert.equal(rows.length, [...sql.matchAll(/\$skill\$/g)].length / 2);
  for (const [, name, description, body] of rows) {
    assert.match(name ?? '', pattern, name);
    assert.ok((description ?? '').length <= 1024, name);
    assert.match(body ?? '', /^# /, name);
  }
});
