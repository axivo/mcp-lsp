/**
 * Skills Served From The Database
 *
 * @module server/skill
 * @author AXIVO
 * @license BSD-3-Clause
 */

/**
 * One skill, as the `skill` table holds it
 *
 * @property {string} body - Markdown of its `SKILL.md`, without frontmatter
 * @property {string} description - When to use it, one line in the frontmatter
 * @property {string} name - Skill name, its folder
 */
export type SkillRow = {
  body: string;
  description: string;
  name: string;
};

/**
 * Builds the files of the skills the server serves, the way mcp-slack builds its own
 *
 * Stateless static methods, no instance required.
 *
 * @class Skill
 */
export class Skill {
  /**
   * Builds the skill files from their rows
   *
   * Each row becomes one `SKILL.md` with the frontmatter a host reads, the
   * name and the description, in front of the body. A description is one
   * quoted line in the frontmatter, so its line breaks become spaces and a
   * colon in it can't end the value. A row with no
   * description is left out, a host cannot list a skill without one.
   *
   * @static
   * @param {SkillRow[]} rows - Rows of the `skill` table
   * @returns {Record<string, string>} Skill files, each key a path like `code-graph/SKILL.md`
   */
  static getFiles(rows: SkillRow[]): Record<string, string> {
    const files = rows
      .filter((row) => row.description.trim())
      .map((row) => [
        `${row.name}/SKILL.md`,
        ['---', `name: ${row.name}`, `description: ${JSON.stringify(row.description.trim().replace(/\s*\n\s*/g, ' '))}`, '---', '', row.body.trimEnd(), ''].join('\n')
      ]);
    return Object.fromEntries(files);
  }
}
