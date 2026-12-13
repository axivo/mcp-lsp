# Language Server Protocol MCP Server

[![License: BSD 3-Clause](https://img.shields.io/badge/License-BSD%203--Clause-blue.svg?style=flat&logo=opensourceinitiative&logoColor=white)](https://github.com/axivo/mcp-lsp/blob/main/LICENSE)
[![npm](https://img.shields.io/npm/v/@axivo/mcp-lsp.svg?style=flat&logo=npm&logoColor=white)](https://www.npmjs.com/package/@axivo/mcp-lsp)
[![Node.js](https://img.shields.io/badge/Node.js->=24.0.0-339933?style=flat&logo=node.js&logoColor=white)](https://nodejs.org/)
[![TypeScript](https://img.shields.io/badge/TypeScript->=5.0.0-3178C6?style=flat&logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![LSP](https://img.shields.io/badge/LSP->=3.17.0-FF6B6B?style=flat&logo=microsoft&logoColor=white)](https://microsoft.github.io/language-server-protocol/)

A comprehensive MCP (Model Context Protocol) server that bridges Language Server Protocol (LSP) capabilities with Claude, enabling intelligent code analysis, navigation, and development assistance across multiple programming languages.

## Features

### Core Capabilities

- **Multi-Language Support**: Go, Helm, Kotlin, Python, Terraform, TypeScript, and [more](https://microsoft.github.io/language-server-protocol/implementors/servers/)
- **Intelligent Code Analysis**: Symbol definitions, references, implementations, and type hierarchies
- **Advanced Navigation**: Call hierarchies, document symbols, and workspace-wide symbol search
- **Code Intelligence**: Hover information, completions, signature help, and inlay hints
- **Formatting & Refactoring**: Document formatting, range formatting, and code action suggestions
- **Project Management**: Multi-project workspace support with comprehensive file indexing

### Security & Performance

- **Process Isolation**: Each language server runs in isolated processes with proper lifecycle management
- **Rate Limiting**: Configurable request throttling (default: 100 requests/minute)
- **Resource Management**: Concurrent file read limits and graceful shutdown handling
- **Error Recovery**: Robust error handling with automatic server restart capabilities

## Language Server Setup

### Prerequisites

The MCP server foundation is built on battle-tested `vscode-jsonrpc` and `vscode-languageserver-protocol` libraries, providing compatibility with all VSCode [language servers](https://microsoft.github.io/language-server-protocol/implementors/servers/). Example installation for [`Kotlin`](https://github.com/Kotlin/kotlin-lsp) language server:

```bash
brew install JetBrains/utils/kotlin-lsp
```

### Configuration File

Create an MCP server configuration file, defining your language servers and projects.

> [!NOTE]
> A [`lsp.json`](.claude/lsp.json) configuration sample with popular development languages and multiple projects is provided as a starter guide.

A language server configuration has the following format:

```json
{
  "servers": {
    "language-id": {                                # Required unique language identifier
      "command": "language-server-binary",          # Required language server binary
      "args": [                                     # Optional language server arguments
        "--stdio"
      ],
      "configuration": {},                          # Optional language server configuration
      "env": {},                                    # Optional environment variables
      "extensions": [                               # Required language server extensions
        ".extension"
      ],
      "init": [],                                   # Optional language server initialization commands
      "projects": [                                 # Required language server list of projects
        {
          "name": "project-name",                   # Required unique project name
          "description": "A description",           # Optional description
          "url": "https://github.com/org/project",  # Optional project URL
          "path": "/Users/username/github/project"  # Required project local path
          "patterns": {                             # Optional exclude or include patterns
            "exclude": [
              "**/directory",
              "**/file.extension"
            ],
            "include": [
              "**/directory",
              "**/file.extension"
            ],
          }
        }
      ],
      "settings": {                                 # Optional language server settings
        "loggingLevel": "info",
        "maxConcurrentFileReads": 10,
        "rateLimitMaxRequests": 100,
        "rateLimitWindowMs": 60000,
        "shutdownGracePeriodMs": 100,
        "timeoutMs": 600000
      }
    }
  }
}
```

#### Optional Language Server Configuration

Language servers often require a specific configuration to function optimally. Configuration requirements are documented in each server's [official repository](https://microsoft.github.io/language-server-protocol/implementors/servers/).

For example, `pyright-langserver` requires the following settings:

```json
"configuration": {
  "settings": {
    "python": {
      "analysis": {
        "autoSearchPaths": true,
        "diagnosticMode": "workspace"
      }
    }
  }
}
```

`typescript-language-server` starts on the `tsserver.js` of the project's own TypeScript. TypeScript 7 ships none, and some versions of the language server then fail to start instead of falling back to their own TypeScript. `start_server` says so when it fails this way, and the fix is the path of a TypeScript 5 install:

```json
"configuration": {
  "tsserver": {
    "path": "/usr/local/lib/node_modules/typescript/lib/tsserver.js"
  }
}
```

#### Optional Language Server Settings

These settings control LSP protocol behavior and server compatibility:

- `loggingLevel` - language server logging verbosity with `debug`, `info`, `warning` and `error` supported levels (default: `info`)
- `maxConcurrentFileReads` - maximum number of files to read concurrently when opening project files, controls memory usage and performance during project initialization (default: `10`)
- `rateLimitMaxRequests` - maximum number of requests allowed per rate limit window, prevents overwhelming the language server with too many concurrent requests (default: `100`)
- `rateLimitWindowMs` - time window in milliseconds for rate limiting, requests are counted within this sliding window (default: `60000`)
- `shutdownGracePeriodMs` - time in milliseconds to wait after sending shutdown request before forcing process termination, allows language server to complete cleanup operations (default: `100`)
- `timeoutMs` - maximum time in milliseconds to wait for language server initialization, prevents hanging on unresponsive servers (default: `600000`)

#### Optional Language Server Project File Patterns

File patterns use [`fast-glob`](https://www.npmjs.com/package/fast-glob) syntax. By default, the `.` dot prefix, `__` double underscore prefix, `bin`, `build`, `cache`, `coverage`, `dist`, `docs`, `excludes`, `log`, `node_modules`, `obj`, `out`, `target`, `temp`, `tests`, `tmp`, `vendor` and `venv` directories are excluded. Use `include` or `exclude` patterns to manage specific directories or files (e.g., `**/dist`, `**/dist/**/*.d.ts`, `**/*.test.js`).

#### Optional Project Formatting Preferences

A project can set how `preview_format` and `preview_range_format` indent, two spaces unless set:

```json
{
  "name": "mcp-lsp",
  "path": "/Users/username/github/mcp-lsp",
  "preferences": { "insertSpaces": true, "tabSize": 2 }
}
```

## MCP Server Configuration

Add to your `mcp.json` MCP servers configuration:

```json
{
  "mcpServers": {
    "language-server": {
      "command": "npx",
      "args": ["-y", "@axivo/mcp-lsp"],
      "env": {
        "LSP_FILE_PATH": "/Users/username/github/mcp-lsp/.claude/lsp.json"
      }
    }
  }
}
```

### Environment Variables

- `LSP_FILE_PATH` - Absolute path to your LSP server configuration JSON file, read directly when there is no settings file, imported by `update` when there is one
- `LSP_CONFIG_PATH` - Settings file of the database, `~/.claude/lsp/config.json` unless set
- `LSP_COMPUTER` - Name of this computer in the database, the host name unless set
- `LSP_DB_OPTIONS` - Connection options, for example `-c role=lsp_user`

## Shared Database

A team can keep its languages and projects in one Postgres database instead of each person keeping an `lsp.json` file. Each computer then holds only a small settings file that says where the database is:

```json
{
  "computer": { "name": "work-laptop" },
  "database": {
    "host": "127.0.0.1",
    "name": "postgres",
    "password": "postgres",
    "port": 54322,
    "schema": "lsp",
    "user": "postgres"
  }
}
```

Every key is optional, the defaults above point at a local Supabase. With the file in place:

1. Run the `update` tool once, as the owner of the schema. It creates the `lsp` schema, the `lsp_user` and `lsp_admin` roles, and imports the `lsp.json` file of `LSP_FILE_PATH` when one is set. A project's checkout is added only when its path exists on this computer. Running `update` again applies only new migrations and keeps what the database holds.
2. Give each person a login granted `lsp_user`, which reads the languages and projects and records the servers it starts. Give `lsp_admin` to whoever adds projects, with `add_project`, `set_checkout`, `set_language_setting` and `set_project_preferences`.
3. A project with no checkout on a computer can't start there, `get_server_projects` and `update` name it.

The database also remembers the last project each computer started for a language, which `start_server` uses when no project is given, and lists the language servers running on each computer. A session never stops a server another session started, it leaves it running and logs that it did.

Without a settings file the server reads `LSP_FILE_PATH` as before.

`npm test` alone runs every test. When a settings file names a database, the database tests run against it as its configured login, inside a transaction that is always rolled back, and they never install or change the schema. With no database configured they skip. [test/README.md](test/README.md) lists what each test checks.

## Code Graph

Eight tools answer questions about how code connects, built from the language server's own answers rather than a separate index: `find_symbol`, `get_symbol`, `get_impact`, `get_trace`, `get_tests`, `get_overview`, `get_hotspots` and `get_changes`. Each takes a symbol by name, like `stopServer` or `Client.stopServer`, and pass `file_path` when a name matches several symbols.

Every answer ends with a `Checked:` line that says what was asked, at which commit, and how many answers came from the cache. A link that rests on a plain reference rather than a call, or a missing path, is named as weak. No answer carries a score.

With the shared database, each language server answer is kept by project and commit, so a second walk on the same commit, from any computer, reads it back. Paths are kept relative to the project, and nothing is cached while the checkout has uncommitted changes.

## Notes On The Code

With the shared database, `save_note` leaves a note for the next reader on a symbol, a file or the project: a `decision`, a `reason`, a `dead_end` or a `gotcha`, with an optional `link` to where it was decided. A note on a symbol keeps a hash of the symbol's definition. `get_symbol`, `get_impact` and `get_hover` (when given a `symbol`) add one line when notes exist, and `get_notes` lists them, each marked when the code changed since it was saved, when the symbol moved to another file, or as orphaned when the symbol or file is gone. A note is never deleted: `withdraw_note` hides it, and `save_note` with `replaces` withdraws the old note and keeps the chain.

## Multiple Language Servers Usage

Run multiple language servers simultaneously to analyze different projects:

```
✅ ansible (k3s-cluster) + typescript (k3s-cluster-actions)
✅ go (helm) + kotlin (ktor) + python (fastapi)
```

A language server can run only **one project at a time**:

```
❌ typescript (mcp-lsp) + typescript (typescript-sdk)
```

To switch projects, restart the language server with the desired project name.

## Getting Started

Ask Claude to explain how the LSP tools work:

- _Start the TypeScript language server with `typescript-sdk` project and check the server capabilities._
- _Please explain how the supported LSP tools help you understand and review source code._

To start performing a code review, ask Claude to:

- _Start the TypeScript language server with `typescript-sdk` project and check the server capabilities._
- _Use the `code-review` skill and perform a detailed source code review with the supported LSP tools._

> [!NOTE]
> Language server start time varies by language and project size, typically few seconds for a project with thousands of files. Some language servers like `Kotlin` may take several minutes to initialize large projects. Increase `timeoutMs` value accordingly, if default timeout is reached.

### Claude's Review

A [public session](https://claude.ai/share/d6a5809d-0703-4f16-9c2b-a4e8d639f227) using the [DEVELOPER](https://github.com/axivo/claude) profile demonstrates LSP tool capabilities and explains how semantic analysis provides compiler-accurate understanding compared to traditional text-based search methods.

### Skills

With the shared database, the server serves two skills to clients that read the MCP skills extension, the way mcp-slack serves its own:

- `code-graph` - Which graph tool answers which question, how to read the `Checked:` line and a weak link, and the steps before a change
- `code-notes` - When a note is worth saving, its four kinds, and what to do with a note marked changed, moved or orphaned

The skills live in the `skill` table and come from the bundled `R_001_skill` migration, so `update` brings them up to date with each release. The guidance stays out of the tool descriptions, so listing the tools costs no more.

Long walks, `get_impact`, `get_trace`, `get_tests`, `get_overview`, `get_hotspots` and `get_changes`, report each step as a progress notification when the client sends a `progressToken`.

## MCP Tools

Lines and characters count from 1, in the inputs and in every answer, as an editor shows them. The bridge converts them to and from the protocol, which counts from 0.

Every tool answers readable text, and beside it, as `structuredContent.result`, the answer the text was written from: the language server's answer as the protocol sent it, positions counting from 0, so a client can still read each language server's own shape. Each tool's `outputSchema` describes it. A plain message, like an error from the bridge, has nothing beside it.

> [!NOTE]
> See the [CHANGELOG](CHANGELOG.md) for version history and release details.

There are 37 tools. A tool shows only when the running language server has the capability it needs.

### Server Management Tools

1. **`start_server`**

   - Start language server with project selection
   - Inputs: `language_id`, `project` (optional)

2. **`stop_server`**

   - Stop running language server
   - Inputs: `language_id`

3. **`restart_server`**

   - Restart language server with optional project selection
   - Inputs: `language_id`, `project`

4. **`get_server_status`**

   - Check running status of language servers
   - Inputs: `language_id` (optional)

5. **`get_server_capabilities`**

   - Get language server capabilities and tool mappings
   - Inputs: `language_id`

6. **`get_server_projects`**

   - List available projects for a language server
   - Inputs: `language_id`

7. **`update`**

   - Bring the `lsp` database schema up to date, import the lsp.json file of LSP_FILE_PATH, and read the languages and projects again
   - Inputs: none

### Project & Workspace Tools

8. **`get_project_files`**

   - List all files in the project workspace
   - Inputs: `language_id`, `limit` (optional), `offset` (optional), `project`

9. **`get_project_symbols`**

   - Search for symbols across entire project workspace
   - Inputs: `language_id`, `limit` (optional), `offset` (optional), `project`, `query` (optional), `timeout` (optional)

10. **`get_overview`**

    - Describe each project file with its line count and top-level symbols, then which file imports which
    - Inputs: `language_id`, `limit` (optional)

11. **`get_hotspots`**

    - List the files imported by the most other files, and the most referenced symbols in them, as plain counts
    - Inputs: `language_id`, `limit` (optional)

12. **`get_changes`**

    - List the symbols a branch changes against a base, uncommitted changes included, with how many callers each has
    - Inputs: `base` (optional), `language_id`, `limit` (optional)

### Code Graph Tools

13. **`find_symbol`**

    - Find where a symbol is defined by its name, listing names that contain it and near names for a typo
    - Inputs: `language_id`, `query`

14. **`get_symbol`**

    - Show a symbol's location, code, docs, what it calls, how often it is called and referenced, and its notes
    - Inputs: `file_path` (optional), `language_id`, `symbol`

15. **`get_impact`**

    - List what calls a symbol, walked several levels up, and where it is referenced other than by a call
    - Inputs: `depth` (optional), `file_path` (optional), `language_id`, `symbol`

16. **`get_trace`**

    - Find the shortest chain of calls from one symbol to another, breadth first, and show it
    - Inputs: `depth` (optional), `file_path` (optional), `from`, `language_id`, `to`

17. **`get_tests`**

    - List the places in test files that reach a symbol through its callers or its references
    - Inputs: `depth` (optional), `file_path` (optional), `language_id`, `symbol`

### Notes

18. **`get_notes`**

    - List the notes left on a symbol, a file or the whole project, each checked against the code as it is now
    - Inputs: `file_path` (optional), `language_id`, `symbol` (optional)

19. **`save_note`**

    - Leave a note for the next reader on a symbol, a file or the project: a decision, a reason, a dead end or a gotcha
    - Inputs: `body`, `file_path` (optional), `kind`, `language_id`, `link` (optional), `replaces` (optional), `symbol` (optional)

20. **`withdraw_note`**

    - Withdraw a note that no longer holds, it stays in the database but is no longer shown
    - Inputs: `id`, `language_id`

### Code Analysis Tools

21. **`get_hover`**

    - Show type information and documentation at cursor position
    - Inputs: `character` (optional), `file_path`, `line` (optional), `symbol` (optional)

22. **`get_symbol_definitions`**

    - Navigate to where symbol is originally defined
    - Inputs: `character` (optional), `file_path`, `line` (optional), `symbol` (optional)

23. **`get_symbol_references`**

    - Find all locations where symbol is used or referenced
    - Inputs: `character` (optional), `file_path`, `include_declaration` (optional), `line` (optional), `symbol` (optional)

24. **`get_implementations`**

    - Find all locations where interface or abstract method is implemented
    - Inputs: `character` (optional), `file_path`, `line` (optional), `symbol` (optional)

25. **`get_type_definitions`**

    - Navigate to where symbol type is defined
    - Inputs: `character` (optional), `file_path`, `line` (optional), `symbol` (optional)

### Navigation Tools

26. **`get_type_hierarchy`**

    - Show the types a type inherits from and the types that inherit from it, walked several levels
    - Inputs: `character` (optional), `depth` (optional), `direction` (optional), `file_path`, `line` (optional), `symbol` (optional)

### Code Intelligence Tools

27. **`get_completions`**

    - Get completions and auto-suggestions at cursor position
    - Inputs: `character`, `file_path`, `limit` (optional), `line`, `offset` (optional)

28. **`get_signature`**

    - Show function parameters and signature help at cursor position
    - Inputs: `character` (optional), `file_path`, `line` (optional), `symbol` (optional)

29. **`get_inlay_hints`**

    - Show inline type annotations and parameter hints in code range
    - Inputs: `end_character` (optional), `end_line` (optional), `file_path`, `start_character` (optional), `start_line` (optional), `symbol` (optional)

30. **`get_diagnostics`**

    - Get errors, warnings, and info messages from document
    - Inputs: `file_path`

31. **`get_symbols`**

    - List all symbols from document
    - Inputs: `file_path`, `limit` (optional), `offset` (optional)

32. **`get_links`**

    - Extract clickable links and references from document
    - Inputs: `file_path`

### Editor Tools

33. **`get_editor_feature`**

    - Run a language server feature made for code editors, such as folding ranges or resolving an item
    - Inputs: `character` (optional), `feature`, `file_path`, `item` (optional), `line` (optional), `symbol` (optional)

### Formatting & Editing Tools

34. **`preview_format`**

    - Preview the edits that would format the entire document, without changing the file
    - Inputs: `file_path`

35. **`preview_range_format`**

    - Preview the edits that would format a code range, without changing the file
    - Inputs: `end_character` (optional), `end_line` (optional), `file_path`, `start_character` (optional), `start_line` (optional), `symbol` (optional)

36. **`get_code_actions`**

    - Get automated code fixes and refactoring suggestions at cursor position
    - Inputs: `character` (optional), `file_path`, `line` (optional), `symbol` (optional)

37. **`preview_rename`**

    - Preview all locations that would be renamed with symbol, without changing any file
    - Inputs: `character` (optional), `file_path`, `line` (optional), `new_name`, `symbol` (optional)
