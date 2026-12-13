/**
 * Symbol Name Resolution
 *
 * @module server/symbol
 * @author AXIVO
 * @license BSD-3-Clause
 */

import { readFileSync } from 'node:fs';
import { relative, resolve } from 'node:path';
import { DocumentSymbolRequest, WorkspaceSymbolRequest, type Position, type Range } from 'vscode-languageserver-protocol';
import { Answer, type Place } from './answer.js';
import { Client } from './client.js';
import { Uri } from './uri.js';

/**
 * A symbol found by name
 *
 * @property {string} file - Absolute path of the file that declares it
 * @property {string} name - Symbol name, with its container when the server gave one
 * @property {Position} position - Position of the name, for requests that take a position
 * @property {Range} range - Whole declaration, for requests that take a range
 */
export type Target = {
  file: string;
  name: string;
  position: Position;
  range: Range;
};

/**
 * A symbol the way a language server lists it, a `DocumentSymbol` or a `SymbolInformation`
 */
type LspSymbol = {
  children?: LspSymbol[];
  containerName?: string;
  location?: { range?: Range; uri: string };
  name: string;
  range?: Range;
  selectionRange?: Range;
};

/**
 * Finds a symbol by its name, so a tool can take a name instead of a position
 *
 * A name is looked up in the file's own symbols first, then in the project's
 * workspace symbols. `Greeter.greet` names a member by its container. When a
 * name matches more than one symbol, the matches are listed in words, and
 * none is picked.
 *
 * @class Symbols
 */
export class Symbols {
  private client: Client;

  /**
   * Creates a resolver that asks the running language servers
   *
   * @param {Client} client - Client of the running language servers
   */
  constructor(client: Client) {
    this.client = client;
  }

  /**
   * Flattens document symbols, keeping each child's container name
   *
   * @private
   * @param {LspSymbol[]} symbols - Symbols as the server listed them
   * @param {string} uri - URI of the file, for document symbols that carry none
   * @param {string} [container] - Name of the parent symbol
   * @returns {Target[]} One entry per symbol, children included
   */
  private flatten(symbols: LspSymbol[], uri: string, container?: string): Target[] {
    const targets: Target[] = [];
    for (const symbol of symbols) {
      const range = symbol.range ?? symbol.location?.range;
      if (range) {
        const name = symbol.containerName ?? container;
        const file = Uri.toPath(symbol.location?.uri ?? uri);
        targets.push({ file, name: name ? `${name}.${symbol.name}` : symbol.name, position: this.getNamePosition(file, symbol.name, (symbol.selectionRange ?? range).start, range.end.line), range });
      }
      if (symbol.children?.length) {
        targets.push(...this.flatten(symbol.children, uri, symbol.name));
      }
    }
    return targets;
  }

  /**
   * Leaves out the imports and re-exports among several matches of a name
   *
   * typescript-language-server lists `import { Store }` as a workspace symbol
   * named Store, so a name with one class and three imports looked like four
   * symbols. An import is not in the document symbols of its file, which list
   * what the file declares, so a match that its file does not declare is an
   * alias of a symbol declared elsewhere. When the document symbols cannot be
   * read, or every match is an alias, the matches stay as they were.
   *
   * @private
   * @param {Target[]} matches - Symbols that match a name
   * @param {AbortSignal} [signal] - Signal of the tool call
   * @returns {Promise<Target[]>} The matches that their files declare
   */
  private async dropAliases(matches: Target[], signal?: AbortSignal): Promise<Target[]> {
    if (matches.length < 2) {
      return matches;
    }
    const declared = new Map<string, Target[] | undefined>();
    for (const file of new Set(matches.map((match) => match.file))) {
      const uri = Uri.fromPath(file);
      const answer = await this.client.sendServerRequest(file, DocumentSymbolRequest.method, { textDocument: { uri } }, signal);
      declared.set(file, Array.isArray(answer) ? this.flatten(answer as LspSymbol[], uri) : undefined);
    }
    const kept = matches.filter((match) => {
      const own = declared.get(match.file);
      const short = match.name.split('.').at(-1);
      return !own || own.some((symbol) => symbol.name.split('.').at(-1) === short && symbol.range.start.line <= match.position.line && match.position.line <= symbol.range.end.line);
    });
    return kept.length ? kept : matches;
  }

