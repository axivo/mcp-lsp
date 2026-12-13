/**
 * MCP Tool Definitions
 *
 * @module server/tool
 * @author AXIVO
 * @license BSD-3-Clause
 */

import { z } from 'zod';

/**
 * MCP Tool Definitions for Language Server Protocol Integration
 *
 * Each method returns an inline literal config object passed to
 * `McpServer.registerTool`. Return types are inferred so each tool's input
 * shape propagates to its handler.
 *
 * @class McpTool
 */
export class McpTool {
  private limit: number;
  private query: string;
  /**
   * An item returned by an earlier tool, like a call hierarchy item, passed back as it came
   */
  private static readonly item = z.record(z.string(), z.unknown()).refine((item) => Object.keys(item).length > 0, 'Item is empty');
  /**
   * The structured part of every tool result, beside the readable text
   */
  private static readonly output = z.object({
    result: z.unknown().optional().describe("The answer the text was written from: the language server's answer as the protocol sent it, positions counting from 0, or the bridge's own data for a tool that asks no language server. Left out when the text is a plain message.")
  });

  /**
   * Creates a new McpTool instance with pagination configuration
   *
   * Initializes tool definitions with consistent pagination limits
   * for all tools that support result pagination.
   *
   * @param {number} limit - Default pagination limit for paginated tool results
   * @param {string} query - Default query
   */
  constructor(limit: number, query: string) {
    this.limit = limit;
    this.query = query;
  }

  /**
   * Creates MCP tool that finds a symbol by name, with near names labelled as near
   *
   * @returns {object} MCP tool definition
   */
  findSymbol() {
    return {
      title: 'Find Symbol',
      description: 'Find where a symbol is defined by its name, listing names that contain it and near names for a typo',
      inputSchema: z.object({
        language_id: z.string().min(1).describe('Language identifier of the running language server'),
        query: z.string().min(1).describe('Name to find, or `Container.name`')
      }),
      outputSchema: McpTool.output,
      annotations: {
        readOnlyHint: true,
        idempotentHint: true,
        openWorldHint: false
      },
      _meta: {
        usage: [
          'Answers exact matches first, then names that contain the query, then near names labelled as near',
          'Takes a name, never a position'
        ]
      }
    };
  }

  /**
   * Creates MCP tool that answers what a branch changes and what reaches the changed symbols
   *
   * @returns {object} MCP tool definition
   */
  getChanges() {
    return {
      title: 'Branch Changes',
      description: 'List the symbols a branch changes against a base, uncommitted changes included, with how many callers each has',
      inputSchema: z.object({
        base: z.string().min(1).default('main').describe('Branch or commit to compare with, `main` unless set'),
        language_id: z.string().min(1).describe('Language identifier of the running language server'),
        limit: z.number().int().min(1).max(100).default(20).describe('Most changed symbols to walk, 20 unless set')
      }),
      outputSchema: McpTool.output,
      annotations: {
        readOnlyHint: true,
        idempotentHint: true,
        openWorldHint: false
      },
      _meta: {
        usage: [
          'Compares with the merge base of `base`, so changes on the base branch are left out',
          'Counts callers one level up, get_impact walks further for one symbol'
        ]
      }
    };
  }

  /**
   * Creates MCP tool for code actions and quick fixes
   *
   * Provides access to automated refactoring suggestions, error corrections,
   * and code improvement recommendations from language servers.
   *
   * @returns {object} MCP tool definition for code action discovery
   */
  getCodeActions() {
    return {
      title: 'Code Actions',
      description: 'Get automated code fixes and refactoring suggestions at cursor position',
      inputSchema: z.object({
        character: z.number().int().positive().optional().describe('Character position (from 1), with `line`, instead of `symbol`'),
        file_path: z.string().min(1).describe('Path to the project file'),
        line: z.number().int().positive().optional().describe('Line number (from 1), with `character`, instead of `symbol`'),
        symbol: z.string().min(1).optional().describe('Symbol name, or `Container.name` for a member, instead of a position')
      }),
      outputSchema: McpTool.output,
      annotations: {
        readOnlyHint: true,
        idempotentHint: true,
        openWorldHint: false
      },
      _meta: {
        usage: [
          'Pass `symbol` by name instead of a position, a name that matches several symbols lists them'
        ]
      }
    };
  }

