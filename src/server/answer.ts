/**
 * Readable Answers for Locations
 *
 * @module server/answer
 * @author AXIVO
 * @license BSD-3-Clause
 */

import { readFileSync } from 'node:fs';
import { isAbsolute, relative } from 'node:path';
import { Uri } from './uri.js';

/**
 * Readable text for the agent, with the language server's answer it was written from
 *
 * The text counts lines from 1 and leaves out what the agent rarely needs. The
 * answer goes along as it came, as the tool result's `structuredContent`, for a
 * client that wants the protocol's own shape.
 *
 * @class Reply
 */
export class Reply {
  /**
   * @param {string} text - Readable answer
   * @param {unknown} result - Language server answer as the protocol sent it
   */
  constructor(readonly text: string, readonly result: unknown) {}
}

/**
 * A place in a file, as the answer shows it
 *
 * @property {string} code - The line of code, trimmed
 * @property {number} line - Line counted from 1
 * @property {string} path - Path relative to the project, or absolute when outside it
 */
export type Place = {
  code: string;
  line: number;
  path: string;
};

/**
 * A location in the shape a language server sends it, a `Location` or a `LocationLink`
 */
type LspLocation = {
  range?: { start: { line: number } };
  targetSelectionRange?: { start: { line: number } };
  targetUri?: string;
  uri?: string;
};

/**
 * Turns the locations a language server answers into lines a reader can use
 *
 * Each location becomes the file's path relative to the project, the line
 * counted from 1 and the line of code itself, so the answer is readable
 * without opening every file. A last `Checked:` line says what was searched.
 *
 * @class Answer
 */
export class Answer {
  private static readonly rangeKeys = new Set(['endCharacter', 'endLine', 'startCharacter', 'startLine']);

  /**
   * Reads the lines of each file once, while one answer is built
   *
   * @private
   * @static
   * @param {Map<string, string[]>} files - Lines already read, by path
   * @param {string} path - File to read
   * @returns {string[]} Lines of the file, or none when it cannot be read
   */
  private static getLines(files: Map<string, string[]>, path: string): string[] {
    let lines = files.get(path);
    if (!lines) {
      try {
        lines = readFileSync(path, 'utf8').split(/\r?\n/);
      } catch {
        lines = [];
      }
      files.set(path, lines);
    }
    return lines;
  }

  /**
   * Gets the message of a request that failed
   *
   * The client answers a failed request with words, either as a string or
   * as a response object, where a language server answers data.
   *
   * @static
   * @param {unknown} result - What the request answered
   * @returns {string | undefined} The message, or undefined when the request answered data
   */
  static getError(result: unknown): string | undefined {
    if (typeof result === 'string') {
      return result;
    }
    if (result && typeof result === 'object' && !Array.isArray(result) && 'content' in result) {
      const content = (result as { content?: { text?: string }[] }).content;
      return content?.[0]?.text ?? 'The language server request failed.';
    }
    return undefined;
  }

  /**
   * Builds the places of a language server answer
   *
   * @static
   * @param {unknown} result - Locations or location links, one or a list
   * @param {string} [root] - Project path the paths are made relative to
   * @returns {Place[]} Places in the order the language server gave them, without duplicates
   */
  static getPlaces(result: unknown, root?: string): Place[] {
    if (result === null || result === undefined) {
      return [];
    }
    const files = new Map<string, string[]>();
    const places: Place[] = [];
    const seen = new Set<string>();
    for (const item of (Array.isArray(result) ? result : [result]) as LspLocation[]) {
      const uri = item.targetUri ?? item.uri ?? '';
      const start = (item.targetSelectionRange ?? item.range)?.start.line ?? 0;
      const file = Uri.toPath(uri);
      const local = root ? relative(root, file) : file;
      const path = local.startsWith('..') || isAbsolute(local) ? file : local;
      const key = `${path}:${start}`;
      if (!seen.has(key)) {
        seen.add(key);
        places.push({ code: (Answer.getLines(files, file)[start] ?? '').trim(), line: start + 1, path });
      }
    }
    return places;
  }

