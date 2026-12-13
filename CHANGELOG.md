# Changelog

All notable changes to the Language Server Protocol MCP Server will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- Cancellation of a tool call reaches the language server as a `$/cancelRequest` notification
- Test suite run with `node --test`, covering the tool schemas, the server factory and request cancellation
- Tool titles and annotations, with `stop_server` marked destructive and every `get_*` tool marked read only

### Changed

- MCP SDK moved from `@modelcontextprotocol/sdk` to `@modelcontextprotocol/server` 2.5.0
- Server built by one `createServer()` factory served with `serveStdio()`, registering each tool with `registerTool()`
- Tool inputs defined and validated as zod schemas, with defaults kept in the schemas
- SDK warnings written to stderr through the server logger
- TypeScript 7 and Node.js module resolution

### Fixed

- Tool call with no arguments answering "No arguments provided" for tools whose inputs are all optional
- Invalid tool input now answered as a tool error, instead of a plain text answer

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
