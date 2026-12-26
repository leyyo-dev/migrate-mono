/**
 * Splits the text of a SQL file into its statements, since `execute` runs one statement at a time.
 * A statement ends at a `;` outside quotes (`'...'`, `"..."`, `` `...` ``, `[...]`), comments
 * (`--`, `/* *\/`), PostgreSQL's dollar quotes (`$$...$$`, `$body$...$body$`) and `BEGIN ... END`
 * or `CASE ... END` blocks (a trigger body of SQLite or MySQL, `BEGIN ATOMIC` of PostgreSQL, a
 * T-SQL block); its last `;` is dropped. A line holding only `GO` ends a statement too (SQL
 * Server's batch separator). On Oracle a PL/SQL unit (`DECLARE`, `BEGIN`, `CREATE [OR REPLACE]
 * PROCEDURE | FUNCTION | PACKAGE | TRIGGER | TYPE`) ends at a line holding only `/`, as in
 * SQL*Plus, and keeps its `END;`.
 *
 * On Firebird a PSQL module (`EXECUTE BLOCK`, `CREATE [OR ALTER] | RECREATE | ALTER  PROCEDURE |
 * FUNCTION | TRIGGER | PACKAGE [BODY]`) keeps the `;` of its declarations after `AS` and ends at the
 * `;` right after the `END` of its body; an `END` there is never `END IF` or the like. isql's
 * `SET TERM <new> <old>` is read too: it is not sent, and while a terminator other than `;` is set a
 * statement ends at that terminator only.
 *
 * On MySQL, TiDB, Spanner and on the columnar databases whose strings take backslash escapes (ClickHouse,
 * BigQuery, Databricks) a quote after a backslash belongs to the string.
 *
 * Limits: MySQL's `DELIMITER` is not read; Oracle's and Firebird's q-strings (`q'{...}'`) are
 * read as plain quotes; BigQuery's triple-quoted strings (`'''...'''`) are read
 * as single quotes; a block whose own words open or close blocks in other ways (`END` as a bare
 * column name, `IF ... END IF` outside `BEGIN`) may be split wrongly. Such a step is written in
 * code instead (`migrations.define`), where each statement is one `execute`.
 */
export interface SqlSplitter {
  /**
   * The statements of `text`, trimmed, without empty ones and without their last `;`; `tech` is
   * the database (`postgres`, `oracle`, `mssql`, `mysql`, `clickhouse`, ...), for its quotes and
   * separators.
   */
  split(text: string, tech: string): string[];
  /**
   * `statement` with what may hold a value written in it taken out, for a log line: every string
   * literal becomes `'***'`, the body of a dollar quote `$tag$***$tag$` and every comment empty
   * (`--`, `/**\/`). Identifiers stay (`"orders"`, `` `orders` ``, `[orders]`), so the statement
   * can still be recognized; on the databases that read `"..."` as a string (MySQL, TiDB,
   * BigQuery, Databricks) it is masked too. A migration may hold a password or a personal value
   * in a literal (`CREATE USER ... PASSWORD '...'`), and a log line leaves the service.
   */
  mask(statement: string, tech: string): string;
}

const PLSQL_UNIT =
  /^(declare|begin|create\s+(or\s+replace\s+)?((editionable|noneditionable)\s+)?(procedure|function|package|trigger|type))\b/i;
const NOT_A_BLOCK = new Set(['transaction', 'tran', 'work', 'deferred', 'immediate', 'exclusive']);
const KEEPS_BLOCK = new Set(['if', 'loop', 'while', 'repeat', 'for']);
const PSQL_MODULE =
  /^(execute\s+block|(create(\s+or\s+alter)?|recreate|alter)\s+(procedure|function|trigger|package(\s+body)?))\b/i;

/** The databases whose strings take backslash escapes. */
/** The databases that read `"..."` as a string, not an identifier (by default). */
const DOUBLE_QUOTED_STRING_TECHS = new Set(['mysql', 'tidb', 'bigquery', 'databricks']);

const BACKSLASH_TECHS = new Set([
  'mysql',
  'tidb',
  'clickhouse',
  'bigquery',
  'databricks',
  'spanner',
]);