  /**
   * Creates MCP tool for code completions and IntelliSense
   *
   * Provides context-aware auto-completion suggestions including symbols,
   * keywords, snippets, and documentation for enhanced coding productivity.
   *
   * @returns {object} MCP tool definition for completion suggestions
   */
  getCompletions() {
    return {
      title: 'Completions',
      description: 'Get completions and auto-suggestions at cursor position',
      inputSchema: z.object({
        character: z.number().int().positive().describe('Character position (from 1)'),
        file_path: z.string().min(1).describe('Path to the project file'),
        limit: z.number().int().positive().default(this.limit).describe('Pagination limit for number of completions to return'),
        line: z.number().int().positive().describe('Line number (from 1)'),
        offset: z.number().int().nonnegative().default(0).describe('Pagination offset for number of completions to skip')
      }),
      outputSchema: McpTool.output,
      annotations: {
        readOnlyHint: true,
        idempotentHint: true,
        openWorldHint: false
      },
      _meta: {
        usage: [
          'Place cursor after trigger characters',
          'Returns empty array when cursor is placed on whitespace'
        ]
      }
    };
  }

  /**
   * Creates MCP tool for document diagnostics extraction
   *
   * Identifies errors, warnings, and info messages within documents
   * for code quality analysis and validation feedback.
   *
   * @returns {object} MCP tool definition for diagnostic discovery
   */
  getDiagnostics() {
    return {
      title: 'Diagnostics',
      description: 'Get errors, warnings, and info messages from document',
      inputSchema: z.object({
        file_path: z.string().min(1).describe('Path to the project file')
      }),
      outputSchema: McpTool.output,
      annotations: {
        readOnlyHint: true,
        idempotentHint: true,
        openWorldHint: false
      }
    };
  }

  /**
   * Retrieves a language server feature made for code editors
   *
   * Folds ten editor features into one tool: colors, folding ranges, highlights,
   * linked editing range, selection range, semantic tokens, and resolving a code
   * action, completion, document link or inlay hint item.
   *
   * @returns {object} MCP tool definition for editor features
   */
  getEditorFeature() {
    return {
      title: 'Editor Feature',
      description: 'Run a language server feature made for code editors, such as folding ranges or resolving an item',
      inputSchema: z.object({
        character: z.number().int().positive().optional().describe('Character position (from 1), with `line`, instead of `symbol`'),
        feature: z.enum(['code_action_resolve', 'colors', 'completion_resolve', 'document_link_resolve', 'folding_ranges', 'highlights', 'inlay_hint_resolve', 'linked_editing_range', 'selection_range', 'semantic_tokens']).describe('Editor feature to run'),
        file_path: z.string().min(1).describe('Path to the project file'),
        item: McpTool.item.optional().describe('Item to resolve, from `get_code_actions`, `get_completions`, `get_links` or `get_inlay_hints`'),
        line: z.number().int().positive().optional().describe('Line number (from 1), with `character`, instead of `symbol`'),
        symbol: z.string().min(1).optional().describe('Symbol name, or `Container.name` for a member, instead of a position')
      }),
      outputSchema: McpTool.output,
      annotations: {
        readOnlyHint: true,
        idempotentHint: true,
        openWorldHint: false
      },
      _meta: {
        usage: [
          'Pass `item` for `code_action_resolve`, `completion_resolve`, `document_link_resolve` and `inlay_hint_resolve`',
          'Pass `symbol`, or `line` and `character`, for `highlights`, `linked_editing_range` and `selection_range`',
          'The other features take the whole file from `file_path`'
        ]
      }
    };
  }

  /**
   * Creates MCP tool that answers which files and symbols the most code depends on
   *
   * @returns {object} MCP tool definition
   */
  getHotspots() {
    return {
      title: 'Hotspots',
      description: 'List the files imported by the most other files, and the most referenced symbols in them, as plain counts',
      inputSchema: z.object({
        language_id: z.string().min(1).describe('Language identifier of the running language server'),
        limit: z.number().int().min(1).max(50).default(10).describe('Most files and symbols to list, 10 unless set')
      }),
      outputSchema: McpTool.output,
      annotations: {
        readOnlyHint: true,
        idempotentHint: true,
        openWorldHint: false
      },
      _meta: {
        usage: [
          'Counts, never scores: how many files import a file, how many references a symbol has',
          'Import lines are read by pattern, references come from the language server'
        ]
      }
    };
  }

  /**
   * Creates MCP tool for hover information and documentation
   *
   * Provides type information, documentation, and contextual details
   * for symbols, functions, and variables at cursor position.
   *
   * @returns {object} MCP tool definition for hover information
   */
  getHover() {
    return {
      title: 'Hover',
      description: 'Show type information and documentation at cursor position',
      inputSchema: z.object({
        character: z.number().int().positive().optional().describe('Character position (from 1), with `line`, instead of `symbol`'),
        file_path: z.string().min(1).describe('Path to the project file'),
        line: z.number().int().positive().optional().describe('Line number (from 1), with `character`, instead of `symbol`'),
        symbol: z.string().min(1).optional().describe('Symbol name, or `Container.name` for a member, instead of a position')
      }),
      outputSchema: McpTool.output,
      annotations: {
        readOnlyHint: true,
        idempotentHint: true,
        openWorldHint: false
      },
      _meta: {
        usage: [
          'Adds a line on the notes left on the symbol, when the shared database holds some',
          'Pass `symbol` by name instead of a position, a name that matches several symbols lists them',
          'Returns null when hovering over whitespace or comments'
        ]
      }
    };
  }

