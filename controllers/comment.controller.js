import { db } from '../db.js';
import { ApiError, id, pagination } from '../utils/utils.js';
import { publicImageUrl } from '../utils/uploads.js';

function toComment(row) {
	const { channelId, name, description, avatarUrl, userId, ...comment } = row;
	const avatar = publicImageUrl('avatars', channelId, avatarUrl);
	return {
		...comment,
		channel: {
			id: channelId,
			name,
			description,
			avatarUrl: avatar,
			author: { id: userId, name, avatarUrl: avatar },
		},
	};
}

async function listComments({ videoId, parentCommentId }, paging) {
	const roots = parentCommentId == null;
	const filter = roots
		? 'c."videoId" = $1 AND c."parentCommentId" IS NULL'
		: 'c."parentCommentId" = $1';
	const params = [roots ? videoId : parentCommentId];
	const countReplies = roots
		? ', (SELECT count(*)::int FROM comments r WHERE r."parentCommentId" = c.id) AS "repliesCount"'
		: '';

	let totalItems;
	if (paging) {
		const { rows } = await db.query(
			`SELECT count(*)::int AS total FROM comments c WHERE ${filter}`,
			params,
		);
		totalItems = rows[0].total;
		params.push(paging.limit, paging.offset);
	}

	const { rows } = await db.query(
		`SELECT c.id, c."videoId", c.text, c."createdAt", c."parentCommentId",
		        c."channelId", ch.name, ch.description, ch."avatarUrl", ch."userId"
		        ${countReplies}
		   FROM comments c JOIN channels ch ON ch.id = c."channelId"
		  WHERE ${filter}
		  ORDER BY c."createdAt" DESC, c.id DESC
		  ${paging ? 'LIMIT $2 OFFSET $3' : ''}`,
		params,
	);
	const items = rows.map(toComment);
	if (!paging) return items;
	return {
		items,
		currentPage: paging.page,
		totalPages: Math.ceil(totalItems / paging.limit),
		totalItems,
	};
}

class CommentController {
	async getCommentsByVideoId(req, res) {
		const videoId = id(req.params.videoId);
		res.json(await listComments({ videoId }, pagination(req.query)));
	}

	async getRepliesByCommentId(req, res) {
		const parentCommentId = id(req.params.commentId);
		// Older clients expect an array when both pagination parameters are absent.
		const paging =
			req.query.page == null && req.query.limit == null
				? null
				: pagination(req.query);
		res.json(await listComments({ parentCommentId }, paging));
	}

	async createComment(req, res) {
		const { channelId, videoId, text, parentCommentId } = req.body;
		if (typeof text !== 'string' || !text.trim() || text.length > 5000)
			throw new ApiError(400, 'Invalid comment');

		if (parentCommentId != null) {
			const { rowCount } = await db.query(
				'SELECT 1 FROM comments WHERE id=$1 AND "videoId"=$2 AND "parentCommentId" IS NULL',
				[id(parentCommentId), id(videoId)],
			);
			if (!rowCount) throw new ApiError(400, 'Invalid comment thread');
		}

		// The subquery sees the pre-insert snapshot, so include the new reply.
		const count =
			parentCommentId == null
				? ''
				: ', (SELECT count(*)::int + 1 FROM comments WHERE "parentCommentId" = $4) AS "parentRepliesCount"';
		const {
			rows: [comment],
		} = await db.query(
			`INSERT INTO comments ("videoId", text, "channelId", "parentCommentId")
			 VALUES ($1, $2, $3, $4) RETURNING id${count}`,
			[videoId, text.trim(), channelId, parentCommentId],
		);
		res.status(201).json(comment);
	}
}
export default new CommentController();
