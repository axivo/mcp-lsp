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
   * Creates MCP tool for call hierarchy preparation
   *
   * Enables exploration of caller and callee relationships for functions and methods,
   * supporting code navigation and dependency analysis.
   *
   * @returns {object} MCP tool definition for call hierarchy analysis
   */
  getCallHierarchy() {
    return {
      title: 'Call Hierarchy',
      description: 'Build call hierarchy showing caller and callee relationships',
      inputSchema: z.object({
        character: z.number().int().nonnegative().optional().describe('Character position (zero-based), with `line`, instead of `symbol`'),
        file_path: z.string().min(1).describe('Path to the project file'),
        line: z.number().int().nonnegative().optional().describe('Line number (zero-based), with `character`, instead of `symbol`'),
        symbol: z.string().min(1).optional().describe('Symbol name, or `Container.name` for a member, instead of a position')
      }),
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
        character: z.number().int().nonnegative().optional().describe('Character position (zero-based), with `line`, instead of `symbol`'),
        file_path: z.string().min(1).describe('Path to the project file'),
        line: z.number().int().nonnegative().optional().describe('Line number (zero-based), with `character`, instead of `symbol`'),
        symbol: z.string().min(1).optional().describe('Symbol name, or `Container.name` for a member, instead of a position')
      }),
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
   * Creates MCP tool for resolving code action details
   *
   * Enables fetching complete information for code actions including
   * workspace edits, commands, and additional context.
   *
   * @returns {object} MCP tool definition for code action resolution
   */
  getCodeResolves() {
    return {
      title: 'Code Action Resolve',
      description: 'Resolve additional details for a code action item',
      inputSchema: z.object({
        file_path: z.string().min(1).describe('Path to the project file where the code action was obtained'),
        item: McpTool.item.describe('Code action item from get_code_actions tool')
      }),
      annotations: {
        readOnlyHint: true,
        idempotentHint: true,
        openWorldHint: false
      }
    };
  }

  /**
   * Creates MCP tool for document color extraction
   *
   * Identifies color values (hex, rgb, hsl) within documents for
   * color picker integration and visual color management.
   *
   * @returns {object} MCP tool definition for color detection
   */
  getColors() {
    return {
      title: 'Colors',
      description: 'Extract color definitions and references from document',
      inputSchema: z.object({
        file_path: z.string().min(1).describe('Path to the project file')
      }),
      annotations: {
        readOnlyHint: true,
        idempotentHint: true,
        openWorldHint: false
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
        character: z.number().int().nonnegative().describe('Character position (zero-based)'),
        file_path: z.string().min(1).describe('Path to the project file'),
        limit: z.number().int().positive().default(this.limit).describe('Pagination limit for number of completions to return'),
        line: z.number().int().nonnegative().describe('Line number (zero-based)'),
        offset: z.number().int().nonnegative().default(0).describe('Pagination offset for number of completions to skip')
      }),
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
      annotations: {
        readOnlyHint: true,
        idempotentHint: true,
        openWorldHint: false
      }
    };
  }

  /**
   * Creates MCP tool for code folding range identification
   *
   * Analyzes document structure to find collapsible code sections like
   * functions, classes, blocks, and comments for improved editor navigation.
   *
   * @returns {object} MCP tool definition for folding range analysis
   */
  getFoldingRanges() {
    return {
      title: 'Folding Ranges',
      description: 'Identify collapsible code sections for code editor folding from document',
      inputSchema: z.object({
        file_path: z.string().min(1).describe('Path to the project file')
      }),
      annotations: {
        readOnlyHint: true,
        idempotentHint: true,
        openWorldHint: false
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
  getFormat() {
    return {
      title: 'Format',
      description: 'Format entire document using language server rules',
      inputSchema: z.object({
        file_path: z.string().min(1).describe('Path to the project file')
      }),
      annotations: {
        readOnlyHint: true,
        idempotentHint: true,
        openWorldHint: false
      }
    };
  }

  /**
   * Creates MCP tool for symbol highlighting
   *
   * Highlights all occurrences of the symbol under cursor for visual
   * identification and quick navigation to related code locations.
   *
   * @returns {object} MCP tool definition for symbol highlighting
   */
  getHighlights() {
    return {
      title: 'Highlights',
      description: 'Highlight all occurrences of symbol at cursor position',
      inputSchema: z.object({
        character: z.number().int().nonnegative().optional().describe('Character position (zero-based), with `line`, instead of `symbol`'),
        file_path: z.string().min(1).describe('Path to the project file'),
        line: z.number().int().nonnegative().optional().describe('Line number (zero-based), with `character`, instead of `symbol`'),
        symbol: z.string().min(1).optional().describe('Symbol name, or `Container.name` for a member, instead of a position')
      }),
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
        character: z.number().int().nonnegative().optional().describe('Character position (zero-based), with `line`, instead of `symbol`'),
        file_path: z.string().min(1).describe('Path to the project file'),
        line: z.number().int().nonnegative().optional().describe('Line number (zero-based), with `character`, instead of `symbol`'),
        symbol: z.string().min(1).optional().describe('Symbol name, or `Container.name` for a member, instead of a position')
      }),
      annotations: {
        readOnlyHint: true,
        idempotentHint: true,
        openWorldHint: false
      },
      _meta: {
        usage: [
          'Pass `symbol` by name instead of a position, a name that matches several symbols lists them',
          'Returns null when hovering over whitespace or comments'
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
        character: z.number().int().nonnegative().optional().describe('Character position (zero-based), with `line`, instead of `symbol`'),
        file_path: z.string().min(1).describe('Path to the project file'),
        line: z.number().int().nonnegative().optional().describe('Line number (zero-based), with `character`, instead of `symbol`'),
        symbol: z.string().min(1).optional().describe('Symbol name, or `Container.name` for a member, instead of a position')
      }),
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
   * Creates MCP tool for call hierarchy incoming calls analysis
   *
   * Discovers all functions that call the specified symbol,
   * enabling reverse dependency analysis and call graph exploration.
   *
   * @returns {object} MCP tool definition for incoming call analysis
   */
  getIncomingCalls() {
    return {
      title: 'Incoming Calls',
      description: 'Show all functions that call this symbol',
      inputSchema: z.object({
        item: McpTool.item.describe('Call hierarchy item from get_call_hierarchy tool')
      }),
      annotations: {
        readOnlyHint: true,
        idempotentHint: true,
        openWorldHint: false
      }
    };
  }

  /**
   * Creates MCP tool for resolving inlay hint details
   *
   * Fetches complete information for inlay hints including tooltips,
   * click actions, and extended documentation context.
   *
   * @returns {object} MCP tool definition for inlay hint resolution
   */
  getInlayHint() {
    return {
      title: 'Inlay Hint Resolve',
      description: 'Resolve additional details for an inlay hint item',
      inputSchema: z.object({
        file_path: z.string().min(1).describe('Path to the project file where the inlay hint was obtained'),
        item: McpTool.item.describe('Inlay hint item from get_inlay_hints tool')
      }),
      annotations: {
        readOnlyHint: true,
        idempotentHint: true,
        openWorldHint: false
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
        end_character: z.number().int().nonnegative().optional().describe('End character position (zero-based), instead of `symbol`'),
        end_line: z.number().int().nonnegative().optional().describe('End line number (zero-based), instead of `symbol`'),
        file_path: z.string().min(1).describe('Path to the project file'),
        start_character: z.number().int().nonnegative().optional().describe('Start character position (zero-based), instead of `symbol`'),
        start_line: z.number().int().nonnegative().optional().describe('Start line number (zero-based), instead of `symbol`'),
        symbol: z.string().min(1).optional().describe('Symbol name, or `Container.name` for a member, its whole declaration is the range')
      }),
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
   * Creates MCP tool for resolving document link targets
   *
   * Fetches actual target URLs for clickable links within documents,
   * enabling navigation to external resources and file references.
   *
   * @returns {object} MCP tool definition for document link resolution
   */
  getLinkResolves() {
    return {
      title: 'Document Link Resolve',
      description: 'Resolve target URL for a document link item',
      inputSchema: z.object({
        file_path: z.string().min(1).describe('Path to the project file where the document link was obtained'),
        item: McpTool.item.describe('Document link item from get_links tool')
      }),
      annotations: {
        readOnlyHint: true,
        idempotentHint: true,
        openWorldHint: false
      }
    };
  }

  /**
   * Creates MCP tool for linked editing range discovery
   *
   * Identifies ranges that should be edited simultaneously, such as
   * HTML tag pairs or variable declarations that need synchronized updates.
   *
   * @returns {object} MCP tool definition for linked editing analysis
   */
  getLinkedEditingRange() {
    return {
      title: 'Linked Editing Range',
      description: 'Find related ranges that should be edited simultaneously',
      inputSchema: z.object({
        character: z.number().int().nonnegative().optional().describe('Character position (zero-based), with `line`, instead of `symbol`'),
        file_path: z.string().min(1).describe('Path to the project file'),
        line: z.number().int().nonnegative().optional().describe('Line number (zero-based), with `character`, instead of `symbol`'),
        symbol: z.string().min(1).optional().describe('Symbol name, or `Container.name` for a member, instead of a position')
      }),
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
      annotations: {
        readOnlyHint: true,
        idempotentHint: true,
        openWorldHint: false
      }
    };
  }

  /**
   * Creates MCP tool for call hierarchy outgoing calls analysis
   *
   * Discovers all functions called by the specified symbol,
   * enabling dependency analysis and call graph exploration.
   *
   * @returns {object} MCP tool definition for outgoing call analysis
   */
  getOutgoingCalls() {
    return {
      title: 'Outgoing Calls',
      description: 'Show all functions that this symbol calls',
      inputSchema: z.object({
        item: McpTool.item.describe('Call hierarchy item from get_call_hierarchy tool')
      }),
      annotations: {
        readOnlyHint: true,
        idempotentHint: true,
        openWorldHint: false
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
   * Creates MCP tool for range-specific code formatting
   *
   * Applies formatting to selected text ranges while preserving
   * surrounding code structure and maintaining style consistency.
   *
   * @returns {object} MCP tool definition for range formatting
   */
  getRangeFormat() {
    return {
      title: 'Range Format',
      description: 'Format specific code range using language server rules',
      inputSchema: z.object({
        end_character: z.number().int().nonnegative().optional().describe('End character position (zero-based), instead of `symbol`'),
        end_line: z.number().int().nonnegative().optional().describe('End line number (zero-based), instead of `symbol`'),
        file_path: z.string().min(1).describe('Path to the project file'),
        start_character: z.number().int().nonnegative().optional().describe('Start character position (zero-based), instead of `symbol`'),
        start_line: z.number().int().nonnegative().optional().describe('Start line number (zero-based), instead of `symbol`'),
        symbol: z.string().min(1).optional().describe('Symbol name, or `Container.name` for a member, its whole declaration is the range')
      }),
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
   * Creates MCP tool for resolving completion item details
   *
   * Fetches extended information for completion items including
   * documentation, additional text edits, and detailed type information.
   *
   * @returns {object} MCP tool definition for completion resolution
   */
  getResolves() {
    return {
      title: 'Completion Resolve',
      description: 'Resolve additional details for a completion item',
      inputSchema: z.object({
        file_path: z.string().min(1).describe('Path to the project file where the completion was obtained'),
        item: McpTool.item.describe('Completion item from get_completions tool')
      }),
      annotations: {
        readOnlyHint: true,
        idempotentHint: true,
        openWorldHint: false
      }
    };
  }

  /**
   * Creates MCP tool for intelligent selection expansion
   *
   * Expands text selection to logical code boundaries like expressions,
   * statements, blocks, and functions for efficient code selection.
   *
   * @returns {object} MCP tool definition for selection range expansion
   */
  getSelectionRange() {
    return {
      title: 'Selection Range',
      description: 'Expand selection to logical code boundaries',
      inputSchema: z.object({
        character: z.number().int().nonnegative().optional().describe('Character position (zero-based), with `line`, instead of `symbol`'),
        file_path: z.string().min(1).describe('Path to the project file'),
        line: z.number().int().nonnegative().optional().describe('Line number (zero-based), with `character`, instead of `symbol`'),
        symbol: z.string().min(1).optional().describe('Symbol name, or `Container.name` for a member, instead of a position')
      }),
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
   * Creates MCP tool for semantic token analysis
   *
   * Extracts detailed syntax tokens for enhanced syntax highlighting,
   * including token types, modifiers, and semantic classifications.
   *
   * @returns {object} MCP tool definition for semantic token extraction
   */
  getSemanticTokens() {
    return {
      title: 'Semantic Tokens',
      description: 'Extract detailed syntax tokens for advanced highlighting and analysis from document',
      inputSchema: z.object({
        file_path: z.string().min(1).describe('Path to the project file')
      }),
      annotations: {
        readOnlyHint: true,
        idempotentHint: true,
        openWorldHint: false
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
        character: z.number().int().nonnegative().optional().describe('Character position (zero-based), with `line`, instead of `symbol`'),
        file_path: z.string().min(1).describe('Path to the project file'),
        line: z.number().int().nonnegative().optional().describe('Line number (zero-based), with `character`, instead of `symbol`'),
        symbol: z.string().min(1).optional().describe('Symbol name, or `Container.name` for a member, instead of a position')
      }),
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
   * Creates MCP tool for type hierarchy subtype discovery
   *
   * Finds all derived classes and implementing types that inherit
   * from the specified type for inheritance analysis.
   *
   * @returns {object} MCP tool definition for subtype discovery
   */
  getSubtypes() {
    return {
      title: 'Subtypes',
      description: 'Find all subtypes that inherit from this type',
      inputSchema: z.object({
        item: McpTool.item.describe('Type hierarchy item from get_type_hierarchy tool')
      }),
      annotations: {
        readOnlyHint: true,
        idempotentHint: true,
        openWorldHint: false
      }
    };
  }

  /**
   * Creates MCP tool for type hierarchy supertype discovery
   *
   * Finds all base classes and implemented interfaces that the
   * specified type inherits from for inheritance analysis.
   *
   * @returns {object} MCP tool definition for supertype discovery
   */
  getSupertypes() {
    return {
      title: 'Supertypes',
      description: 'Find all parent types that this type inherits from',
      inputSchema: z.object({
        item: McpTool.item.describe('Type hierarchy item from get_type_hierarchy tool')
      }),
      annotations: {
        readOnlyHint: true,
        idempotentHint: true,
        openWorldHint: false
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
        character: z.number().int().nonnegative().optional().describe('Character position (zero-based), with `line`, instead of `symbol`'),
        file_path: z.string().min(1).describe('Path to the project file'),
        line: z.number().int().nonnegative().optional().describe('Line number (zero-based), with `character`, instead of `symbol`'),
        symbol: z.string().min(1).optional().describe('Symbol name, or `Container.name` for a member, instead of a position')
      }),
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
        character: z.number().int().nonnegative().optional().describe('Character position (zero-based), with `line`, instead of `symbol`'),
        file_path: z.string().min(1).describe('Path to the project file'),
        include_declaration: z.boolean().default(true).describe('Include declaration in results'),
        line: z.number().int().nonnegative().optional().describe('Line number (zero-based), with `character`, instead of `symbol`'),
        symbol: z.string().min(1).optional().describe('Symbol name, or `Container.name` for a member, instead of a position')
      }),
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
   * Creates MCP tool for symbol rename preview
   *
   * Generates preview of all code locations that would be affected
   * by symbol rename operations for review before execution.
   *
   * @returns {object} MCP tool definition for rename preview
   */
  getSymbolRenames() {
    return {
      title: 'Symbol Renames',
      description: 'Preview all locations that would be renamed with symbol',
      inputSchema: z.object({
        character: z.number().int().nonnegative().optional().describe('Character position (zero-based), with `line`, instead of `symbol`'),
        file_path: z.string().min(1).describe('Path to the project file'),
        line: z.number().int().nonnegative().optional().describe('Line number (zero-based), with `character`, instead of `symbol`'),
        new_name: z.string().min(1).describe('New name for the symbol'),
        symbol: z.string().min(1).optional().describe('Symbol name, or `Container.name` for a member, instead of a position')
      }),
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
      annotations: {
        readOnlyHint: true,
        idempotentHint: true,
        openWorldHint: false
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
        character: z.number().int().nonnegative().optional().describe('Character position (zero-based), with `line`, instead of `symbol`'),
        file_path: z.string().min(1).describe('Path to the project file'),
        line: z.number().int().nonnegative().optional().describe('Line number (zero-based), with `character`, instead of `symbol`'),
        symbol: z.string().min(1).optional().describe('Symbol name, or `Container.name` for a member, instead of a position')
      }),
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
   * Creates MCP tool for type hierarchy analysis
   *
   * Builds type hierarchy structure showing inheritance relationships
   * for object-oriented programming navigation and analysis.
   *
   * @returns {object} MCP tool definition for type hierarchy preparation
   */
  getTypeHierarchy() {
    return {
      title: 'Type Hierarchy',
      description: 'Build type hierarchy showing inheritance relationships',
      inputSchema: z.object({
        character: z.number().int().nonnegative().optional().describe('Character position (zero-based), with `line`, instead of `symbol`'),
        file_path: z.string().min(1).describe('Path to the project file'),
        line: z.number().int().nonnegative().optional().describe('Line number (zero-based), with `character`, instead of `symbol`'),
        symbol: z.string().min(1).optional().describe('Symbol name, or `Container.name` for a member, instead of a position')
      }),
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
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false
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
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: false
      }
    };
  }
}