  /**
   * Creates MCP tool that answers what reaches a symbol
   *
   * @returns {object} MCP tool definition
   */
  getImpact() {
    return {
      title: 'Impact',
      description: 'List what calls a symbol, walked several levels up, and where it is referenced other than by a call',
      inputSchema: z.object({
        depth: z.number().int().min(1).max(5).default(2).describe('Levels of calls to walk, 2 unless set, 5 at most'),
        file_path: z.string().min(1).optional().describe('File the symbol is in, when the name matches several symbols'),
        language_id: z.string().min(1).describe('Language identifier of the running language server'),
        symbol: z.string().min(1).describe('Symbol name, or `Container.name` for a member')
      }),
      outputSchema: McpTool.output,
      annotations: {
        readOnlyHint: true,
        idempotentHint: true,
        openWorldHint: false
      },
      _meta: {
        usage: [
          'A reference that is not a call is listed as weak, like a type use or an import',
          'Adds a line on the notes left on the symbol, when the shared database holds some',
          'Answers in one call what a call hierarchy walk answered one level at a time'
        ]
      }
    };
  }

  /**
   * Creates MCP tool for implementation discovery
   *
   * Locates concrete implementations of interfaces, abstract methods,
   * and virtual functions for navigation and analysis.
   *
   * @returns {object} MCP tool definition for implementation search
   */
  getImplementations() {
    return {
      title: 'Implementations',
      description: 'Find all locations where interface or abstract method is implemented',
      inputSchema: z.object({
        character: z.number().int().positive().optional().describe('Character position (from 1), with `line`, instead of `symbol`'),
        file_path: z.string().min(1).describe('Path to the project file'),
        line: z.number().int().positive().optional().describe('Line number (from 1), with `character`, instead of `symbol`'),
        symbol: z.string().min(1).optional().describe('Symbol name, or `Container.name` for a member, instead of a position')
      }),
      outputSchema: McpTool.output,
      annotations: {
        readOnlyHint: true,
        idempotentHint: true,
        openWorldHint: false
      },
      _meta: {
        usage: [
          'Pass `symbol` by name instead of a position, a name that matches several symbols lists them'
        ]
      }
    };
  }

  /**
   * Creates MCP tool for inline type annotations and parameter hints
   *
   * Provides visual type hints, parameter names, and return types
   * within code ranges for improved readability and understanding.
   *
   * @returns {object} MCP tool definition for inlay hint analysis
   */
  getInlayHints() {
    return {
      title: 'Inlay Hints',
      description: 'Show inline type annotations and parameter hints in code range',
      inputSchema: z.object({
        end_character: z.number().int().positive().optional().describe('End character position (from 1), instead of `symbol`'),
        end_line: z.number().int().positive().optional().describe('End line number (from 1), instead of `symbol`'),
        file_path: z.string().min(1).describe('Path to the project file'),
        start_character: z.number().int().positive().optional().describe('Start character position (from 1), instead of `symbol`'),
        start_line: z.number().int().positive().optional().describe('Start line number (from 1), instead of `symbol`'),
        symbol: z.string().min(1).optional().describe('Symbol name, or `Container.name` for a member, its whole declaration is the range')
      }),
      outputSchema: McpTool.output,
      annotations: {
        readOnlyHint: true,
        idempotentHint: true,
        openWorldHint: false
      },
      _meta: {
        usage: [
          'Pass `symbol` by name instead of a position, a name that matches several symbols lists them'
        ]
      }
    };
  }

  /**
   * Creates MCP tool for document link extraction
   *
   * Scans documents for URLs, file references, and other clickable links
   * that can be navigated or opened in external applications.
   *
   * @returns {object} MCP tool definition for link discovery
   */
  getLinks() {
    return {
      title: 'Links',
      description: 'Extract clickable links and references from document',
      inputSchema: z.object({
        file_path: z.string().min(1).describe('Path to the project file')
      }),
      outputSchema: McpTool.output,
      annotations: {
        readOnlyHint: true,
        idempotentHint: true,
        openWorldHint: false
      }
    };
  }