  /**
   * Finds where a name starts, since some servers give the start of the whole declaration
   *
   * pyright starts a decorated class at its decorator, and others start a
   * symbol at a comment or a keyword, so the name is looked for from the start
   * the server gave down to the end of the symbol's range.
   *
   * @private
   * @param {string} file - File that declares the symbol
   * @param {string} name - Symbol name without its container
   * @param {Position} start - Start the server gave
   * @param {number} [endLine] - Last line of the symbol's range
   * @returns {Position} Position of the name, or the given start when the name is not in the range
   */
  private getNamePosition(file: string, name: string, start: Position, endLine: number = start.line): Position {
    try {
      const lines = readFileSync(file, 'utf8').split(/\r?\n/);
      const pattern = new RegExp(`(?<![\\w$])${name.replace(/[$]/g, '\\$')}(?![\\w$])`);
      for (let line = start.line; line <= Math.min(endLine, lines.length - 1); line++) {
        const from = line === start.line ? start.character : 0;
        const match = pattern.exec((lines[line] ?? '').slice(from));
        if (match) {
          return { character: from + match.index, line };
        }
      }
      return start;
    } catch {
      return start;
    }
  }

  /**
   * Keeps the symbols a name points to
   *
   * A name that matches a symbol's full name, container included, keeps only
   * those, so `greet` is the top-level function when there is one, and
   * `Greeter.greet` the member. Otherwise the name matches members of any
   * container.
   *
   * @private
   * @param {Target[]} targets - Candidate symbols
   * @param {string} name - Name, or container and name joined by a dot
   * @returns {Target[]} Matching symbols, one per declaring line
   */
  private match(targets: Target[], name: string): Target[] {
    const seen = new Set<string>();
    const unique = targets.filter((target) => {
      const key = `${target.file}:${target.position.line}:${target.name}`;
      const found = !seen.has(key);
      seen.add(key);
      return found;
    });
    const exact = unique.filter((target) => target.name === name);
    return exact.length ? exact : unique.filter((target) => target.name.endsWith(`.${name}`));
  }

  /**
   * Gives workspace symbols their container, from the document symbols of their file
   *
   * Some language servers, typescript-language-server among them, answer
   * workspace symbols with no container name, so `Client.stopServer` would
   * match nothing. The document symbols of the file name the container.
   *
   * @private
   * @param {Target[]} targets - Workspace symbols
   * @param {AbortSignal} [signal] - Signal of the tool call
   * @returns {Promise<Target[]>} The symbols, named `Container.name` where the file says so
   */
  private async qualify(targets: Target[], signal?: AbortSignal): Promise<Target[]> {
    const names = new Map<string, Target[]>();
    for (const file of new Set(targets.map((target) => target.file))) {
      const uri = Uri.fromPath(file);
      const documents = await this.client.sendServerRequest(file, DocumentSymbolRequest.method, { textDocument: { uri } }, signal, false);
      names.set(file, Array.isArray(documents) ? this.flatten(documents as LspSymbol[], uri) : []);
    }
    return targets.map((target) => {
      const short = target.name.split('.').at(-1);
      const found = names.get(target.file)?.find((symbol) => symbol.position.line === target.position.line && symbol.name.split('.').at(-1) === short);
      return found && found.name.length > target.name.length ? { ...target, name: found.name } : target;
    });
  }

