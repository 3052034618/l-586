import fs from 'fs';
import path from 'path';

interface TableData {
  [key: string]: any[];
}

class JsonDatabase {
  private dbPath: string;
  private data: TableData;
  private autoInc: Record<string, number>;

  constructor(dbPath: string) {
    this.dbPath = dbPath;
    this.data = {};
    this.autoInc = {};
    this.load();
  }

  private load(): void {
    const dir = path.dirname(this.dbPath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }

    if (fs.existsSync(this.dbPath)) {
      try {
        const content = fs.readFileSync(this.dbPath, 'utf-8');
        const parsed = JSON.parse(content);
        this.data = parsed.tables || {};
        this.autoInc = parsed.autoInc || {};
      } catch (e) {
        console.error('数据库加载失败，使用空数据库', e);
        this.data = {};
        this.autoInc = {};
      }
    }
  }

  save(): void {
    const dir = path.dirname(this.dbPath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    const content = JSON.stringify({
      tables: this.data,
      autoInc: this.autoInc
    }, null, 2);
    fs.writeFileSync(this.dbPath, content, 'utf-8');
  }

  private ensureTable(name: string): void {
    if (!this.data[name]) {
      this.data[name] = [];
    }
  }

  prepare(sql: string): Statement {
    return new Statement(sql, this);
  }

  exec(sql: string): void {
    const statements = sql.split(';').map(s => s.trim()).filter(s => s.length > 0);
    for (const stmt of statements) {
      if (stmt.toUpperCase().startsWith('CREATE TABLE') ||
          stmt.toUpperCase().startsWith('CREATE INDEX') ||
          stmt.toUpperCase().startsWith('CREATE UNIQUE INDEX') ||
          stmt.toUpperCase().startsWith('INSERT OR REPLACE') ||
          stmt.toUpperCase().startsWith('PRAGMA')) {
        continue;
      }
      this.prepare(stmt).run();
    }
  }

  pragma(_val: string): void {
    // no-op
  }

  insert(table: string, row: any): { lastInsertRowid: any; changes: number } {
    this.ensureTable(table);

    if (row.id === undefined || row.id === null) {
      if (!this.autoInc[table]) {
        this.autoInc[table] = this.data[table].length + 1;
      } else {
        this.autoInc[table]++;
      }
      row.id = this.autoInc[table];
    }

    this.data[table].push({ ...row });
    this.save();
    return { lastInsertRowid: row.id, changes: 1 };
  }

  queryAll(table: string, filter?: (row: any) => boolean, orderBy?: { field: string; desc?: boolean }, limit?: number, offset?: number): any[] {
    this.ensureTable(table);
    let rows = [...this.data[table]];

    if (filter) {
      rows = rows.filter(filter);
    }

    if (orderBy) {
      rows.sort((a, b) => {
        const av = a[orderBy.field];
        const bv = b[orderBy.field];
        if (av < bv) return orderBy.desc ? 1 : -1;
        if (av > bv) return orderBy.desc ? -1 : 1;
        return 0;
      });
    }

    if (offset !== undefined) {
      rows = rows.slice(offset);
    }
    if (limit !== undefined) {
      rows = rows.slice(0, limit);
    }

    return rows;
  }

  queryOne(table: string, filter: (row: any) => boolean): any | undefined {
    const rows = this.queryAll(table, filter);
    return rows[0];
  }

  update(table: string, filter: (row: any) => boolean, updates: Record<string, any>): number {
    this.ensureTable(table);
    let count = 0;
    for (let i = 0; i < this.data[table].length; i++) {
      if (filter(this.data[table][i])) {
        this.data[table][i] = { ...this.data[table][i], ...updates };
        count++;
      }
    }
    if (count > 0) this.save();
    return count;
  }

  delete(table: string, filter: (row: any) => boolean): number {
    this.ensureTable(table);
    const originalLen = this.data[table].length;
    this.data[table] = this.data[table].filter(r => !filter(r));
    const deleted = originalLen - this.data[table].length;
    if (deleted > 0) this.save();
    return deleted;
  }

  count(table: string, filter?: (row: any) => boolean): number {
    return this.queryAll(table, filter).length;
  }

  transaction(fn: () => void): () => void {
    return () => {
      fn();
      this.save();
    };
  }

  getTables(): string[] {
    return Object.keys(this.data);
  }
}

class Statement {
  private sql: string;
  private db: JsonDatabase;

