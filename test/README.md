# LSP MCP Server Tests

Tests for the language server bridge, the tools and the shared database. Each test starts the server with a known input and checks what comes back, so a change that breaks one is caught before the build reaches an agent.

### Running the Tests

Build the server and run every test with the runner built into Node:

```shell
npm test
```

That is the only command. A test file is TypeScript and Node runs it as it is, with no extra dependency. `npm test` type checks the tests first, with `test/tsconfig.json`.

### Layout

The folders of `test/` mirror those of `src/`, as in the MCP TypeScript SDK. The tests of `src/server/` are in `test/server/`, one file for each part, named `<part>.test.ts`.

A test imports from `dist/`, not from `src/`, so it tests the code that ships:

```ts
import { Client } from '../../dist/server/client.js';
```

`test/fixture/` holds what the tests share: a small TypeScript project, a language server stand-in that speaks enough of the protocol over stdio, a store kept in memory, and the helpers that connect a server to a peer in memory.

### What Is Tested

The server with the language server stand-in, which needs no database:

| File                         | What it checks                                                                                     |
| ---------------------------- | -------------------------------------------------------------------------------------------------- |
| `server/answer.test.ts`      | A location comes back as a relative path, a line from 1 and the code, and an empty answer says so   |
| `server/client.test.ts`      | An aborted tool call sends `$/cancelRequest`, and the language server sees it                       |
| `server/editor.test.ts`      | The editor features are offered through `get_editor_feature`, each taking a symbol or an item       |
| `server/format.test.ts`      | A format preview uses the project `tabSize` and `insertSpaces`, or two spaces with none             |
| `server/graph.test.ts`       | The code graph tools walk callers, paths, tests and imports, and cache answers on a clean commit    |
| `server/hierarchy.test.ts`   | A type hierarchy lists both directions in one call, or one when asked                               |
| `server/hover.test.ts`       | A hover works with or without a configuration for the language server                               |
| `server/mcp.test.ts`         | Every tool has a title, annotations and an output schema, and the bridge's errors say what to do    |
| `server/process.test.ts`     | A server that ignores SIGTERM is killed, and another process with the same command is left alone    |
| `server/real.test.ts`        | Three real language servers answer as the tools expect, each skipped when not on PATH               |
| `server/skill.test.ts`       | A skill row becomes a `SKILL.md` file with its front matter                                         |
| `server/store.test.ts`       | Running servers, the last project, the answer cache and notes, with a store kept in memory          |
| `server/symbol.test.ts`      | A symbol is found by name in the file or the project, and an ambiguous name lists the matches       |
| `server/tool.test.ts`        | The tools are the ones of `test/fixture/tools.json`, with their inputs, usage lines and annotations |
| `server/uri.test.ts`         | A path with a space, a `#` and a `%` reaches the language server and comes back the same            |

`migrations.test.ts` stands beside the folders. It reads the migrations as text and checks their shape: the versions count up with no gap, each file records its own version, every table and function is granted to a role, every function pins its search path, the note kinds match `save_note`, and each skill row fits the `skill` table.

### The Database Tests

`server/database.test.ts` runs against the database of the settings file, the same one the server reads: `LSP_CONFIG_PATH`, or `~/.claude/lsp/config.json`, with `LSP_COMPUTER` and `LSP_DB_OPTIONS`. It connects through the same Store code, as the configured login. There is no setting of its own.

Setting up the database is the job of its administrator, not of the tests. The tests never run a migration and never create or drop a schema, a role or a table. Every write happens inside one transaction that is always rolled back, so the database is left as it was, and the last test checks that.

What it adds to the tests above:

- The bundled migrations are recorded in the database, so the schema the server reads is the one the code expects
- The `lsp_user` and `lsp_admin` roles have the grants the migrations give them
- `import_file` and `set_project_preferences` work as the functions the administrator calls
- Running servers, the answer cache and notes, with a note marked when its code changed or its symbol is gone, work against the real tables
- The skills are served from the `skill` table

The tests skip, with the reason, when no settings file is found ("no database configured"), when the database is not reachable, or when the schema is not installed at the version of this release. The tests that write skip when the configured login may not import a project, as a login of `lsp_user` may not.

To check a fresh install, the administrator runs the `update` tool once as the owner of the schema, as the [README](../README.md#shared-database) says, then `npm test`.

### The Real Language Server Tests

`server/real.test.ts` starts `typescript-language-server`, `pyright-langserver` and `bash-language-server` from PATH against the small projects in `test/fixture/real/`, for what only a real server shows:

- A server keeps running past its request timeout, which once killed every server `timeoutMs` after it started
- An import that typescript-language-server lists as a workspace symbol is not a second match of the class it imports
- Lines count from 1 in the inputs and the text, and from 0 in the raw answer of `structuredContent`, as the protocol sends it
- A class pyright answers from its decorator line is found on its class line
- A function hover bash-language-server answers only at a use still comes back for the declaration, and a null answer is one sentence

Each test skips, naming the command, when its server is not on PATH. The servers are not dependencies of this package; install them where the tests should run them, for example with `npm install --global typescript typescript-language-server pyright bash-language-server`.

### Adding a Test

1. Create `test/<folder>/<part>.test.ts`, where `<folder>` is the folder of the source file under `src/`
2. Import `describe` and `test` from `node:test`, `assert` from `node:assert/strict`, and the code from `dist/`
3. Run `npm test`
