import { server } from '../server/index.js';
import { loadDb } from '../server/store.js';

// Serverless entrypoint untuk Vercel Node.js Function
loadDb();

export default function handler(req, res) {
  server.emit('request', req, res);
}
