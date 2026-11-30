const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

function createStore(directory) {
  fs.mkdirSync(directory, { recursive: true });
  const database = new DatabaseSync(path.join(directory, 'lists.sqlite'));
  database.exec('PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL;');
  database.exec(`
    CREATE TABLE IF NOT EXISTS lists (
      id TEXT PRIMARY KEY,
      redeem_id TEXT UNIQUE,
      data TEXT NOT NULL CHECK(json_valid(data))
    );
    CREATE TABLE IF NOT EXISTS migrations (name TEXT PRIMARY KEY);
  `);

  function transaction(callback) {
    database.exec('BEGIN IMMEDIATE');
    try {
      const result = callback();
      database.exec('COMMIT');
      return result;
    } catch (error) {
      database.exec('ROLLBACK');
      throw error;
    }
  }

  const insert = database.prepare('INSERT INTO lists (id, redeem_id, data) VALUES (?, ?, ?)');
  try {
    transaction(() => {
      if (database.prepare('SELECT name FROM migrations WHERE name = ?').get('legacy-json')) return;
      const legacyPath = path.join(directory, 'lists.json');
      if (fs.existsSync(legacyPath)) {
        const lists = JSON.parse(fs.readFileSync(legacyPath, 'utf8'));
        if (!Array.isArray(lists)) throw new Error('Legacy lists.json must contain an array.');
        for (const list of lists) {
          if (!list || typeof list.id !== 'string' || typeof list.managementKey !== 'string' || !Array.isArray(list.coupons)) {
            throw new Error('Invalid list in legacy lists.json. Migration cancelled; source file is unchanged.');
          }
          insert.run(list.id, list.redeemId || null, JSON.stringify(list));
        }
      }
      database.prepare('INSERT INTO migrations (name) VALUES (?)').run('legacy-json');
    });
  } catch (error) {
    database.close();
    throw error;
  }

  const lookup = database.prepare('SELECT data FROM lists WHERE id = ? OR redeem_id = ?');
  return {
    transaction,
    get(id) {
      const row = lookup.get(id, id);
      return row ? JSON.parse(row.data) : undefined;
    },
    insert(list) {
      insert.run(list.id, list.redeemId || null, JSON.stringify(list));
    },
    save(list) {
      const result = database.prepare('UPDATE lists SET data = ? WHERE id = ?').run(JSON.stringify(list), list.id);
      if (result.changes !== 1) throw new Error('Cannot save a list that no longer exists.');
    },
    delete(id) {
      database.prepare('DELETE FROM lists WHERE id = ?').run(id);
    },
    close() {
      database.close();
    }
  };
}

module.exports = { createStore };
