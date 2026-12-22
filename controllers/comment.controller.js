import { db } from '../db.js';
import { ApiError, id, pagination } from '../utils/utils.js';
import { mediaUrl } from '../utils/uploads.js';

class CommentController {
	async getCommentsByVideoId(req, res) {
		const { videoId } = req.params;
		const {
			page: parsedPage,
			limit: parsedLimit,
			offset,
		} = pagination(req.query);
		const countResult = await db.query(
			`SELECT COUNT(*) FROM comments WHERE "videoId" = $1 AND "parentCommentId" IS NULL`,
			[videoId],
		);

		const totalItems = parseInt(countResult.rows[0].count, 10);
		const totalPages = Math.ceil(totalItems / parsedLimit);

		if (parsedPage > totalPages && totalPages > 0) {
			return res.json({
				items: [],
				currentPage: parsedPage,
				totalPages: totalPages,
				totalItems: totalItems,
			});
		}

		const commentsResult = await db.query(
			`
				SELECT
					c.id AS "commentId",
					c."videoId" AS "commentVideoId",
					c.text AS "commentText",
					c."createdAt" AS "commentCreatedAt",
					c."parentCommentId" AS "parentCommentId",
					(SELECT COUNT(*) FROM comments WHERE "parentCommentId" = c.id) AS "repliesCount",
					ch.id AS "channelId",
					ch.name AS "channelName",
					ch.description AS "channelDescription",
					ch."avatarUrl" AS "channelAvatarUrl",
					ch."userId" AS "commenterUserId",
					ch.name AS "commenterUsername",
					ch."avatarUrl" AS "commenterAvatarUrl"
				FROM
					comments c
				JOIN
					channels ch ON c."channelId" = ch.id
				WHERE
					c."parentCommentId" IS NULL AND c."videoId" = $1
				ORDER BY
					c."createdAt" DESC,c.id DESC
				LIMIT $2 OFFSET $3;
  		`,
			[videoId, parsedLimit, offset],
		);

		const comments = await Promise.all(
			commentsResult.rows.map(async (row) => {
				const channel = {
					id: row.channelId,
					name: row.channelName,
					description: row.channelDescription,
					avatarUrl: await mediaUrl(row.channelAvatarUrl),
					author: {
						id: row.commenterUserId,
						name: row.commenterUsername,
						avatarUrl: await mediaUrl(row.commenterAvatarUrl),
					},
				};

				return {
					id: row.commentId,
					videoId: row.commentVideoId,
					text: row.commentText,
					createdAt: row.commentCreatedAt,
					parentCommentId: row.parentCommentId,
					channel: channel,
					repliesCount: parseInt(row.repliesCount, 10),
				};
			}),
		);

		res.json({
			items: comments,
			currentPage: parsedPage,
			totalPages: totalPages,
			totalItems: totalItems,
		});
	}

	async getRepliesByCommentId(req, res) {
		const commentId = parseInt(req.params.commentId);

		if (!commentId) {
			return res.status(400).json({ error: 'Missing required comment id' });
		}

		const repliesResult = await db.query(
			`
				SELECT
					c.id AS "commentId",
					c."videoId" AS "commentVideoId",
					c.text AS "commentText",
					c."createdAt" AS "commentCreatedAt",
					c."parentCommentId" AS "parentCommentId",
					ch.id AS "channelId",
					ch.name AS "channelName",
					ch.description AS "channelDescription",
					ch."avatarUrl" AS "channelAvatarUrl",
					ch."userId" AS "commenterUserId",
					ch.name AS "commenterUsername",
					ch."avatarUrl" AS "commenterAvatarUrl"
				FROM
					comments c
				JOIN
					channels ch ON c."channelId" = ch.id
				WHERE
					c."parentCommentId" = $1
				ORDER BY
					c."createdAt" DESC,c.id DESC;
			`,
			[commentId],
		);

		const replies = await Promise.all(
			repliesResult.rows.map(async (row) => {
				const channel = {
					id: row.channelId,
					name: row.channelName,
					description: row.channelDescription,
					avatarUrl: await mediaUrl(row.channelAvatarUrl),
					author: {
						id: row.commenterUserId,
						name: row.commenterUsername,
						avatarUrl: await mediaUrl(row.commenterAvatarUrl),
					},
				};

				return {
					id: row.commentId,
					videoId: row.commentVideoId,
					text: row.commentText,
					createdAt: row.commentCreatedAt,
					parentCommentId: row.parentCommentId,
					channel: channel,
				};
			}),
		);

		res.json(replies);
	}

	async createComment(req, res) {
		const { channelId, videoId, text, parentCommentId } = req.body;

		if (!channelId || !videoId || !text) {
			return res.status(400).json({ error: 'Missing required fields' });
		}

		if (typeof text !== 'string' || !text.trim() || text.length > 5000)
			throw new ApiError(400, 'Invalid comment');
		if (parentCommentId != null) {
			const { rowCount } = await db.query(
				'SELECT 1 FROM comments WHERE id=$1 AND "videoId"=$2 AND "parentCommentId" IS NULL',
				[id(parentCommentId), id(videoId)],
			);
			if (!rowCount) throw new ApiError(400, 'Invalid comment thread');
		}
		const {
			rows: [comment],
		} = await db.query(
			'INSERT INTO comments ("videoId",text,"channelId","parentCommentId") VALUES ($1,$2,$3,$4) RETURNING id',
			[videoId, text.trim(), channelId, parentCommentId],
		);
		res.status(201).json(comment);
	}
}
export default new CommentController();
