import 'dotenv/config';
import { createApp } from './app.js';
import { initializeDatabase } from './db.js';
import { env } from './utils/utils.js';

const app = createApp();
await initializeDatabase();
const port = env('BACKEND_PORT');
const server = app.listen(port, () =>
	console.log('ViewTube API listening on port', port),
);

// Allow slow video uploads within the client transfer deadline.
server.requestTimeout = 30 * 60 * 1000;
