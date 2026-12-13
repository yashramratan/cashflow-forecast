import { openDatabase } from './db.js';
import { ensureSeeded } from './seed.js';
import { bootstrapEnvUser } from './auth.js';
import { createAppServer } from './routes.js';

const PORT = Number(process.env.PORT || 3000);
const DB_PATH = process.env.DB_PATH || './data/cashflow.db';

const db = openDatabase(DB_PATH);
ensureSeeded(db);
bootstrapEnvUser(db);

const server = createAppServer(db);

server.listen(PORT, '0.0.0.0', () => {
  console.log(`Cashflow Forecast running at http://0.0.0.0:${PORT} (DB: ${DB_PATH})`);
});

function shutdown() {
  server.close(() => {
    try {
      db.close();
    } catch {
      // ignore close errors during shutdown
    }
    process.exit(0);
  });
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
