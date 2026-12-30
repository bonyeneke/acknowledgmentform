import mysql from 'mysql2/promise';
import {randomUUID} from 'node:crypto';
import {Conflict} from './storage.js';

const chunkSize = 512 * 1024;

export async function mysqlStorage(env) {
  if (!['DB_HOST', 'DB_NAME', 'DB_USER', 'DB_PASSWORD'].every((name) => env[name])) throw new Error('The GoDaddy MySQL database is not configured.');
  const pool = mysql.createPool({
    host: env.DB_HOST, port: Number(env.DB_PORT || 3306), user: env.DB_USER,
    password: env.DB_PASSWORD, database: env.DB_NAME, connectionLimit: 5, connectTimeout: 10000
  });
  try {
    await pool.query('CREATE TABLE IF NOT EXISTS ack_records (record_key VARCHAR(200) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY, revision CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL) ENGINE=InnoDB');
    await pool.query('CREATE TABLE IF NOT EXISTS ack_record_chunks (record_key VARCHAR(200) CHARACTER SET ascii COLLATE ascii_bin NOT NULL, chunk_index INT UNSIGNED NOT NULL, payload MEDIUMBLOB NOT NULL, PRIMARY KEY (record_key, chunk_index), FOREIGN KEY (record_key) REFERENCES ack_records(record_key) ON DELETE CASCADE) ENGINE=InnoDB');
  } catch (error) {
    await pool.end();
    throw error;
  }

  return {
    async read(key) {
      const [rows] = await pool.execute(
        'SELECT r.revision, c.payload FROM ack_records r LEFT JOIN ack_record_chunks c ON c.record_key = r.record_key WHERE r.record_key = ? ORDER BY c.chunk_index', [key]);
      if (!rows.length) return null;
      return {revision: rows[0].revision, bytes: Buffer.concat(rows.map((row) => row.payload).filter(Boolean))};
    },
    async write(key, bytes, revision, cleanup) {
      const connection = await pool.getConnection();
      const next = randomUUID();
      try {
        await connection.beginTransaction();
        if (revision) {
          const [result] = await connection.execute(
            'UPDATE ack_records SET revision = ? WHERE record_key = ? AND revision = ?', [next, key, revision]);
          if (result.affectedRows !== 1) throw new Conflict('The record changed. Reload and try again.');
          await connection.execute('DELETE FROM ack_record_chunks WHERE record_key = ?', [key]);
        } else {
          await connection.execute('INSERT INTO ack_records(record_key, revision) VALUES (?, ?)', [key, next]);
        }
        for (let offset = 0, index = 0; offset < bytes.length; offset += chunkSize, index += 1) {
          await connection.execute('INSERT INTO ack_record_chunks(record_key, chunk_index, payload) VALUES (?, ?, ?)',
            [key, index, bytes.subarray(offset, offset + chunkSize)]);
        }
        if(cleanup&&key==='state.json'){
          for(const record of cleanup.keys)await connection.execute('DELETE FROM ack_records WHERE record_key = ?', [record]);
          for(const prefix of cleanup.prefixes)await connection.execute('DELETE FROM ack_records WHERE record_key LIKE ?', [prefix+'%']);
        }
        await connection.commit();
        return next;
      } catch (error) {
        await connection.rollback().catch(() => {});
        if (['ER_DUP_ENTRY', 'ER_LOCK_DEADLOCK', 'ER_LOCK_WAIT_TIMEOUT'].includes(error.code)) {
          throw new Conflict('The record changed. Reload and try again.');
        }
        throw error;
      } finally {
        connection.release();
      }
    }
  };
}