  /**
   * Counts the positions of a language server answer from 1, as every answer of the bridge does
   *
   * The protocol counts lines and characters from 0, and the readable answers
   * and the tool inputs count them from 1. Every `{ line, character }`
   * position and every `startLine`, `endLine`, `startCharacter` and
   * `endCharacter` of a folding range is moved by one, in a copy, so a line read
   * in one answer can be passed as it is to the next tool.
   *
   * @static
   * @param {unknown} value - Answer as the language server sent it
   * @returns {unknown} A copy with its positions counted from 1
   */
  static fromOne(value: unknown): unknown {
    if (Array.isArray(value)) {
      return value.map((item) => Answer.fromOne(item));
    }
    if (!value || typeof value !== 'object') {
      return value;
    }
    const entries = Object.entries(value as Record<string, unknown>);
    const position = typeof (value as { line?: unknown }).line === 'number' && typeof (value as { character?: unknown }).character === 'number';
    return Object.fromEntries(entries.map(([key, inner]) => {
      if (typeof inner === 'number' && (position ? key === 'line' || key === 'character' : Answer.rangeKeys.has(key))) {
        return [key, inner + 1];
      }
      return [key, Answer.fromOne(inner)];
    }));
  }

  /**
   * Gets the word at a position of a file, to name what a hover is about
   *
   * @static
   * @param {string} file - File to read
   * @param {{ character: number; line: number }} position - Position counted from 0
   * @returns {string} The word, or an empty string when there is none or the file cannot be read
   */
  static getWord(file: string, position: { character: number; line: number }): string {
    try {
      const text = readFileSync(file, 'utf8').split(/\r?\n/)[position.line] ?? '';
      const word = [...text.matchAll(/[\p{L}\p{N}_$]+/gu)].find((match) => match.index <= position.character && position.character <= match.index + match[0].length);
      return word?.[0] ?? '';
    } catch {
      return '';
    }
  }

  /**
   * Gets the text of a hover, whatever shape the language server sends it in
   *
   * A hover holds `MarkupContent`, a `MarkedString` or a list of them. A
   * marked string with a language is a code block, kept with its language, so
   * the signature reads as code and the documentation as text.
   *
   * @static
   * @param {unknown} result - Hover answer, or null
   * @returns {string | undefined} Text of the hover, or undefined when there is none or it is not a hover
   */
  static getHoverText(result: unknown): string | undefined {
    if (!result || typeof result !== 'object' || !('contents' in result)) {
      return undefined;
    }
    const part = (item: unknown): string => {
      if (typeof item === 'string') {
        return item;
      }
      if (item && typeof item === 'object' && 'value' in item) {
        const { kind, language, value } = item as { kind?: string; language?: string; value: string };
        return language && !kind ? `\`\`\`${language}\n${value}\n\`\`\`` : value;
      }
      return '';
    };
    const contents = (result as { contents: unknown }).contents;
    const text = (Array.isArray(contents) ? contents.map(part) : [part(contents)]).map((item) => item.trim()).filter(Boolean).join('\n\n');
    return text || undefined;
  }

  /**
   * Tells whether a language server answer is a location or a list of locations
   *
   * @static
   * @param {unknown} result - Language server answer
   * @returns {boolean} True for a location, a list of locations, an empty list or null
   */
  static isLocations(result: unknown): boolean {
    if (result === null || result === undefined) {
      return true;
    }
    const items = Array.isArray(result) ? result : [result];
    return items.every((item) => typeof item === 'object' && item !== null && ('uri' in item || 'targetUri' in item) && ('range' in item || 'targetSelectionRange' in item));
  }

  /**
   * Writes places as lines of text, ending with what was checked
   *
   * @static
   * @param {Place[]} places - Places to write
   * @param {string} checked - What was searched, for the last line
   * @param {string} none - Line written when there is no place
   * @returns {string} One line per place, then the `Checked:` line
   */
  static write(places: Place[], checked: string, none: string): string {
    const files = new Set(places.map((place) => place.path)).size;
    const count = `${places.length} ${places.length === 1 ? 'location' : 'locations'} in ${files} ${files === 1 ? 'file' : 'files'}`;
    const lines = places.length ? places.map((place) => `${place.path}:${place.line}: ${place.code}`) : [none];
    return [...lines, `Checked: ${checked}, ${count}`].join('\n');
  }
}
