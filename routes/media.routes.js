import express from 'express';
import { pipeline } from 'node:stream/promises';
import { db } from '../db.js';
import { readImage } from '../utils/uploads.js';
import { ApiError, handleError, id } from '../utils/utils.js';

export const router = express.Router();

const queries = {
	previews: `SELECT "previewUrl" AS image FROM videos WHERE id=$1 AND visibility='public'`,
	avatars: 'SELECT "avatarUrl" AS image FROM channels WHERE id=$1',
	banners: 'SELECT "bannerUrl" AS image FROM channels WHERE id=$1',
};

router.get(
	'/media/:kind/:id',
	handleError(async (req, res) => {
		const { kind } = req.params;
		if (!Object.hasOwn(queries, kind))
			throw new ApiError(404, 'Image not found');
		const { rows } = await db.query(queries[kind], [id(req.params.id)]);
		const source = rows[0]?.image;
		if (!source) throw new ApiError(404, 'Image not found');
		if (req.method === 'HEAD') return res.status(200).end();

		const { body, type, size } = await readImage(source);
		res.set({
			'Content-Type': type,
			'Content-Length': size,
			'Cache-Control':
				kind === 'previews' ? 'public, max-age=60' : 'public, max-age=86400',
		});
		await pipeline(body, res);
	}),
);
