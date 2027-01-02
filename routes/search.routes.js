import express from 'express';
import { db } from '../db.js';
import { handleError as route, id } from '../utils/utils.js';
import { requireUser } from '../utils/session.js';
import { searchPlan, searchTerm } from '../utils/search.js';
import { publicImageUrl } from '../utils/uploads.js';

export const router = express.Router();

async function suggestions(query, video) {
	const { where, order, params } = searchPlan(query, video);
	const source = video
		? 'v.id, v.title, v."previewUrl" FROM videos v'
		: 'c.id, c.name, c."avatarUrl", (SELECT count(*) FROM subscriptions WHERE "subscribedToChannelId"=c.id) AS "subscribersCount" FROM channels c';
	const { rows } = await db.query(
		'SELECT ' +
			source +
			' WHERE ' +
			where +
			' ORDER BY ' +
			order +
			' LIMIT ' +
			(video ? 6 : 2),
		params,
	);
	return rows.map(row =>
		video
			? {
					id: row.id,
					title: row.title,
					previewUrl: publicImageUrl('previews', row.id, row.previewUrl),
				}
			: {
					id: row.id,
					name: row.name,
					avatarUrl: publicImageUrl('avatars', row.id, row.avatarUrl),
				},
	);
}

router.get(
	'/search/suggestions',
	route(async (req, res) => {
		const [videos, channels] = await Promise.all([
			suggestions(req.query, true),
			suggestions(req.query, false),
		]);
		const terms = new Set();
		for (const { title } of videos) {
			const words = title.split(/\s+/);
			const index = words.findIndex(word =>
				word
					.toLowerCase()
					.startsWith(req.query.q.trim().toLowerCase().split(/\s+/)[0]),
			);
			if (index >= 0) terms.add(words.slice(index, index + 3).join(' '));
			else terms.add(title);
		}
		res.json({
			terms: [...terms].slice(0, 3),
			videos: videos.slice(0, 3),
			channels,
		});
	}),
);

const path = '/search/history';
router.get(
	path,
	requireUser,
	route(async (req, res) => {
		const { rows } = await db.query(
			'SELECT id,term FROM search_history WHERE user_id=$1 ORDER BY searched_at DESC,id DESC LIMIT 20',
			[req.session.userId],
		);
		res.json(rows);
	}),
);
router.post(
	path,
	requireUser,
	route(async (req, res) => {
		const user = req.session.userId;
		await db.query(
			`INSERT INTO search_history(user_id,term) VALUES ($1,$2)
		ON CONFLICT (user_id,vt_fold(term)) DO UPDATE SET searched_at=now(),term=excluded.term`,
			[user, searchTerm(req.body?.term)],
		);
		await db.query(
			`DELETE FROM search_history WHERE user_id=$1 AND id IN (
		SELECT id FROM search_history WHERE user_id=$1 ORDER BY searched_at DESC,id DESC OFFSET 20)`,
			[user],
		);
		res.sendStatus(204);
	}),
);
router.delete(
	[path, path + '/:id'],
	requireUser,
	route(async (req, res) => {
		await db.query(
			'DELETE FROM search_history WHERE user_id=$1 AND ($2::int IS NULL OR id=$2)',
			[req.session.userId, req.params.id == null ? null : id(req.params.id)],
		);
		res.sendStatus(204);
	}),
);
