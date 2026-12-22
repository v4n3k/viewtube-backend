import { readFile } from 'node:fs/promises';
import pg from 'pg';
import { env } from './utils/utils.js';

export const db = new pg.Pool({
	user: env('DB_USER'),
	password: env('DB_PASSWORD'),
	host: env('DB_HOST'),
	port: Number(env('DB_PORT')),
	database: env('DATABASE'),
});
export async function initializeDatabase() {
	const sql = await readFile(
		new URL('./database.sql', import.meta.url),
		'utf8',
	);
	await db.query(sql);
}
