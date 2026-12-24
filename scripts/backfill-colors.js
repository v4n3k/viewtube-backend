import 'dotenv/config';
import { db, initializeDatabase } from '../db.js';
import { storedAccentColor } from '../utils/uploads.js';

try {
	await initializeDatabase();
	const { rows } = await db.query(
		`SELECT id, "previewUrl" FROM videos
		 WHERE "accentColor" IS NULL AND "previewUrl" IS NOT NULL ORDER BY id`,
	);
	let updated = 0;
	for (const { id, previewUrl } of rows) {
		try {
			const color = await storedAccentColor(previewUrl);
			const { rowCount } = await db.query(
				`UPDATE videos SET "accentColor"=$1
				 WHERE id=$2 AND "previewUrl"=$3 AND "accentColor" IS NULL`,
				[color, id, previewUrl],
			);
			updated += rowCount;
		} catch (error) {
			console.error(
				'Failed to process video',
				id,
				error.name,
				error.code ?? '',
			);
			process.exitCode = 1;
		}
	}
	console.log('Preview colors saved:', updated, 'of', rows.length);
	if (!process.exitCode) {
		await db.query('ALTER TABLE videos ALTER COLUMN "accentColor" SET NOT NULL');
	}
} finally {
	await db.end();
}
