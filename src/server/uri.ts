/**
 * File URI Conversion
 *
 * @module server/uri
 * @author AXIVO
 * @license BSD-3-Clause
 */

import { isAbsolute, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

/**
 * Converts between file paths and the `file:` URIs a language server speaks
 *
 * Both directions go through Node.js URL handling, so a space, a `#`, a `%`
 * or any other character a URI reserves survives the round trip.
 *
 * @class Uri
 */
export class Uri {
  /**
   * Builds the `file:` URI of a path
   *
   * A relative path is taken from the working directory.
   *
   * @param {string} path - File or directory path
   * @returns {string} Encoded `file:` URI
   */
  static fromPath(path: string): string {
    return pathToFileURL(isAbsolute(path) ? path : resolve(path)).toString();
  }

  /**
   * Turns a `file:` URI back into a path
   *
   * A URI with another scheme is returned as it is, since it names no file.
   *
   * @param {string} uri - URI a language server sent
   * @returns {string} Decoded file path, or the URI itself when it is not a `file:` URI
   */
  static toPath(uri: string): string {
    return uri.startsWith('file:') ? fileURLToPath(uri) : uri;
  }
}