  /**
   * Creates MCP tool that lists the notes on a symbol, a file or a project
   *
   * @returns {object} MCP tool definition
   */
  getNotes() {
    return {
      title: 'Notes',
      description: 'List the notes left on a symbol, a file or the whole project, each checked against the code as it is now',
      inputSchema: z.object({
        file_path: z.string().min(1).optional().describe('File the notes are on, or the file of `symbol` when its name matches several symbols'),
        language_id: z.string().min(1).describe('Language identifier of the running language server'),
        symbol: z.string().min(1).optional().describe('Symbol name, or `Container.name` for a member, leave out for the file or the project')
      }),
      outputSchema: McpTool.output,
      annotations: {
        readOnlyHint: true,
        idempotentHint: true,
        openWorldHint: false
      },
      _meta: {
        usage: [
          'A note whose symbol is gone is marked orphaned, one whose code changed since it was saved is marked changed',
          'Leave out `symbol` and `file_path` to list every note of the project, orphaned ones included',
          'Needs the shared database, see Shared Database in the README'
        ]
      }
    };
  }

  /**
   * Creates MCP tool that answers how the project is put together
   *
   * @returns {object} MCP tool definition
   */
  getOverview() {
    return {
      title: 'Project Overview',
      description: 'Describe each project file with its line count and top-level symbols, then which file imports which',
      inputSchema: z.object({
        language_id: z.string().min(1).describe('Language identifier of the running language server'),
        limit: z.number().int().min(1).max(1000).default(200).describe('Most files to describe, 200 unless set')
      }),
      outputSchema: McpTool.output,
      annotations: {
        readOnlyHint: true,
        idempotentHint: true,
        openWorldHint: false
      },
      _meta: {
        usage: [
          'Built from document symbols and import lines, no search by meaning',
          'Files left out by the project patterns are not described, the answer names left out test folders'
        ]
      }
    };
  }

  /**
   * Creates MCP tool for project file listing with pagination
   *
   * Lists all files in project workspace with pagination support
   * for efficient browsing of large codebases.
   *
   * @returns {object} MCP tool definition for project file enumeration
   */
  getProjectFiles() {
    return {
      title: 'Project Files',
      description: 'List all files in the project workspace',
      inputSchema: z.object({
        language_id: z.string().min(1).describe('Language identifier'),
        limit: z.number().int().positive().default(this.limit).describe('Pagination limit for number of files to return'),
        offset: z.number().int().nonnegative().default(0).describe('Pagination offset for number of files to skip'),
        project: z.string().min(1).describe('Project name to list files from')
      }),
      outputSchema: McpTool.output,
      annotations: {
        readOnlyHint: true,
        idempotentHint: true,
        openWorldHint: false
      }
    };
  }

  /**
   * Creates MCP tool for project-wide symbol search with pagination
   *
   * Enables comprehensive symbol discovery across entire workspace
   * with query-based filtering and pagination for large result sets.
   *
   * @returns {object} MCP tool definition for workspace symbol search
   */
  getProjectSymbols() {
    return {
      title: 'Project Symbols',
      description: 'Search for symbols across entire project workspace',
      inputSchema: z.object({
        language_id: z.string().min(1).describe('Language identifier'),
        limit: z.number().int().positive().default(this.limit).describe('Pagination limit for number of symbols to return'),
        offset: z.number().int().nonnegative().default(0).describe('Pagination offset for number of symbols to skip'),
        project: z.string().min(1).describe('Project name to search within'),
        query: z.string().default(this.query).describe('Symbol search query'),
        timeout: z.number().int().positive().optional().describe('Optional load timeout in milliseconds')
      }),
      outputSchema: McpTool.output,
      annotations: {
        readOnlyHint: true,
        idempotentHint: true,
        openWorldHint: false
      },
      _meta: {
        usage: [
          'Returns all project symbols when an empty query is used'
        ]
      }
    };
  }

  /**
   * Creates MCP tool for language server capability inspection
   *
   * Retrieves comprehensive LSP server capabilities and maps them
   * to available MCP tools for dynamic tool discovery and debugging.
   *
   * @returns {object} MCP tool definition for server capability analysis
   */
  getServerCapabilities() {
    return {
      title: 'Server Capabilities',
      description: 'Get language server capabilities and tool mappings',
      inputSchema: z.object({
        language_id: z.string().min(1).describe('Language identifier')
      }),
      outputSchema: McpTool.output,
      annotations: {
        readOnlyHint: true,
        idempotentHint: true,
        openWorldHint: false
      },
      _meta: {
        usage: [
          'Field `supported` defines which tools can be used with language server',
          'Returns capabilities metadata including tool definitions and usage notes',
          'Returns tools that can be used with language server'
        ]
      }
    };
  }

