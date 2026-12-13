# Changelog

All notable changes to the Language Server Protocol MCP Server will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- Cancellation of a tool call reaches the language server as a `$/cancelRequest` notification
- Test suite run by `npm test` alone, with no variable to set, covering the tools, the language server bridge, the code graph, notes and skills, with a store kept in memory and a check of the migrations read as text
- Tests against real `typescript-language-server`, `pyright-langserver` and `bash-language-server` from PATH, on small fixture projects, each skipped when its server is not installed
- Database tests that run against the database of the settings file when there is one, inside a transaction that is always rolled back, and skip with the reason when none is configured or its schema is not installed
- Tool titles and annotations, with `stop_server` marked destructive and every `get_*` and `preview_*` tool marked read only
- `symbol` input on the 15 tools that take a position or a range, resolved through document then workspace symbols, listing the matches when a name matches several symbols
- `get_editor_feature` tool, holding colors, folding ranges, highlights, linked editing range, selection range, semantic tokens and the four resolve tools
- Shared Postgres database for languages and projects, in an `lsp` schema with `lsp_user` and `lsp_admin` roles, read when a settings file names it
- `update` tool, which applies the bundled migrations, imports the `lsp.json` file of `LSP_FILE_PATH` and reads the languages and projects again
- Running language servers and each computer's last project recorded in the database, a server another session started left running
- Code graph tools `find_symbol`, `get_symbol`, `get_impact`, `get_trace`, `get_tests`, `get_overview`, `get_hotspots` and `get_changes`, each ending with a `Checked:` line and naming weak links
- Answer cache in the shared database, migration `0002_answer_cache`, keeping each language server answer by project and commit on a clean checkout
- `Container.name` lookup for language servers that answer workspace symbols without a container name
- Notes on symbols, files and projects with `save_note`, `get_notes` and `withdraw_note`, migration `0003_note`, each note marked when its code changed, moved or is gone, and a notes line in `get_symbol`, `get_impact` and `get_hover`
- Skills `code-graph` and `code-notes` served from the `skill` table through the MCP skills extension, migrations `0004_skill` and `R_001_skill`
- Progress notifications on the graph walks when the client sends a `progressToken`
- Project `preferences` with `tabSize` and `insertSpaces`, used by `preview_format` and `preview_range_format` in place of a fixed two spaces

### Changed

- The bridge's own errors end with what to do next: a language not configured names the configured ones, a project not found names the language's projects, a server not running names the `start_server` call that starts it or the `restart_server` call that switches its project, and a rate limit says how many requests it takes; errors a language server sends stay as it wrote them
- **Breaking:** every tool answers readable text with the language server's answer as the protocol sent it in `structuredContent.result`, described by an `outputSchema` on each tool; 1.1.0 sent that answer as JSON text, a bridge `Response` stringified inside it, because tool results then had no structured part
- A tool whose language server answers `null` says so in one sentence naming the tool and the place it asked about, with no guess at why, instead of the bare `null` 1.1.0 passed on
- **Breaking:** lines and characters count from 1, in every input (`line`, `character`, `start_line`, `start_character`, `end_line`, `end_character`) and in every answer's text, raw answers included, so a line read in one answer is the line to pass to the next tool; 1.1.0 counted from 0 in both, as the protocol does, and the bridge converts at the language server
- `get_hover` answers a header line with the relative path, the line counted from 1 and the symbol, then the language server's own text unchanged, parts separated by a blank line and a part with a language as a fenced block, then the notes line; an empty hover says so in words
- MCP SDK moved from `@modelcontextprotocol/sdk` to `@modelcontextprotocol/server` 2.5.0
- Server built by one `createServer()` factory served with `serveStdio()`, registering each tool with `registerTool()`
- Tool inputs defined and validated as zod schemas, with defaults kept in the schemas
- SDK warnings written to stderr through the server logger
- TypeScript 7 and Node.js module resolution
- Locations answered as readable lines: path relative to the project, line counted from 1 and the code, ending with a `Checked:` line
- Tool list reduced from 39 to 30 tools, the ten editor tools now features of `get_editor_feature`, then 31 with `update`, 39 with the code graph tools, 34 once the hierarchy round trips were folded, and 37 with the notes tools
- `get_format` renamed to `preview_format`, since it answers edits and changes no file
- `get_range_format` renamed to `preview_range_format`, for the same reason
- `get_symbol_renames` renamed to `preview_rename`, since it previews a rename
- `get_type_hierarchy` walks supertypes, subtypes or both in one call, with `direction` and `depth`, answering readable lines
- `get_inlay_hint` replaced by the `inlay_hint_resolve` feature of `get_editor_feature`, its name read as the plural `get_inlay_hints`