  /**
   * Resolves a symbol name to the symbol it names
   *
   * @param {string} filePath - File the question is about, its symbols are searched first
   * @param {string} name - Symbol name, or container and name joined by a dot
   * @param {AbortSignal} [signal] - Cancels the language server requests
   * @returns {Promise<Target | string>} The symbol, or a readable answer when none or several match
   */
  async resolve(filePath: string, name: string, signal?: AbortSignal): Promise<Target | string> {
    const file = resolve(filePath);
    const uri = Uri.fromPath(file);
    const documents = await this.client.sendServerRequest(file, DocumentSymbolRequest.method, { textDocument: { uri } }, signal);
    const failed = Answer.getError(documents);
    if (failed !== undefined) {
      return failed;
    }
    let matches = Array.isArray(documents) ? this.match(this.flatten(documents as LspSymbol[], uri), name) : [];
    let scope = 'file';
    if (!matches.length) {
      const query = name.split('.').at(-1) ?? name;
      const workspace = await this.client.sendServerRequest(file, WorkspaceSymbolRequest.method, { query }, signal);
      const lost = Answer.getError(workspace);
      if (lost !== undefined) {
        return lost;
      }
      matches = Array.isArray(workspace) ? this.match(this.flatten(workspace as LspSymbol[], uri), name) : [];
      scope = 'project';
    }
    matches = await this.dropAliases(matches, signal);
    if (matches.length === 1 && matches[0]) {
      return matches[0];
    }
    const project = this.client.getProjectRoot(file);
    const places: Place[] = Answer.getPlaces(matches.map((match) => ({ range: { end: match.position, start: match.position }, uri: Uri.fromPath(match.file) })), project?.path);
    const where = project ? `the symbols of ${relative(project.path, file)} and of project '${project.name}'` : `the symbols of ${file}`;
    if (!matches.length) {
      return Answer.write([], `${where} for '${name}'`, `No symbol named '${name}' was found, pass line and character instead.`);
    }
    const lines = Answer.write(places, `the ${scope} symbols for '${name}'`, '').split('\n');
    return [`'${name}' names ${matches.length} symbols, pass the file and line of the one you mean, or its container as Container.${name.split('.').at(-1)}:`, ...lines].join('\n');
  }

  /**
   * Finds a symbol by name across the project of a running language server
   *
   * For the tools that take a name and no file. Answers the symbol when one
   * matches, and otherwise words that list the matches or say none was found.
   *
   * @param {string} languageId - Language identifier of the running server
   * @param {string} name - Symbol name, or `Container.name` for a member
   * @param {AbortSignal} [signal] - Signal of the tool call
   * @returns {Promise<Target | string>} The symbol, or words to answer with
   */
  async resolveName(languageId: string, name: string, signal?: AbortSignal): Promise<Target | string> {
    const project = this.client.getProject(languageId);
    if (!project) {
      return `Language server '${languageId}' is not running.`;
    }
    const query = name.split('.').at(-1) ?? name;
    const workspace = await this.client.sendRequest(languageId, project.name, WorkspaceSymbolRequest.method, { query }, signal);
    const error = Answer.getError(workspace);
    if (error) {
      return error;
    }
    const short = name.split('.').at(-1) ?? name;
    let candidates = this.flatten((workspace ?? []) as LspSymbol[], '').filter((target) => target.name === short || target.name.endsWith(`.${short}`));
    if (name.includes('.')) {
      candidates = await this.qualify(candidates, signal);
    }
    const matches = await this.dropAliases(this.match(candidates, name), signal);
    if (matches.length === 1 && matches[0]) {
      return matches[0];
    }
    if (!matches.length) {
      return Answer.write([], `the symbols of project '${project.name}' for '${name}'`, `No symbol named '${name}' was found, find_symbol lists near names.`);
    }
    const places: Place[] = Answer.getPlaces(matches.map((match) => ({ range: { end: match.position, start: match.position }, uri: Uri.fromPath(match.file) })), project.path);
    const lines = Answer.write(places, `the project symbols for '${name}'`, '').split('\n');
    return [`'${name}' names ${matches.length} symbols, pass the file of the one you mean as \`file_path\`, or its container as Container.${query}:`, ...lines].join('\n');
  }
}