  /**
   * Creates MCP tool for server project enumeration
   *
   * Lists all configured projects for a language server including
   * paths, extensions, and configuration details.
   *
   * @returns {object} MCP tool definition for project listing
   */
  getServerProjects() {
    return {
      title: 'Server Projects',
      description: 'List available projects for a language server',
      inputSchema: z.object({
        language_id: z.string().min(1).describe('Language identifier')
      }),
      outputSchema: McpTool.output,
      annotations: {
        readOnlyHint: true,
        idempotentHint: true,
        openWorldHint: false
      }
    };
  }

  /**
   * Creates MCP tool for language server status monitoring
   *
   * Provides detailed runtime status including process state, uptime,
   * project associations, and error conditions for all language servers.
   *
   * @returns {object} MCP tool definition for server status monitoring
   */
  getServerStatus() {
    return {
      title: 'Server Status',
      description: 'Check running status of language servers',
      inputSchema: z.object({
        language_id: z.string().optional().describe('Optional language identifier')
      }),
      outputSchema: McpTool.output,
      annotations: {
        readOnlyHint: true,
        idempotentHint: true,
        openWorldHint: false
      }
    };
  }

  /**
   * Creates MCP tool for function signature help
   *
   * Provides function signature information, parameter details, and overload
   * documentation to assist with function calls and method invocations.
   *
   * @returns {object} MCP tool definition for signature help
   */
  getSignature() {
    return {
      title: 'Signature',
      description: 'Show function parameters and signature help at cursor position',
      inputSchema: z.object({
        character: z.number().int().positive().optional().describe('Character position (from 1), with `line`, instead of `symbol`'),
        file_path: z.string().min(1).describe('Path to the project file'),
        line: z.number().int().positive().optional().describe('Line number (from 1), with `character`, instead of `symbol`'),
        symbol: z.string().min(1).optional().describe('Symbol name, or `Container.name` for a member, instead of a position')
      }),
      outputSchema: McpTool.output,
      annotations: {
        readOnlyHint: true,
        idempotentHint: true,
        openWorldHint: false
      },
      _meta: {
        usage: [
          'Pass `symbol` by name instead of a position, a name that matches several symbols lists them'
        ]
      }
    };
  }

  /**
   * Creates MCP tool that answers one card about a symbol
   *
   * @returns {object} MCP tool definition
   */
  getSymbol() {
    return {
      title: 'Symbol Card',
      description: 'Show a symbol\'s location, code, docs, what it calls, how often it is called and referenced, and its notes',
      inputSchema: z.object({
        file_path: z.string().min(1).optional().describe('File the symbol is in, when the name matches several symbols'),
        language_id: z.string().min(1).describe('Language identifier of the running language server'),
        symbol: z.string().min(1).describe('Symbol name, or `Container.name` for a member')
      }),
      outputSchema: McpTool.output,
      annotations: {
        readOnlyHint: true,
        idempotentHint: true,
        openWorldHint: false
      },
      _meta: {
        usage: [
          'One call in place of definition, hover, outgoing calls and references',
          'Takes a name, never a position'
        ]
      }
    };
  }

  /**
   * Creates MCP tool for symbol definition navigation
   *
   * Locates primary definitions of symbols, functions, classes, or variables
   * for precise navigation to declaration sites in code.
   *
   * @returns {object} MCP tool definition for definition lookup
   */
  getSymbolDefinitions() {
    return {
      title: 'Symbol Definitions',
      description: 'Navigate to where symbol is originally defined',
      inputSchema: z.object({
        character: z.number().int().positive().optional().describe('Character position (from 1), with `line`, instead of `symbol`'),
        file_path: z.string().min(1).describe('Path to the project file'),
        line: z.number().int().positive().optional().describe('Line number (from 1), with `character`, instead of `symbol`'),
        symbol: z.string().min(1).optional().describe('Symbol name, or `Container.name` for a member, instead of a position')
      }),
      outputSchema: McpTool.output,
      annotations: {
        readOnlyHint: true,
        idempotentHint: true,
        openWorldHint: false
      },
      _meta: {
        usage: [
          'Answers no definition when cursor is placed on symbol definition',
          'Pass `symbol` by name instead of a position, a name that matches several symbols lists them',
          'Place cursor on symbol usage or reference, not definition'
        ]
      }
    };
  }

