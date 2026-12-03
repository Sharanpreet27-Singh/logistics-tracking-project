import { readFileSync } from 'node:fs';
import { isIP } from 'node:net';
import mysql from 'mysql2/promise';
import { connectDB, db } from './db.js';
import { Alert, Driver, Shipment, User, Vehicle } from '../models/index.js';

const { MYSQL_SOURCE_HOST: host, MYSQL_SOURCE_USER: user, MYSQL_SOURCE_PASSWORD: password,
  MYSQL_SOURCE_DATABASE: database, MYSQL_SOURCE_PORT = '3306', MYSQL_SOURCE_SSL = 'true',
  MYSQL_SOURCE_SSL_CA: caPath } = process.env;
const port = Number(MYSQL_SOURCE_PORT);
const useTls = MYSQL_SOURCE_SSL.toLowerCase() !== 'false';

if (!host || !user || !password || !database || !Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error('Set MYSQL_SOURCE_HOST, MYSQL_SOURCE_USER, MYSQL_SOURCE_PASSWORD, MYSQL_SOURCE_DATABASE, and a valid MYSQL_SOURCE_PORT.');
}
if (!useTls && !['127.0.0.1', 'localhost', '::1'].includes(host)) {
  throw new Error('TLS is required for a non-local MySQL source.');
}
if (useTls && (!caPath || isIP(host))) {
  throw new Error('Set MYSQL_SOURCE_SSL_CA and a MySQL hostname for TLS identity verification.');
}

const ssl = useTls ? {
  ca: readFileSync(caPath, 'utf8'), rejectUnauthorized: true, verifyIdentity: true, minVersion: 'TLSv1.2',
} : undefined;

function fromMySql(model, { id, ...row }) {
  if (model === User) row.isActive = Boolean(row.isActive);
  if (model === Alert) row.isRead = Boolean(row.isRead);
  if (model === Shipment) row.timeline = row.timeline.map((entry) => ({ ...entry, at: new Date(entry.at) }));
  return { _id: id, ...row };
}

let source;
try {
  await connectDB();
  source = await mysql.createConnection({ host, port, user, password, database, ssl, timezone: 'Z', connectTimeout: 10000 });
  await source.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');
  await source.query('START TRANSACTION WITH CONSISTENT SNAPSHOT, READ ONLY');
  for (const model of [User, Vehicle, Driver, Shipment, Alert]) {
    const table = model.ref.id;
    let imported = 0;
    let skipped = 0;
    let after = '';
    // Only the fixed collection names above become table names. Row IDs remain parameters.
    const query = 'SELECT * FROM \`' + table + '\` WHERE id > ? ORDER BY id LIMIT 100';
    for (;;) {
      const [rows] = await source.execute(query, [after]);
      if (!rows.length) break;
      for (const row of rows) {
        if (await model.importRecord(fromMySql(model, row))) imported++;
        else skipped++;
      }
      after = rows.at(-1).id;
    }
    console.log(`${table}: ${imported} copied, ${skipped} already present`);
  }
  await source.commit();
} finally {
  await Promise.all([source?.end(), db.terminate()]);
}