  constructor(sql: string, db: JsonDatabase) {
    this.sql = sql.trim();
    this.db = db;
  }

  run(...values: any[]): { lastInsertRowid: any; changes: number } {
    const sql = this.interpolate(values);

    if (sql.toUpperCase().startsWith('INSERT INTO')) {
      return this.handleInsert(sql);
    }
    if (sql.toUpperCase().startsWith('INSERT OR REPLACE INTO')) {
      return this.handleInsertOrReplace(sql);
    }
    if (sql.toUpperCase().startsWith('UPDATE')) {
      return this.handleUpdate(sql);
    }
    if (sql.toUpperCase().startsWith('DELETE')) {
      return this.handleDelete(sql);
    }
    if (sql.toUpperCase().startsWith('CREATE TABLE') ||
        sql.toUpperCase().startsWith('CREATE INDEX') ||
        sql.toUpperCase().startsWith('PRAGMA')) {
      return { lastInsertRowid: 0, changes: 0 };
    }
    return { lastInsertRowid: 0, changes: 0 };
  }

  get(...values: any[]): any {
    const sql = this.interpolate(values);
    const results = this.handleSelect(sql, 1);
    return results[0];
  }

  all(...values: any[]): any[] {
    const sql = this.interpolate(values);
    return this.handleSelect(sql);
  }

  private interpolate(values: any[]): string {
    if (values.length === 0) return this.sql;

    let result = this.sql;
    let idx = 0;

    result = result.replace(/\?/g, () => {
      if (idx >= values.length) return 'NULL';
      const val = values[idx++];
      if (val === null || val === undefined) return 'NULL';
      if (typeof val === 'number' || typeof val === 'boolean') return String(val);
      return `'${String(val).replace(/'/g, "''")}'`;
    });

    return result;
  }

  private getTableName(kw: string, sql: string): string {
    const idx = sql.toUpperCase().indexOf(kw);
    if (idx === -1) return '';
    let rest = sql.substring(idx + kw.length).trim();
    rest = rest.replace(/^["`\[]/, '').replace(/["`\]]/, '');
    const match = rest.match(/^([A-Za-z0-9_]+)/);
    return match ? match[1] : '';
  }

  private handleInsert(sql: string): { lastInsertRowid: any; changes: number } {
    const table = this.getTableName('INSERT INTO ', sql);
    if (!table) return { lastInsertRowid: 0, changes: 0 };

    const colsMatch = sql.match(/\(([^)]+)\)\s*VALUES\s*\(/i);
    const valsStart = sql.indexOf('VALUES') + 'VALUES'.length;
    const valsStr = sql.substring(valsStart).trim().replace(/^\(|\);?\s*$/g, '');

    const columns = colsMatch
      ? colsMatch[1].split(',').map(c => c.trim().replace(/['"`\[\]]/g, ''))
      : [];

    const values = this.parseValuesList(valsStr);
    const row: any = {};

    columns.forEach((col, i) => {
      if (values[i] !== undefined) {
        row[col] = values[i];
      }
    });

    if (sql.toUpperCase().includes('DEFAULT (DATETIME(')) {
      const now = new Date().toISOString();
      if (!row.created_at) row.created_at = now;
      if (!row.updated_at) row.updated_at = now;
    }

    return this.db.insert(table, row);
  }