  /**
   * Creates MCP tool for symbol reference search
   *
   * Finds all usage locations of symbols throughout the workspace
   * with optional inclusion of symbol declarations.
   *
   * @returns {object} MCP tool definition for reference search
   */
  getSymbolReferences() {
    return {
      title: 'Symbol References',
      description: 'Find all locations where symbol is used or referenced',
      inputSchema: z.object({
        character: z.number().int().positive().optional().describe('Character position (from 1), with `line`, instead of `symbol`'),
        file_path: z.string().min(1).describe('Path to the project file'),
        include_declaration: z.boolean().default(true).describe('Include declaration in results'),
        line: z.number().int().positive().optional().describe('Line number (from 1), with `character`, instead of `symbol`'),
        symbol: z.string().min(1).optional().describe('Symbol name, or `Container.name` for a member, instead of a position')
      }),
      outputSchema: McpTool.output,
      annotations: {
        readOnlyHint: true,
        idempotentHint: true,
        openWorldHint: false
      },
      _meta: {
        usage: [
          'Pass `symbol` by name instead of a position, a name that matches several symbols lists them',
          'Place cursor on symbol name',
          'Works with simple symbol references, not complex expressions'
        ]
      }
    };
  }

  /**
   * Creates MCP tool for document symbol listing with pagination
   *
   * Extracts document outline including functions, classes, variables,
   * and other symbols with hierarchical structure and pagination.
   *
   * @returns {object} MCP tool definition for document symbol enumeration
   */
  getSymbols() {
    return {
      title: 'Symbols',
      description: 'List all symbols from document',
      inputSchema: z.object({
        file_path: z.string().min(1).describe('Path to the project file'),
        limit: z.number().int().positive().default(this.limit).describe('Pagination limit for number of symbols to return'),
        offset: z.number().int().nonnegative().default(0).describe('Pagination offset for number of symbols to skip')
      }),
      outputSchema: McpTool.output,
      annotations: {
        readOnlyHint: true,
        idempotentHint: true,
        openWorldHint: false
      }
    };
  }

  /**
   * Creates MCP tool that answers which tests reach a symbol
   *
   * @returns {object} MCP tool definition
   */
  getTests() {
    return {
      title: 'Tests',
      description: 'List the places in test files that reach a symbol through its callers or its references',
      inputSchema: z.object({
        depth: z.number().int().min(1).max(5).default(3).describe('Levels of calls to walk, 3 unless set, 5 at most'),
        file_path: z.string().min(1).optional().describe('File the symbol is in, when the name matches several symbols'),
        language_id: z.string().min(1).describe('Language identifier of the running language server'),
        symbol: z.string().min(1).describe('Symbol name, or `Container.name` for a member')
      }),
      outputSchema: McpTool.output,
      annotations: {
        readOnlyHint: true,
        idempotentHint: true,
        openWorldHint: false
      },
      _meta: {
        usage: [
          'Says when the project patterns leave test folders out, instead of answering that there are no tests',
          'Test files are found by folder (test, tests, spec, __tests__) or name (.test., .spec., _test., test_)'
        ]
      }
    };
  }

  /**
   * Creates MCP tool that answers whether one symbol reaches another through calls
   *
   * @returns {object} MCP tool definition
   */
  getTrace() {
    return {
      title: 'Trace',
      description: 'Find the shortest chain of calls from one symbol to another, breadth first, and show it',
      inputSchema: z.object({
        depth: z.number().int().min(1).max(6).default(4).describe('Levels of calls to walk, 4 unless set, 6 at most'),
        file_path: z.string().min(1).optional().describe('File `from` is in, when its name matches several symbols'),
        from: z.string().min(1).describe('Symbol to start from'),
        language_id: z.string().min(1).describe('Language identifier of the running language server'),
        to: z.string().min(1).describe('Symbol to reach')
      }),
      outputSchema: McpTool.output,
      annotations: {
        readOnlyHint: true,
        idempotentHint: true,
        openWorldHint: false
      },
      _meta: {
        usage: [
          'Calls through an interface or a callback are not followed, so no path is not proof of none',
          'Stops at the first path, the shortest one'
        ]
      }
    };
  }

  /**
   * Creates MCP tool for type definition navigation
   *
   * Navigates to type definitions rather than symbol definitions,
   * useful for understanding data types and class hierarchies.
   *
   * @returns {object} MCP tool definition for type definition lookup
   */
  getTypeDefinitions() {
    return {
      title: 'Type Definitions',
      description: 'Navigate to where symbol type is defined',
      inputSchema: z.object({
        character: z.number().int().positive().optional().describe('Character position (from 1), with `line`, instead of `symbol`'),
        file_path: z.string().min(1).describe('Path to the project file'),
        line: z.number().int().positive().optional().describe('Line number (from 1), with `character`, instead of `symbol`'),
        symbol: z.string().min(1).optional().describe('Symbol name, or `Container.name` for a member, instead of a position')
      }),
      outputSchema: McpTool.output,
      annotations: {
        readOnlyHint: true,
        idempotentHint: true,
        openWorldHint: false
      },
      _meta: {
        usage: [
          'Pass `symbol` by name instead of a position, a name that matches several symbols lists them'
        ]
      }
    };
  }