### Fixed

- A request to a project with no running server named the project as the language in its message
- An imported or re-exported name is no longer counted as a second symbol: among several matches, one that its file's document symbols do not declare is left out, so `import { Store }` no longer makes `Store` ambiguous
- A language server that exits while starting fails the start at once, naming its exit code and the last lines it wrote, instead of waiting for `timeoutMs`; a failed start no longer leaves the project looking started
- A start that fails on a missing `tsserver.js`, as with TypeScript 7, names the `configuration.tsserver.path` fix
- A tool with no language server running for its file says so and names `start_server`, instead of saying no symbol was found
- A started language server is no longer killed when `timeoutMs` has passed since its start: the time limit of the initialization was never cleared, so every server stopped ten minutes in by default
- A `symbol` whose range starts above its name, like a decorated class in pyright, is found on the line of its name instead of landing on the decorator
- `get_hover` by `symbol` asks at the first use of the symbol when the language server shows nothing on its declaration, as bash-language-server does
- A tool that walks many language server requests counts once against the rate limit
- Tool call with no arguments answering "No arguments provided" for tools whose inputs are all optional
- Invalid tool input now answered as a tool error, instead of a plain text answer
- Starting a language server stopped every process whose command line held the server command, now only the processes this server started are touched
- Stopping a language server that ignores SIGTERM never sent SIGKILL, now it waits up to `shutdownGracePeriodMs` and checks the real exit
- File paths with a space, a `#` or a `%` reached the language server as another file, now URIs are encoded and decoded

### Removed

- `get_call_hierarchy`, `get_incoming_calls` and `get_outgoing_calls`, covered by `get_impact`, `get_trace` and `get_symbol`
- `get_subtypes` and `get_supertypes`, covered by `get_type_hierarchy`
- `get_code_resolves`, `get_colors`, `get_folding_ranges`, `get_highlights`, `get_inlay_hint`, `get_link_resolves`, `get_linked_editing_range`, `get_resolves`, `get_selection_range` and `get_semantic_tokens` tools, now `get_editor_feature` features
- `find-process` dependency

## [1.1.0] - 2025-11-03

### Added

- Language server logging system for debugging and monitoring with configurable log levels

### Changed

- Enhanced completions tool to support paginated responses for large result sets
- Server settings simplified with automatic detection replacing manual boolean configuration

### Fixed

- Methods documentation completeness in Client class

### Removed

- `messageRequest` boolean setting, now automatically detected
- `preloadFiles` boolean setting, now automatically detected
- `registrationRequest` boolean setting, now automatically detected
- `workspace` boolean setting, now automatically detected

## [1.0.5] - 2025-10-30

### Changed

- Templates usage documentation improvements

## [1.0.4] - 2025-10-30

### Added

- Workflow templates for common development tasks

### Fixed

- Code improvements and optimizations
- Enhanced code quality and maintainability

## [1.0.3] - 2025-10-28

### Added

- Terraform language server configuration
- Tool improvements and enhancements

### Changed

- File patterns documentation
- Server configuration documentation

### Fixed

- File patterns handling and matching logic
- Multiple file pattern edge cases

## [1.0.2] - 2025-10-26

### Fixed

- Private access modifiers consistency across codebase

## [1.0.1] - 2025-10-24

### Added

- NPM package version management

## [1.0.0] - 2025-10-24

### Added

- Initial release of Language Server Protocol MCP Server
- Support for multiple language servers
- LSP capabilities mapping to MCP tools
- Server lifecycle management
- File synchronization and caching
- Rate limiting and concurrency control
- Comprehensive LSP feature support

### Changed

- Updated actions/setup-node action to v6
