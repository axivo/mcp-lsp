/**
 * Settings File for the Database Connection
 *
 * @module server/settings
 * @author AXIVO
 * @license BSD-3-Clause
 */

import { existsSync, readFileSync } from 'node:fs';
import { homedir, hostname } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';

/**
 * The computer this server runs on, as the database knows it
 *
 * @property {string} name - Name of the computer, the host name unless set
 */
export type ComputerSettings = {
  name: string;
};

/**
 * Connection to the database that holds the languages and projects
 *
 * @property {string} host - Host name of the database
 * @property {string} name - Database name
 * @property {string} password - Password of the login
 * @property {number} port - Port of the database
 * @property {string} schema - Schema of mcp-lsp, `lsp` unless set
 * @property {string} user - Login name
 */
export type DatabaseSettings = {
  host: string;
  name: string;
  password: string;
  port: number;
  schema: string;
  user: string;
};

/**
 * Everything the settings file holds, with defaults filled in
 */
type Values = {
  computer: ComputerSettings;
  database: DatabaseSettings;
};

/**
 * Reads the small local file that says where the database is
 *
 * The file is `~/.claude/lsp/config.json`, or the path in `LSP_CONFIG_PATH`.
 * Everything else, the languages and projects, lives in the database. The
 * defaults point at a local Supabase, like mcp-slack's settings.
 *
 * @class Settings
 */
export class Settings {
  private values: Values;
  private static readonly computerSchema = z.strictObject({
    name: z.string().min(1).max(80).optional()
  });
  private static readonly databaseSchema = z.strictObject({
    host: z.string().min(1).default('127.0.0.1'),
    name: z.string().min(1).default('postgres'),
    password: z.string().default('postgres'),
    port: z.number().int().positive().default(54322),
    schema: z.string().regex(/^[a-z_][a-z0-9_]*$/, 'a lowercase name with letters, digits and underscores').default('lsp'),
    user: z.string().min(1).default('postgres')
  });
  private static readonly fileSchema = z.strictObject({
    computer: Settings.computerSchema.optional(),
    database: Settings.databaseSchema.optional()
  });

  /**
   * Keeps settings that were already checked
   *
   * @private
   * @param {Values} values - Checked settings
   */
  private constructor(values: Values) {
    this.values = values;
  }

  /**
   * Finds the settings file
   *
   * @private
   * @static
   * @param {string} [path] - Path given in the environment
   * @returns {string | undefined} Path of the file, or undefined when there is none
   * @throws {Error} When a given path does not exist
   */
  private static getPath(path?: string): string | undefined {
    const given = path?.trim();
    const found = given ? (given.startsWith('~/') ? join(homedir(), given.slice(2)) : given) : join(homedir(), '.claude', 'lsp', 'config.json');
    if (given && !existsSync(found)) {
      throw new Error(`Settings file '${found}' of LSP_CONFIG_PATH does not exist`);
    }
    return existsSync(found) ? found : undefined;
  }

  /**
   * Gets the computer this server runs on
   *
   * @returns {ComputerSettings} Computer settings
   */
  getComputer(): ComputerSettings {
    return this.values.computer;
  }

  /**
   * Gets the database connection
   *
   * @returns {DatabaseSettings} Database settings
   */
  getDatabase(): DatabaseSettings {
    return this.values.database;
  }

  /**
   * Loads the settings file, when there is one
   *
   * `LSP_COMPUTER` names the computer when the host name is not stable.
   *
   * @static
   * @param {string} [path] - Path of the file, `LSP_CONFIG_PATH`
   * @param {string} [computer] - Name of the computer, `LSP_COMPUTER`
   * @returns {Settings | undefined} Settings, or undefined when no file exists
   * @throws {Error} When the file is not valid
   */
  static load(path?: string, computer?: string): Settings | undefined {
    const file = Settings.getPath(path);
    if (!file) {
      return undefined;
    }
    let raw: unknown;
    try {
      raw = JSON.parse(readFileSync(file, 'utf8'));
    } catch (error) {
      throw new Error(`Settings file '${file}' is not valid JSON: ${error instanceof Error ? error.message : error}`);
    }
    return Settings.validate(raw, computer);
  }

  /**
   * Checks settings and fills in the defaults
   *
   * @static
   * @param {unknown} raw - Settings as read
   * @param {string} [computer] - Name of the computer, it wins over the file
   * @returns {Settings} Checked settings
   * @throws {Error} When a setting is not valid
   */
  static validate(raw: unknown, computer?: string): Settings {
    const parsed = Settings.fileSchema.safeParse(raw);
    if (!parsed.success) {
      const issues = parsed.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`).join(', ');
      throw new Error(`Invalid mcp-lsp settings: ${issues}`);
    }
    return new Settings({
      computer: { name: computer?.trim() || parsed.data.computer?.name || hostname() },
      database: Settings.databaseSchema.parse(parsed.data.database ?? {})
    });
  }
}