  /**
   * Creates MCP tool for the type hierarchy of a symbol
   *
   * Prepares the type hierarchy and walks its supertypes, its subtypes or
   * both in the same call, so no item travels back and forth.
   *
   * @returns {object} MCP tool definition for the type hierarchy
   */
  getTypeHierarchy() {
    return {
      title: 'Type Hierarchy',
      description: 'Show the types a type inherits from and the types that inherit from it, walked several levels',
      inputSchema: z.object({
        character: z.number().int().positive().optional().describe('Character position (from 1), with `line`, instead of `symbol`'),
        depth: z.number().int().min(1).max(5).default(1).describe('Levels to walk in each direction, 1 unless set, 5 at most'),
        direction: z.enum(['both', 'subtypes', 'supertypes']).default('both').describe('Walk the supertypes, the subtypes or both, both unless set'),
        file_path: z.string().min(1).describe('Path to the project file'),
        line: z.number().int().positive().optional().describe('Line number (from 1), with `character`, instead of `symbol`'),
        symbol: z.string().min(1).optional().describe('Symbol name, or `Container.name` for a member, instead of a position')
      }),
      outputSchema: McpTool.output,
      annotations: {
        readOnlyHint: true,
        idempotentHint: true,
        openWorldHint: false
      },
      _meta: {
        usage: [
          'Answers in one call what get_subtypes and get_supertypes answered one item at a time',
          'Pass `symbol` by name instead of a position, a name that matches several symbols lists them'
        ]
      }
    };
  }
  /**
   * Creates MCP tool for document formatting
   *
   * Applies consistent code formatting using language server style rules
   * including indentation, spacing, and language-specific conventions.
   *
   * @returns {object} MCP tool definition for document formatting
   */
  previewFormat() {
    return {
      title: 'Format Preview',
      description: 'Preview the edits that would format the entire document, without changing the file',
      inputSchema: z.object({
        file_path: z.string().min(1).describe('Path to the project file')
      }),
      outputSchema: McpTool.output,
      annotations: {
        readOnlyHint: true,
        idempotentHint: true,
        openWorldHint: false
      },
      _meta: {
        usage: [
          'Indents with the project `tabSize` and `insertSpaces` preferences, two spaces unless set'
        ]
      }
    };
  }

  /**
   * Creates MCP tool for range-specific code formatting
   *
   * Applies formatting to selected text ranges while preserving
   * surrounding code structure and maintaining style consistency.
   *
   * @returns {object} MCP tool definition for range formatting
   */
  previewRangeFormat() {
    return {
      title: 'Range Format Preview',
      description: 'Preview the edits that would format a code range, without changing the file',
      inputSchema: z.object({
        end_character: z.number().int().positive().optional().describe('End character position (from 1), instead of `symbol`'),
        end_line: z.number().int().positive().optional().describe('End line number (from 1), instead of `symbol`'),
        file_path: z.string().min(1).describe('Path to the project file'),
        start_character: z.number().int().positive().optional().describe('Start character position (from 1), instead of `symbol`'),
        start_line: z.number().int().positive().optional().describe('Start line number (from 1), instead of `symbol`'),
        symbol: z.string().min(1).optional().describe('Symbol name, or `Container.name` for a member, its whole declaration is the range')
      }),
      outputSchema: McpTool.output,
      annotations: {
        readOnlyHint: true,
        idempotentHint: true,
        openWorldHint: false
      },
      _meta: {
        usage: [
          'Indents with the project `tabSize` and `insertSpaces` preferences, two spaces unless set',
          'Pass `symbol` by name instead of a position, a name that matches several symbols lists them'
        ]
      }
    };
  }

  /**
   * Creates MCP tool for symbol rename preview
   *
   * Generates preview of all code locations that would be affected
   * by symbol rename operations for review before execution.
   *
   * @returns {object} MCP tool definition for rename preview
   */
  previewRename() {
    return {
      title: 'Rename Preview',
      description: 'Preview all locations that would be renamed with symbol, without changing any file',
      inputSchema: z.object({
        character: z.number().int().positive().optional().describe('Character position (from 1), with `line`, instead of `symbol`'),
        file_path: z.string().min(1).describe('Path to the project file'),
        line: z.number().int().positive().optional().describe('Line number (from 1), with `character`, instead of `symbol`'),
        new_name: z.string().min(1).describe('New name for the symbol'),
        symbol: z.string().min(1).optional().describe('Symbol name, or `Container.name` for a member, instead of a position')
      }),
      outputSchema: McpTool.output,
      annotations: {
        readOnlyHint: true,
        idempotentHint: true,
        openWorldHint: false
      },
      _meta: {
        usage: [
          'Pass `symbol` by name instead of a position, a name that matches several symbols lists them'
        ]
      }
    };
  }