  private handleInsertOrReplace(sql: string): { lastInsertRowid: any; changes: number } {
    const table = this.getTableName('INSERT OR REPLACE INTO ', sql);
    if (!table) return { lastInsertRowid: 0, changes: 0 };

    const colsMatch = sql.match(/\(([^)]+)\)\s*VALUES\s*\(/i);
    const valsStart = sql.indexOf('VALUES') + 'VALUES'.length;
    const valsStr = sql.substring(valsStart).trim().replace(/^\(|\);?\s*$/g, '');

    const columns = colsMatch
      ? colsMatch[1].split(',').map(c => c.trim().replace(/['"`\[\]]/g, ''))
      : [];

    const values = this.parseValuesList(valsStr);
    const row: any = {};

    columns.forEach((col, i) => {
      if (values[i] !== undefined) {
        row[col] = values[i];
      }
    });

    if (row.id !== undefined) {
      const existing = this.db.queryOne(table, (r) => r.id === row.id);
      if (existing) {
        this.db.update(table, (r) => r.id === row.id, row);
        return { lastInsertRowid: row.id, changes: 1 };
      }
    }

    return this.db.insert(table, row);
  }

  private parseValuesList(str: string): any[] {
    const result: any[] = [];
    let current = '';
    let inString = false;
    let stringChar = '';
    let parenDepth = 0;

    for (let i = 0; i < str.length; i++) {
      const ch = str[i];

      if (inString) {
        if (ch === stringChar && str[i - 1] !== '\\') {
          inString = false;
          result.push(current);
          current = '';
        } else {
          current += ch;
        }
      } else if (ch === "'" || ch === '"') {
        inString = true;
        stringChar = ch;
      } else if (ch === '(') {
        parenDepth++;
        current += ch;
      } else if (ch === ')') {
        parenDepth--;
        current += ch;
      } else if (ch === ',' && parenDepth === 0) {
        if (current.trim() !== '') {
          result.push(this.parseSingleValue(current.trim()));
        }
        current = '';
      } else {
        current += ch;
      }
    }

    if (current.trim() !== '') {
      result.push(this.parseSingleValue(current.trim()));
    }

    return result;
  }

  private parseSingleValue(val: string): any {
    const up = val.toUpperCase();
    if (val === 'NULL' || up === 'NULL') return null;
    if (up === "DATETIME('NOW')" || up === "(DATETIME('NOW'))") return new Date().toISOString();
    if (/^DATETIME\(.*\)$/i.test(val)) return new Date().toISOString();
    if (/^-?\d+$/.test(val)) return parseInt(val, 10);
    if (/^-?\d+\.\d+$/.test(val)) return parseFloat(val);
    if (val === "''" || val === '""') return '';
    if ((val.startsWith("'") && val.endsWith("'")) || (val.startsWith('"') && val.endsWith('"'))) {
      return val.slice(1, -1);
    }
    return val;
  }

  private handleUpdate(sql: string): { lastInsertRowid: any; changes: number } {
    const tableMatch = sql.match(/UPDATE\s+([A-Za-z0-9_]+)/i);
    const setMatch = sql.match(/SET\s+(.+?)\s+WHERE\s+/is);
    const whereMatch = sql.match(/WHERE\s+(.+?);?\s*$/is);

    if (!tableMatch || !setMatch) {
      return { lastInsertRowid: 0, changes: 0 };
    }

    const table = tableMatch[1];
    const setStr = setMatch[1];
    const updates: Record<string, any> = {};

    const setParts = this.splitByTopLevelComma(setStr);
    for (const part of setParts) {
      const eqIdx = part.indexOf('=');
      if (eqIdx > 0) {
        const key = part.substring(0, eqIdx).trim().replace(/['"`\[\]]/g, '');
        let val = part.substring(eqIdx + 1).trim();
        if (val.endsWith(';')) val = val.slice(0, -1).trim();
        updates[key] = this.parseSingleValue(val);
      }
    }

    let filter: ((row: any) => boolean) | undefined;
    if (whereMatch) {
      filter = this.parseWhere(whereMatch[1]);
    }

    const changes = this.db.update(table, filter || (() => true), updates);
    return { lastInsertRowid: 0, changes };
  }

  private handleDelete(sql: string): { lastInsertRowid: any; changes: number } {
    const tableMatch = sql.match(/DELETE\s+FROM\s+([A-Za-z0-9_]+)/i);
    const whereMatch = sql.match(/WHERE\s+(.+?);?\s*$/is);

    if (!tableMatch) return { lastInsertRowid: 0, changes: 0 };

    const table = tableMatch[1];
    let filter: ((row: any) => boolean) | undefined;
    if (whereMatch) {
      filter = this.parseWhere(whereMatch[1]);
    }

    const changes = this.db.delete(table, filter || (() => true));
    return { lastInsertRowid: 0, changes };
  }

  private handleSelect(sql: string, limit?: number): any[] {
    const fromMatch = sql.match(/FROM\s+([A-Za-z0-9_]+(?:\s+[A-Za-z0-9_]+)?)/i);
    if (!fromMatch) return [];

    let table = fromMatch[1].split(/\s+/)[0];

    const whereMatch = sql.match(/WHERE\s+(.+?)(?:\s+ORDER\s+BY|\s+GROUP\s+BY|\s+LIMIT|;?\s*$)/is);
    const orderByMatch = sql.match(/ORDER\s+BY\s+(.+?)(?:\s+LIMIT|;?\s*$)/is);
    const limitMatch = sql.match(/LIMIT\s+(\d+)(?:\s*,\s*(\d+))?/i);
    const joinMatch = sql.match(/LEFT\s+JOIN\s+([A-Za-z0-9_]+(?:\s+[A-Za-z0-9_]+)?)\s+ON\s+(.+?)(?:\s+WHERE|\s+ORDER|\s+LIMIT|;?\s*$)/is);

    let rows = this.db.queryAll(table);

    if (joinMatch) {
      const joinTable = joinMatch[1].split(/\s+/)[0];
      const joinAlias = joinMatch[1].split(/\s+/)[1] || joinTable;
      const onClause = joinMatch[2];

      const leftAlias = fromMatch[1].split(/\s+/)[1] || table;

      const joinRows = this.db.queryAll(joinTable);

      rows = rows.map(leftRow => {
        const aliasLeft: any = {};
        for (const k of Object.keys(leftRow)) {
          aliasLeft[`${leftAlias}.${k}`] = leftRow[k];
          aliasLeft[k] = leftRow[k];
        }

        for (const rightRow of joinRows) {
          const aliasRight: any = {};
          for (const k of Object.keys(rightRow)) {
            aliasRight[`${joinAlias}.${k}`] = rightRow[k];
          }

          const combined = { ...aliasLeft, ...aliasRight };
          if (this.evalOnClause(onClause, combined)) {
            return { ...leftRow, ...rightRow };
          }
        }
        return { ...leftRow };
      });
    }

    if (whereMatch) {
      const filter = this.parseWhere(whereMatch[1]);
      rows = rows.filter(filter);
    }

    let orderBy: { field: string; desc?: boolean } | undefined;
    if (orderByMatch) {
      const orderStr = orderByMatch[1].trim();
      const parts = orderStr.split(',');
      const first = parts[0].trim();
      const tokens = first.split(/\s+/);
      orderBy = {
        field: tokens[0].split('.').pop() || tokens[0],
        desc: tokens[1]?.toUpperCase() === 'DESC'
      };

      if (orderBy) {
        rows.sort((a, b) => {
          let av = a[orderBy!.field];
          let bv = b[orderBy!.field];
          if (av === undefined || av === null) av = '';
          if (bv === undefined || bv === null) bv = '';
          if (typeof av === 'number' && typeof bv === 'number') {
            return orderBy!.desc ? bv - av : av - bv;
          }
          av = String(av);
          bv = String(bv);
          if (av < bv) return orderBy!.desc ? 1 : -1;
          if (av > bv) return orderBy!.desc ? -1 : 1;
          return 0;
        });
      }
    }

    let limitVal: number | undefined;
    let offsetVal: number | undefined;

    if (limitMatch) {
      if (limitMatch[2]) {
        offsetVal = parseInt(limitMatch[1], 10);
        limitVal = parseInt(limitMatch[2], 10);
      } else {
        limitVal = parseInt(limitMatch[1], 10);
      }
    }

    if (limit !== undefined) {
      limitVal = limit;
    }

    const countSelect = /SELECT\s+COUNT\(\*\)\s+AS\s+cnt/i.test(sql) || /SELECT\s+COUNT\(\*\)/i.test(sql);
    if (countSelect) {
      return [{ cnt: rows.length }];
    }

    const aggregateMatch = sql.match(/SELECT\s+([^FROM]+?)\s+FROM/i);
    if (aggregateMatch) {
      const fieldsStr = aggregateMatch[1];
      if (/SUM\(|COALESCE\(|AVG\(/i.test(fieldsStr)) {
        const result: any = {};
        const fieldDefs = this.splitByTopLevelComma(fieldsStr);
        for (const def of fieldDefs) {
          const trimmed = def.trim();
          const asMatch = trimmed.match(/(.+?)\s+AS\s+([A-Za-z0-9_]+)$/i);
          let expr = asMatch ? asMatch[1].trim() : trimmed;
          let alias = asMatch ? asMatch[2] : trimmed;

          const sumMatch = expr.match(/^SUM\(\s*(?:CASE\s+WHEN\s+(.+?)\s+THEN\s+(.+?)\s+ELSE\s+(\d+)\s+END|(.+?))\s*\)$/i);
          const coalesceMatch = expr.match(/^COALESCE\(\s*SUM\(\s*(?:CASE\s+WHEN\s+(.+?)\s+THEN\s+(.+?)\s+ELSE\s+(\d+)\s+END|(.+?))\s*\)\s*,\s*(\d+)\s*\)$/i);

          if (sumMatch) {
            let total = 0;
            if (sumMatch[1]) {
              for (const row of rows) {
                if (this.evalCondition(sumMatch[1], row)) {
                  const thenVal = this.getValueFromExpr(sumMatch[2], row);
                  total += typeof thenVal === 'number' ? thenVal : 0;
                } else {
                  total += parseInt(sumMatch[3] || '0', 10);
                }
              }
            } else {
              for (const row of rows) {
                const v = parseFloat(row[sumMatch[4]] || 0);
                if (!isNaN(v)) total += v;
              }
            }
            result[alias] = total;
          } else if (coalesceMatch) {
            let total = 0;
            if (coalesceMatch[1]) {
              for (const row of rows) {
                if (this.evalCondition(coalesceMatch[1], row)) {
                  const thenVal = this.getValueFromExpr(coalesceMatch[2], row);
                  total += typeof thenVal === 'number' ? thenVal : 0;
                } else {
                  total += parseInt(coalesceMatch[3] || '0', 10);
                }
              }
            } else {
              for (const row of rows) {
                const v = parseFloat(row[coalesceMatch[4]] || 0);
                if (!isNaN(v)) total += v;
              }
            }
            result[alias] = total;
          } else {
            result[alias] = rows.length > 0 ? rows[0][alias] : 0;
          }
        }
        return [result];
      }
    }

    if (offsetVal !== undefined) {
      rows = rows.slice(offsetVal);
    }
    if (limitVal !== undefined) {
      rows = rows.slice(0, limitVal);
    }

    return rows;
  }

  private getValueFromExpr(expr: string, row: any): any {
    const trimmed = expr.trim();
    if (/^\d+\.?\d*$/.test(trimmed)) return parseFloat(trimmed);
    if ((trimmed.startsWith("'") && trimmed.endsWith("'")) || (trimmed.startsWith('"') && trimmed.endsWith('"'))) {
      return trimmed.slice(1, -1);
    }
    const parts = trimmed.split('.');
    if (parts.length === 2) {
      return row[parts[1]];
    }
    return row[trimmed];
  }

  private evalOnClause(clause: string, row: any): boolean {
    return this.evalCondition(clause, row);
  }

  private splitByTopLevelComma(str: string): string[] {
    const parts: string[] = [];
    let depth = 0;
    let current = '';
    let inString = false;
    let stringChar = '';

    for (let i = 0; i < str.length; i++) {
      const ch = str[i];
      if (inString) {
        current += ch;
        if (ch === stringChar) inString = false;
      } else if (ch === "'" || ch === '"') {
        inString = true;
        stringChar = ch;
        current += ch;
      } else if (ch === '(') {
        depth++;
        current += ch;
      } else if (ch === ')') {
        depth--;
        current += ch;
      } else if (ch === ',' && depth === 0) {
        parts.push(current);
        current = '';
      } else {
        current += ch;
      }
    }
    if (current.trim()) parts.push(current);
    return parts;
  }

  private parseWhere(whereStr: string): (row: any) => boolean {
    return (row: any) => this.evalCondition(whereStr, row);
  }

  private evalCondition(cond: string, row: any): boolean {
    const parts = this.splitByAnd(cond);
    for (const part of parts) {
      if (!this.evalSingleCondition(part.trim(), row)) {
        return false;
      }
    }
    return true;
  }

  private splitByAnd(str: string): string[] {
    const results: string[] = [];
    const regex = /\s+AND\s+/gi;
    let lastIdx = 0;
    let match: RegExpExecArray | null;
    let depth = 0;

    for (let i = 0; i < str.length; i++) {
      if (str[i] === '(') depth++;
      else if (str[i] === ')') depth--;
    }

    depth = 0;
    let i = 0;
    while (i < str.length) {
      if (str[i] === '(') depth++;
      else if (str[i] === ')') depth--;

      if (depth === 0 && i + 4 < str.length) {
        const slice = str.substring(i, i + 5);
        if (slice.toUpperCase() === ' AND ' || slice.toUpperCase().startsWith(' AND')) {
          const actualMatch = str.substring(i).match(/^\s+AND\s+/i);
          if (actualMatch) {
            results.push(str.substring(lastIdx, i));
            i += actualMatch[0].length;
            lastIdx = i;
            continue;
          }
        }
      }
      i++;
    }
    results.push(str.substring(lastIdx));
    return results;
  }

  private evalSingleCondition(cond: string, row: any): boolean {
    cond = cond.replace(/^[()]+|[()]+$/g, '').trim();

    if (!cond) return true;

    const orParts = cond.split(/\s+OR\s+/i);
    if (orParts.length > 1) {
      return orParts.some(p => this.evalSingleCondition(p, row));
    }

    const opMatchers: Array<{ re: RegExp; handler: (field: string, val: string) => boolean }> = [
      {
        re: /^(.+?)\s*IS\s+NOT\s+NULL$/i,
        handler: (field) => {
          const v = this.getRowValue(row, field);
          return v !== null && v !== undefined;
        }
      },
      {
        re: /^(.+?)\s*IS\s+NULL$/i,
        handler: (field) => {
          const v = this.getRowValue(row, field);
          return v === null || v === undefined || v === '';
        }
      },
      {
        re: /^(.+?)\s*!=\s*(.+)$/,
        handler: (field, val) => {
          const rowVal = this.getRowValue(row, field);
          const parsed = this.parseSingleValue(val.trim());
          return rowVal != parsed && rowVal !== parsed;
        }
      },
      {
        re: /^(.+?)\s*<>\\s*(.+)$/,
        handler: (field, val) => {
          const rowVal = this.getRowValue(row, field);
          const parsed = this.parseSingleValue(val.trim());
          return rowVal != parsed;
        }
      },
      {
        re: /^(.+?)\s*>=\s*(.+)$/,
        handler: (field, val) => {
          const rowVal = this.getRowValue(row, field);
          const parsed = this.parseSingleValue(val.trim());
          return rowVal >= parsed;
        }
      },
      {
        re: /^(.+?)\s*<=\s*(.+)$/,
        handler: (field, val) => {
          const rowVal = this.getRowValue(row, field);
          const parsed = this.parseSingleValue(val.trim());
          return rowVal <= parsed;
        }
      },
      {
        re: /^(.+?)\s*>\s*(.+)$/,
        handler: (field, val) => {
          const rowVal = this.getRowValue(row, field);
          const parsed = this.parseSingleValue(val.trim());
          return rowVal > parsed;
        }
      },
      {
        re: /^(.+?)\s*<\s*(.+)$/,
        handler: (field, val) => {
          const rowVal = this.getRowValue(row, field);
          const parsed = this.parseSingleValue(val.trim());
          return rowVal < parsed;
        }
      },
      {
        re: /^(.+?)\s*=\s*(.+)$/,
        handler: (field, val) => {
          const rowVal = this.getRowValue(row, field);
          const parsed = this.parseSingleValue(val.trim());
          return rowVal == parsed || rowVal === parsed;
        }
      },
      {
        re: /^(.+?)\s+NOT\s+IN\s*\((.+)\)$/i,
        handler: (field, valList) => {
          const rowVal = this.getRowValue(row, field);
          const vals = this.parseValuesList(valList);
          return !vals.includes(rowVal) && !vals.some(v => String(v) === String(rowVal));
        }
      },
      {
        re: /^(.+?)\s+IN\s*\((.+)\)$/i,
        handler: (field, valList) => {
          const rowVal = this.getRowValue(row, field);
          const vals = this.parseValuesList(valList);
          return vals.includes(rowVal) || vals.some(v => String(v) === String(rowVal));
        }
      },
      {
        re: /^(.+?)\s+NOT\s+LIKE\s+(.+)$/i,
        handler: (field, pattern) => {
          const rowVal = String(this.getRowValue(row, field) || '');
          const p = this.parseSingleValue(pattern.trim()) as string;
          const regex = new RegExp('^' + p.replace(/%/g, '.*').replace(/_/g, '.') + '$', 'i');
          return !regex.test(rowVal);
        }
      },
      {
        re: /^(.+?)\s+LIKE\s+(.+)$/i,
        handler: (field, pattern) => {
          const rowVal = String(this.getRowValue(row, field) || '');
          const p = this.parseSingleValue(pattern.trim()) as string;
          const regex = new RegExp('^' + p.replace(/%/g, '.*').replace(/_/g, '.') + '$', 'i');
          return regex.test(rowVal);
        }
      }
    ];

    for (const matcher of opMatchers) {
      const match = cond.match(matcher.re);
      if (match) {
        return matcher.handler(match[1], match[2]);
      }
    }

    return true;
  }

  private getRowValue(row: any, field: string): any {
    field = field.trim().replace(/['"`\[\]]/g, '');
    if (field.includes('.')) {
      const parts = field.split('.');
      const last = parts[parts.length - 1];
      if (row[last] !== undefined) return row[last];
    }
    return row[field];
  }
}

let dbInstance: JsonDatabase | null = null;

export function initDatabase(): JsonDatabase {
  const dbDir = path.join(process.cwd(), 'data');
  if (!fs.existsSync(dbDir)) {
    fs.mkdirSync(dbDir, { recursive: true });
  }

  const dbPath = path.join(dbDir, 'highway_ops.json');
  dbInstance = new JsonDatabase(dbPath);

  createTables();
  seedInitialData();

  console.log('数据库初始化完成（JSON存储）:', dbPath);
  return dbInstance;
}

export function getDatabase(): JsonDatabase {
  if (!dbInstance) {
    return initDatabase();
  }
  return dbInstance;
}

function createTables(): void {
  if (!dbInstance) return;
  const tables = [
    'highways', 'rescue_units', 'detected_events', 'work_orders',
    'assigned_units', 'control_plans', 'disposal_results', 'review_records',
    'risk_hazards', 'bills', 'settlement_records', 'daily_reports',
    'notifications', 'vms_boards'
  ];
  for (const t of tables) {
    dbInstance.queryAll(t);
  }
  dbInstance.save();
}

function seedInitialData(): void {
  if (!dbInstance) return;

  const highwayCount = dbInstance.count('highways');
  if (highwayCount === 0) {
    const highways = [
      { id: 'H001', name: '京沪高速', code: 'G2', length_km: 1262.0, direction: '双向', region: '华东', start_point: '北京', end_point: '上海', lanes_count: 8 },
      { id: 'H002', name: '京台高速', code: 'G3', length_km: 2030.0, direction: '双向', region: '华东', start_point: '北京', end_point: '台北', lanes_count: 6 },
      { id: 'H003', name: '京港澳高速', code: 'G4', length_km: 2285.0, direction: '双向', region: '华北', start_point: '北京', end_point: '港澳', lanes_count: 8 },
      { id: 'H004', name: '京昆高速', code: 'G5', length_km: 2865.0, direction: '双向', region: '华北', start_point: '北京', end_point: '昆明', lanes_count: 6 },
      { id: 'H005', name: '沈海高速', code: 'G15', length_km: 3710.0, direction: '双向', region: '沿海', start_point: '沈阳', end_point: '海口', lanes_count: 8 }
    ];
    for (const h of highways) {
      dbInstance.insert('highways', { ...h, created_at: new Date().toISOString(), updated_at: new Date().toISOString() });
    }
    console.log('已初始化5条高速公路数据');
  }

  const unitCount = dbInstance.count('rescue_units');
  if (unitCount === 0) {
    const units = [
      { id: 'RU001', name: '京沪高速K100清障队', type: 'tow_truck', highway_id: 'H001', base_mileage: 100, latitude: 39.9042, longitude: 116.4074, available_vehicles: 3, total_vehicles: 5, contact_person: '张队长', contact_phone: '13800138001', avg_response_time: 12, service_radius_km: 60 },
      { id: 'RU002', name: '京沪高速K300清障队', type: 'tow_truck', highway_id: 'H001', base_mileage: 300, latitude: 38.5000, longitude: 117.2000, available_vehicles: 2, total_vehicles: 4, contact_person: '李队长', contact_phone: '13800138002', avg_response_time: 10, service_radius_km: 50 },
      { id: 'RU003', name: '华东高速急救中心', type: 'ambulance', highway_id: 'H001', base_mileage: 200, latitude: 39.0000, longitude: 117.0000, available_vehicles: 4, total_vehicles: 6, contact_person: '王主任', contact_phone: '13800138003', avg_response_time: 8, service_radius_km: 80 },
      { id: 'RU004', name: '京台高速消防中队', type: 'fire_truck', highway_id: 'H002', base_mileage: 150, latitude: 39.5000, longitude: 116.8000, available_vehicles: 3, total_vehicles: 5, contact_person: '赵队长', contact_phone: '13800138004', avg_response_time: 15, service_radius_km: 70 },
      { id: 'RU005', name: '京港澳路政巡查队', type: 'patrol_car', highway_id: 'H003', base_mileage: 250, latitude: 38.0000, longitude: 115.5000, available_vehicles: 5, total_vehicles: 8, contact_person: '刘队长', contact_phone: '13800138005', avg_response_time: 5, service_radius_km: 100 },
      { id: 'RU006', name: '京沪高速K500救援队', type: 'tow_truck', highway_id: 'H001', base_mileage: 500, latitude: 37.0000, longitude: 118.5000, available_vehicles: 3, total_vehicles: 5, contact_person: '陈队长', contact_phone: '13800138006', avg_response_time: 11, service_radius_km: 55 },
      { id: 'RU007', name: '沈海高速急救站', type: 'ambulance', highway_id: 'H005', base_mileage: 350, latitude: 36.5000, longitude: 119.0000, available_vehicles: 3, total_vehicles: 5, contact_person: '孙主任', contact_phone: '13800138007', avg_response_time: 9, service_radius_km: 75 },
      { id: 'RU008', name: '京昆高速消防大队', type: 'fire_truck', highway_id: 'H004', base_mileage: 180, latitude: 39.2000, longitude: 116.0000, available_vehicles: 2, total_vehicles: 4, contact_person: '周队长', contact_phone: '13800138008', avg_response_time: 14, service_radius_km: 65 }
    ];
    for (const u of units) {
      dbInstance.insert('rescue_units', { ...u, created_at: new Date().toISOString(), updated_at: new Date().toISOString() });
    }
    console.log('已初始化8个救援单位数据');
  }

  const vmsCount = dbInstance.count('vms_boards');
  if (vmsCount === 0) {
    const vmsBoards = [
      { id: 'VMS001', highway_id: 'H001', direction: '上行', mileage: 50, latitude: 39.8, longitude: 116.5, board_type: 'LED全彩', status: 'online' },
      { id: 'VMS002', highway_id: 'H001', direction: '上行', mileage: 150, latitude: 39.2, longitude: 116.8, board_type: 'LED全彩', status: 'online' },
      { id: 'VMS003', highway_id: 'H001', direction: '上行', mileage: 250, latitude: 38.8, longitude: 117.1, board_type: 'LED全彩', status: 'online' },
      { id: 'VMS004', highway_id: 'H001', direction: '上行', mileage: 350, latitude: 38.2, longitude: 117.5, board_type: 'LED全彩', status: 'online' },
      { id: 'VMS005', highway_id: 'H001', direction: '下行', mileage: 50, latitude: 39.8, longitude: 116.5, board_type: 'LED全彩', status: 'online' },
      { id: 'VMS006', highway_id: 'H001', direction: '下行', mileage: 150, latitude: 39.2, longitude: 116.8, board_type: 'LED全彩', status: 'online' },
      { id: 'VMS007', highway_id: 'H002', direction: '上行', mileage: 100, latitude: 39.6, longitude: 116.6, board_type: 'LED文字', status: 'online' },
      { id: 'VMS008', highway_id: 'H003', direction: '上行', mileage: 200, latitude: 38.5, longitude: 115.8, board_type: 'LED全彩', status: 'online' }
    ];
    for (const v of vmsBoards) {
      dbInstance.insert('vms_boards', v);
    }
    console.log('已初始化8个情报板数据');
  }
}

export { JsonDatabase, dbInstance as database };
