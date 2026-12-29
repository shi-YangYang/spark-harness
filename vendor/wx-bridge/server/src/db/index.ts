import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { MIGRATIONS } from './migrations.js';

export type Db = DatabaseSync;

export function migrate(db: Db): void {
  const row = db.prepare('PRAGMA user_version').get() as { user_version: number } | undefined;
  let version = row?.user_version ?? 0;
  if (version > MIGRATIONS.length) {
    throw new Error(`Database schema version ${version} is newer than this build supports (${MIGRATIONS.length})`);
  }
  while (version < MIGRATIONS.length) {
    const sql = MIGRATIONS[version];
    // v21（下标 20）重建 accounts 表以更新适配器 CHECK 约束；SQLite 需要在事务外临时关闭外键，
    // 防止 DROP TABLE accounts 触发子表 ON DELETE CASCADE。完成后在 finally 恢复原状态。
    const rebuildAccounts = version === 20;
    const fkRow = rebuildAccounts
      ? db.prepare('PRAGMA foreign_keys').get() as { foreign_keys?: number } | undefined
      : undefined;
    if (rebuildAccounts) db.exec('PRAGMA foreign_keys = OFF');
    try {
      db.exec('BEGIN IMMEDIATE');
      try {
        db.exec(sql);
        db.exec(`PRAGMA user_version = ${version + 1}`);
        db.exec('COMMIT');
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    } finally {
      if (rebuildAccounts) db.exec(`PRAGMA foreign_keys = ${fkRow?.foreign_keys ? 'ON' : 'OFF'}`);
    }
    version += 1;
  }
}

export function openDatabase(file: string): Db {
  if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL');
  db.exec('PRAGMA foreign_keys = ON');
  db.exec('PRAGMA busy_timeout = 5000');
  migrate(db);
  return db;
}