  /**
   * Creates MCP tool for language server restart operations
   *
   * Enables restarting language servers with new project configurations
   * for error recovery and configuration changes.
   *
   * @returns {object} MCP tool definition for server restart
   */
  restartServer() {
    return {
      title: 'Restart Server',
      description: 'Restart language server with optional project selection',
      inputSchema: z.object({
        language_id: z.string().min(1).describe('Language identifier'),
        project: z.string().min(1).describe('Project name to load')
      }),
      outputSchema: McpTool.output,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false
      }
    };
  }

  /**
   * Creates MCP tool that saves a note on a symbol, a file or a project
   *
   * @returns {object} MCP tool definition
   */
  saveNote() {
    return {
      title: 'Save Note',
      description: 'Leave a note for the next reader on a symbol, a file or the project: a decision, a reason, a dead end or a gotcha',
      inputSchema: z.object({
        body: z.string().min(1).max(2000).describe('What the next reader should know, in plain words'),
        file_path: z.string().min(1).optional().describe('File the note is on, or the file of `symbol` when its name matches several symbols'),
        kind: z.enum(['decision', 'dead_end', 'gotcha', 'reason']).describe('Kind of note'),
        language_id: z.string().min(1).describe('Language identifier of the running language server'),
        link: z.string().min(1).max(500).optional().describe('Where it was decided, like a Slack post or a pull request'),
        replaces: z.number().int().positive().optional().describe('Number of the note this one replaces, which is withdrawn'),
        symbol: z.string().min(1).optional().describe('Symbol name, or `Container.name` for a member, leave out for a file or project note')
      }),
      outputSchema: McpTool.output,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false
      },
      _meta: {
        usage: [
          'A note on a symbol keeps a hash of its definition, so readers are told when the code changed since',
          'Lists the notes already on the same place, so they can be checked against the new one',
          'Needs the shared database, see Shared Database in the README',
          'Pass `replaces` to correct a note, the old one is withdrawn and the chain is kept'
        ]
      }
    };
  }

  /**
   * Creates MCP tool for language server startup operations
   *
   * Initializes new language server instances with project selection,
   * enabling LSP features for target codebases and development workflows.
   *
   * @returns {object} MCP tool definition for server startup
   */
  startServer() {
    return {
      title: 'Start Server',
      description: 'Start language server with project selection',
      inputSchema: z.object({
        language_id: z.string().min(1).describe('Language identifier'),
        project: z.string().optional().describe('Optional project name to load (default: first server language project)')
      }),
      outputSchema: McpTool.output,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false
      }
    };
  }

  /**
   * Creates MCP tool for language server shutdown operations
   *
   * Gracefully terminates language server processes with proper cleanup,
   * ensuring resource management and process lifecycle control.
   *
   * @returns {object} MCP tool definition for server shutdown
   */
  stopServer() {
    return {
      title: 'Stop Server',
      description: 'Stop running language server',
      inputSchema: z.object({
        language_id: z.string().min(1).describe('Language identifier')
      }),
      outputSchema: McpTool.output,
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: false
      }
    };
  }

  /**
   * Creates MCP tool for bringing the database up to date
   *
   * Applies the bundled migrations of the `lsp` schema, imports the lsp.json
   * file of `LSP_FILE_PATH` when one is set, and reads the languages and
   * projects again. Only the owner of the schema can run it.
   *
   * @returns {object} MCP tool definition for the database update
   */
  update() {
    return {
      title: 'Update Database',
      description: [
        'Bring the `lsp` database schema up to date, import the lsp.json file of LSP_FILE_PATH, and read the languages and projects again',
        '',
        'Usage:',
        '- Needs a settings file with `database` and `computer`, and the owner of the schema as the database login',
        '- The import keeps what the database already has, and adds a checkout only when its path exists on this computer'
      ].join('\n'),
      inputSchema: z.object({}),
      outputSchema: McpTool.output,
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: false
      }
    };
  }

  /**
   * Creates MCP tool that withdraws a note
   *
   * @returns {object} MCP tool definition
   */
  withdrawNote() {
    return {
      title: 'Withdraw Note',
      description: 'Withdraw a note that no longer holds, it stays in the database but is no longer shown',
      inputSchema: z.object({
        id: z.number().int().positive().describe('Number of the note, from get_notes'),
        language_id: z.string().min(1).describe('Language identifier of the running language server, whose project holds the note')
      }),
      outputSchema: McpTool.output,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false
      },
      _meta: {
        usage: [
          'Needs the shared database, see Shared Database in the README',
          'To correct a note rather than drop it, save a new one with `replaces`'
        ]
      }
    };
  }
}