class SqlSplitterImpl implements SqlSplitter {
  split(text: string, tech: string): string[] {
    const statements: string[] = [];
    const isOracle = tech === 'oracle';
    const isFirebird = tech === 'firebird';
    let start = 0;
    let depth = 0;
    let index = 0;
    // Firebird: the terminator of `SET TERM`, whether the statement passed an `AS` outside blocks,
    // the openers of the blocks and where the last `BEGIN ... END` at the top ended.
    let terminator = ';';
    let isAfterAs = false;
    const openers: string[] = [];
    let bodyEnd = -1;
    const restart = (at: number): void => {
      start = at;
      depth = 0;
      isAfterAs = false;
      openers.length = 0;
      bodyEnd = -1;
    };
    const push = (end: number, dropSemicolon: boolean): void => {
      let statement = text.slice(start, end).trim();
      if (dropSemicolon && statement.endsWith(';')) {
        statement = statement.slice(0, -1).trimEnd();
      }
      if (this._hasCode(statement)) {
        statements.push(statement);
      }
    };
    while (index < text.length) {
      const char = text[index] ?? '';
      const next = text[index + 1] ?? '';
      // A line of its own: `GO` (SQL Server) or `/` (Oracle) ends the statement.
      if (this._isLineStart(text, index)) {
        const line = this._lineAt(text, index);
        const word = line.trim();
        if ((tech === 'mssql' && /^go$/i.test(word)) || (isOracle && word === '/')) {
          push(index, !this._isPlsql(text.slice(start, index)));
          index += line.length;
          start = index;
          depth = 0;
          continue;
        }
      }
      if (isFirebird && !this._hasCode(text.slice(start, index))) {
        // `SET TERM ^ ;` (or `^;`): an isql command ending at the current terminator, not sent.
        const term = new RegExp(
          `^set\\s+term\\s+(\\S+?)\\s*${this._escaped(terminator)}`,
          'i',
        ).exec(text.slice(index));
        if (term?.[1] !== undefined) {
          terminator = term[1];
          index += term[0].length;
          restart(index);
          continue;
        }
      }
      if (terminator !== ';' && text.startsWith(terminator, index)) {
        push(index, false);
        index += terminator.length;
        restart(index);
        continue;
      }
      if (char === '-' && next === '-') {
        index = this._skipTo(text, index, '\n');
        continue;
      }
      if (char === '/' && next === '*') {
        index = this._skipTo(text, index + 2, '*/');
        continue;
      }
      if (char === "'" || char === '"' || char === '`') {
        index = this._skipQuoted(text, index, char, BACKSLASH_TECHS.has(tech));
        continue;
      }
      if (char === '[' && tech === 'mssql') {
        index = this._skipQuoted(text, index, ']', false);
        continue;
      }
      if (char === '$' && !isOracle && !isFirebird) {
        const tag = /^\$([A-Za-z_][A-Za-z0-9_]*)?\$/.exec(text.slice(index));
        if (tag !== null && !/[A-Za-z0-9_]/.test(text[index - 1] ?? ' ')) {
          index = this._skipTo(text, index + tag[0].length, tag[0]);
          continue;
        }
      }
      if (/[A-Za-z_]/.test(char) && !/[A-Za-z0-9_$#]/.test(text[index - 1] ?? ' ')) {
        const word = /^[A-Za-z_][A-Za-z0-9_$#]*/.exec(text.slice(index))?.[0] ?? char;
        const lower = word.toLowerCase();
        const after = this._depthAfter(lower, depth, text, index + word.length, isFirebird);
        if (after > depth) {
          openers.push(lower);
        } else if (after < depth && openers.pop() === 'begin' && after === 0) {
          bodyEnd = index + word.length;
        }
        if (lower === 'as' && depth === 0) {
          isAfterAs = true;
        }
        depth = after;
        index += word.length;
        continue;
      }
      if (
        char === ';' &&
        terminator === ';' &&
        depth === 0 &&
        !(isOracle && this._isPlsql(text.slice(start, index))) &&
        !(isFirebird && this._isInPsqlHead(text, start, index, isAfterAs, bodyEnd))
      ) {
        push(index + 1, true);
        restart(index + 1);
      }
      index += 1;
    }
    push(text.length, terminator === ';' && !(isOracle && this._isPlsql(text.slice(start))));
    return statements;
  }

  /** The block depth after a word: `BEGIN` and `CASE` open a block, `END` closes one. */
  mask(statement: string, tech: string): string {
    const isBackslash = BACKSLASH_TECHS.has(tech);
    const isDollar = tech !== 'oracle' && tech !== 'firebird';
    const parts: string[] = [];
    let index = 0;
    let from = 0;
    const replace = (end: number, text: string): void => {
      parts.push(statement.slice(from, index), text);
      index = end;
      from = end;
    };
    while (index < statement.length) {
      const char = statement[index] ?? '';
      const next = statement[index + 1] ?? '';
      if (char === '-' && next === '-') {
        const end = statement.indexOf('\n', index);
        replace(end < 0 ? statement.length : end, '--');
        continue;
      }
      if (char === '/' && next === '*') {
        replace(this._skipTo(statement, index + 2, '*/'), '/**/');
        continue;
      }
      if (char === "'" || (char === '"' && DOUBLE_QUOTED_STRING_TECHS.has(tech))) {
        replace(this._skipQuoted(statement, index, char, isBackslash), `${char}***${char}`);
        continue;
      }
      if (char === '"' || char === '`') {
        index = this._skipQuoted(statement, index, char, isBackslash);
        continue;
      }
      if (char === '[' && tech === 'mssql') {
        index = this._skipQuoted(statement, index, ']', false);
        continue;
      }
      if (char === '$' && isDollar) {
        const tag = /^\$([A-Za-z_][A-Za-z0-9_]*)?\$/.exec(statement.slice(index));
        if (tag !== null && !/[A-Za-z0-9_]/.test(statement[index - 1] ?? ' ')) {
          replace(this._skipTo(statement, index + tag[0].length, tag[0]), `${tag[0]}***${tag[0]}`);
          continue;
        }
      }
      index += 1;
    }
    parts.push(statement.slice(from));
    return parts.join('');
  }

  private _depthAfter(
    word: string,
    depth: number,
    text: string,
    after: number,
    isFirebird: boolean,
  ): number {
    const following = /^\s*([A-Za-z_]+|;|$)/.exec(text.slice(after))?.[1]?.toLowerCase() ?? '';
    if (word === 'begin') {
      // `BEGIN;`, `BEGIN TRANSACTION` and the like start a transaction, not a block.
      return following === ';' || following === '' || NOT_A_BLOCK.has(following)
        ? depth
        : depth + 1;
    }
    if (word === 'case') {
      return depth + 1;
    }
    // PSQL has no `END IF` or `END LOOP`: the `IF` after an `END` starts the next statement.
    if (word === 'end' && depth > 0 && (isFirebird || !KEEPS_BLOCK.has(following))) {
      return depth - 1;
    }
    return depth;
  }

  /** Whether a statement is a PL/SQL unit, which only a `/` line ends. */
  private _isPlsql(statement: string): boolean {
    return PLSQL_UNIT.test(this._withoutLeadingComments(statement));
  }

  /**
   * Whether a `;` at `index` is inside a Firebird PSQL module: after its `AS` (a declaration) and
   * not right after the `END` of its body.
   */
  private _isInPsqlHead(
    text: string,
    start: number,
    index: number,
    isAfterAs: boolean,
    bodyEnd: number,
  ): boolean {
    if (!isAfterAs || !PSQL_MODULE.test(this._withoutLeadingComments(text.slice(start, index)))) {
      return false;
    }
    return bodyEnd < 0 || this._hasCode(text.slice(bodyEnd, index));
  }

  /** `text` as a regular expression that matches it literally. */
  private _escaped(text: string): string {
    return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  /** Whether a statement has more than comments and blanks. */
  private _hasCode(statement: string): boolean {
    return this._withoutLeadingComments(statement) !== '';
  }

  private _withoutLeadingComments(statement: string): string {
    let rest = statement.trimStart();
    for (;;) {
      if (rest.startsWith('--')) {
        const end = rest.indexOf('\n');
        rest = end < 0 ? '' : rest.slice(end + 1).trimStart();
      } else if (rest.startsWith('/*')) {
        const end = rest.indexOf('*/');
        rest = end < 0 ? '' : rest.slice(end + 2).trimStart();
      } else {
        return rest;
      }
    }
  }

  private _isLineStart(text: string, index: number): boolean {
    return index === 0 || text[index - 1] === '\n';
  }

  /** The line at `index`, with its line end. */
  private _lineAt(text: string, index: number): string {
    const end = text.indexOf('\n', index);
    return end < 0 ? text.slice(index) : text.slice(index, end + 1);
  }

  /** The index after `end`, searched from `from`; the end of the text when it is missing. */
  private _skipTo(text: string, from: number, end: string): number {
    const found = text.indexOf(end, from);
    return found < 0 ? text.length : found + end.length;
  }

  /**
   * The index after a quoted text; a doubled closing quote is part of it, and on MySQL a quote
   * after a backslash too.
   */
  private _skipQuoted(text: string, index: number, quote: string, isBackslash: boolean): number {
    let at = index + 1;
    while (at < text.length) {
      if (text[at] === quote) {
        if (text[at + 1] === quote) {
          at += 2;
          continue;
        }
        return at + 1;
      }
      if (isBackslash && text[at] === '\\') {
        at += 2;
        continue;
      }
      at += 1;
    }
    return text.length;
  }
}

/** The statements of a SQL file, for the areas whose files are SQL (sql, columnar). */
export const sqlSplitter: SqlSplitter = new SqlSplitterImpl();
