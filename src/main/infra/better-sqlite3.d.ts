declare module 'better-sqlite3' {
  type Value = string | number | bigint | Uint8Array | null;
  interface Statement<Row> {
    get(...parameters: Value[]): Row | undefined;
    all(...parameters: Value[]): Row[];
    run(...parameters: Value[]): { changes: number; lastInsertRowid: number | bigint };
  }
  export default class Database {
    readonly open: boolean;
    constructor(filename: string);
    close(): void;
    exec(sql: string): this;
    loadExtension(filename: string): this;
    pragma(source: string, options?: { simple: boolean }): unknown;
    prepare<Row = Record<string, Value>>(sql: string): Statement<Row>;
    transaction<T>(operation: () => T): { (): T; immediate(): T };
  }
}
