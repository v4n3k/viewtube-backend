import { db } from '../db.js';
import { extractAccentColor } from '../utils/accentColor.js';
import { searchPlan } from '../utils/search.js';
import {
	fastStart,
	mediaUrl,
	publicImageUrl,
	storeMedia,
	videoDuration,
} from '../utils/uploads.js';
import { ApiError, id, pagination } from '../utils/utils.js';

const publicOnly = "v.visibility='public'";
const likesCountField = `(SELECT count(*)::int FROM "videoReactions" WHERE "videoId"=v.id AND "reactionType"='like') AS "likesCount"`;
const newestFirst = 'v."createdAt" DESC, v.id DESC';
const channelVideoOrders = new Map([
	['new', newestFirst],
	['popular', 'v.views DESC NULLS LAST, ' + newestFirst],
	['old', 'v."createdAt" ASC, v.id ASC'],
]);
const listFields = `v.id,v.title,v.description,v."previewUrl",COALESCE(v."accentColor",'#808080') AS "accentColor",v.duration,v.views,v."createdAt",v.visibility,
 c.id AS "channelId",c.name AS "channelName",c."avatarUrl" AS "channelAvatar"`;

function previewUrl(video) {
	return video.visibility === 'public'
		? publicImageUrl('previews', video.id, video.previewUrl)
		: mediaUrl(video.previewUrl);
}

// Only internal SQL fragments go into the template. All request values are parameters.
async function listVideos(
	req,
	res,
	{
		join = '',
		where = publicOnly,
		order = newestFirst,
		mine = false,
		params = req.params.channelId ? [id(req.params.channelId)] : [],
	} = {},
) {
	const { page, limit, offset } = pagination(req.query);
	const from = `FROM videos v JOIN channels c ON c.id=v."channelId" ${join} WHERE ${where}`;
	const count = await db.query('SELECT count(*)::int AS total ' + from, params);
	const totalItems = count.rows[0].total;
	const extra = mine
		? `, ${likesCountField}, (SELECT count(*)::int FROM comments cm WHERE cm."videoId"=v.id) AS "commentsCount"`
		: '';
	const { rows } = await db.query(
		`SELECT ${listFields}${extra} ${from} ORDER BY ${order} LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
		[...params, limit, offset],
	);
	const items = await Promise.all(
		rows.map(async (row) => ({
			...row,
			previewUrl: await previewUrl(row),
			channelAvatar: publicImageUrl(
				'avatars',
				row.channelId,
				row.channelAvatar,
			),
		})),
	);
	res.json({
		items,
		currentPage: page,
		totalPages: Math.ceil(totalItems / limit),
		totalItems,
	});
}

class VideoController {
	getPublicVideos(req, res) {
		if (req.query.q === undefined) return listVideos(req, res);
		return listVideos(req, res, searchPlan(req.query, true));
	}
	getVideosByChannelId(req, res) {
		const order = channelVideoOrders.get(req.query.sort ?? 'new');
		if (!order) throw new ApiError(400, 'Invalid video sort');
		return listVideos(req, res, { where: publicOnly + ' AND c.id=$1', order });
	}
	getMyVideos(req, res) {
		return listVideos(req, res, { where: 'c.id=$1', mine: true });
	}
	getSubscriptionVideos(req, res) {
		return listVideos(req, res, {
			join: 'JOIN subscriptions s ON s."subscribedToChannelId"=c.id',
			where: publicOnly + ' AND s."subscriberChannelId"=$1',
		});
	}
	getWatchLaterVideosByChannelId(req, res) {
		return listVideos(req, res, {
			join: 'JOIN "watchLater" w ON w."videoId"=v.id',
			where: publicOnly + ' AND w."channelId"=$1',
			order: 'w."createdAt" DESC, v.id DESC',
		});
	}
	getHistoryVideosByChannelId(req, res) {
		return listVideos(req, res, {
			join: 'JOIN (SELECT "videoId",MAX("watchedAt") AS last_seen FROM "watchHistory" WHERE "channelId"=$1 GROUP BY "videoId") h ON h."videoId"=v.id',
			order: 'h.last_seen DESC, v.id DESC',
		});
	}
	getLikedVideosByChannelId(req, res) {
		return listVideos(req, res, {
			join: 'JOIN "videoReactions" r ON r."videoId"=v.id',
			where: publicOnly + ` AND r."channelId"=$1 AND r."reactionType"='like'`,
			order: 'r."createdAt" DESC, v.id DESC',
		});
	}

	async getVideoById(req, res) {
		const {
			rows: [row],
		} = await db.query(
			`SELECT ${listFields},v."videoUrl",v."allowComments",
 ${likesCountField},
 (SELECT count(*)::int FROM subscriptions WHERE "subscribedToChannelId"=c.id) AS "subscribersCount",
 EXISTS(SELECT 1 FROM subscriptions WHERE "subscriberChannelId"=$2 AND "subscribedToChannelId"=c.id) AS "isSubscribed",
 EXISTS(SELECT 1 FROM "watchLater" WHERE "channelId"=$2 AND "videoId"=v.id) AS "isSaved",
 COALESCE(r."reactionType"='like',false) AS "isLiked",COALESCE(r."reactionType"='dislike',false) AS "isDisliked"
 FROM videos v JOIN channels c ON c.id=v."channelId"
 LEFT JOIN "videoReactions" r ON r."videoId"=v.id AND r."channelId"=$2
 WHERE v.id=$1 AND (v.visibility='public' OR c."userId"=$3)`,
			[id(req.params.videoId), req.session?.channelId, req.session?.userId],
		);
		if (!row) throw new ApiError(404, 'Video not found');
		const {
			channelId,
			channelName,
			channelAvatar,
			subscribersCount,
			isSubscribed,
			...video
		} = row;
		res.json({
			...video,
			previewUrl: await previewUrl(video),
			videoUrl: await mediaUrl(video.videoUrl),
			channel: {
				id: channelId,
				name: channelName,
				avatarUrl: publicImageUrl('avatars', channelId, channelAvatar),
				subscribersCount,
				isSubscribed,
			},
		});
	}
	async likeVideo(req, res) {
		const { channelId, videoId } = req.params;

		await db.query(
			`INSERT INTO "videoReactions" ("channelId", "videoId", "reactionType")
				VALUES ($1, $2, 'like')
				ON CONFLICT ("channelId", "videoId") DO UPDATE SET "reactionType" = 'like', "createdAt"=NOW()
			`,
			[channelId, videoId],
		);

		res.status(204).end();
	}

	async unlikeVideo(req, res) {
		const { channelId, videoId } = req.params;

		await db.query(
			`DELETE FROM "videoReactions" 
				WHERE "channelId" = $1 AND "videoId" = $2 AND "reactionType"='like'
			`,
			[channelId, videoId],
		);

		res.status(204).end();
	}

	async dislikeVideo(req, res) {
		const { channelId, videoId } = req.params;

		await db.query(
			`INSERT INTO "videoReactions" ("channelId", "videoId", "reactionType")
				VALUES ($1, $2, 'dislike')
				ON CONFLICT ("channelId", "videoId") DO UPDATE SET "reactionType" = 'dislike', "createdAt"=NOW()
			`,
			[channelId, videoId],
		);

		res.status(204).end();
	}

	async undislikeVideo(req, res) {
		const { channelId, videoId } = req.params;

		await db.query(
			`DELETE FROM "videoReactions" 
				WHERE "channelId" = $1 AND "videoId" = $2 AND "reactionType"='dislike'
			`,
			[channelId, videoId],
		);

		res.status(204).end();
	}

	async addToWatchLater(req, res) {
		const { channelId, videoId } = req.params;

		await db.query(
			`INSERT INTO "watchLater" ("channelId", "videoId")
				VALUES ($1, $2)
				ON CONFLICT ("channelId", "videoId") DO NOTHING
			`,
			[channelId, videoId],
		);

		res.status(204).end();
	}

	async deleteFromWatchLater(req, res) {
		const { channelId, videoId } = req.params;

		await db.query(
			`DELETE FROM "watchLater" 
				WHERE "channelId" = $1 AND "videoId" = $2
			`,
			[channelId, videoId],
		);

		res.status(204).end();
	}

	async addVideoToHistory(req, res) {
		await db.query(
			`WITH event AS (INSERT INTO "watchHistory" ("channelId","videoId") VALUES ($1,$2) RETURNING "videoId")
 UPDATE videos SET views=views+1 FROM event WHERE videos.id=event."videoId"`,
			[id(req.params.channelId), id(req.params.videoId)],
		);
		res.status(204).end();
	}
	async deleteVideoFromHistory(req, res) {
		await db.query(
			'DELETE FROM "watchHistory" WHERE "channelId"=$1 AND "videoId"=$2',
			[id(req.params.channelId), id(req.params.videoId)],
		);
		res.status(204).end();
	}
	async toggleVisibility(req, res) {
		const { visibility } = req.body;
		if (!['public', 'private'].includes(visibility))
			throw new ApiError(400, 'Invalid visibility');
		const { rowCount } = await db.query(
			'UPDATE videos SET visibility=$3 WHERE id=$1 AND "channelId"=$2',
			[id(req.params.videoId), id(req.params.channelId), visibility],
		);
		if (!rowCount) throw new ApiError(404, 'Video not found');
		res.status(204).end();
	}
	async uploadVideo(req, res) {
		const channelId = id(req.params.channelId);
		const { title, description } = req.body;
		if (
			typeof title !== 'string' ||
			!title.trim() ||
			title.length > 100 ||
			typeof description !== 'string' ||
			!description.trim() ||
			description.length > 1000
		)
			throw new ApiError(400, 'Invalid video details');
		const file = req.files.videoFile[0];
		const preview = req.files.previewFile[0];
		const duration = await videoDuration(file);
		const accentColor = await extractAccentColor(preview.path).catch(() => {
			throw new ApiError(415, 'Invalid or unsupported preview');
		});
		await fastStart(file);
		const video = await storeMedia(
			[
				['videos/' + channelId, file],
				['previews/' + channelId, preview],
			],
			async (videoKey, previewKey) => {
				const {
					rows: [created],
				} = await db.query(
					`INSERT INTO videos (title, description, "videoUrl", "previewUrl", "channelId", duration, "accentColor")
					 VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id, "accentColor"`,
					[
						title.trim(),
						description,
						videoKey,
						previewKey,
						channelId,
						duration,
						accentColor,
					],
				);
				if (!created?.id) throw new ApiError(500, 'Failed to create video');
				return created;
			},
		);
		res.status(201).json(video);
	}
	async getVideoStats(req, res) {
		const { videoId } = req.params;
		const { startDate, endDate, metricType } = req.query;

		if (!videoId) {
			return res.status(400).json({ error: 'Video ID is required' });
		}

		if (!metricType || !['like', 'dislike', 'view'].includes(metricType)) {
			return res.status(400).json({
				error: 'Invalid or missing "type". Must be one of: like, dislike, view',
			});
		}

		const { granularity } = req.query;
		if (granularity !== undefined && !['hour', 'day'].includes(granularity))
			throw new ApiError(400, 'Invalid granularity');
		const hourly = granularity === 'hour';
		const start = new Date(startDate ?? '2000-01-01');
		const end = new Date(endDate ?? Date.now());
		if (!Number.isFinite(+start) || !Number.isFinite(+end))
			throw new ApiError(400, 'Invalid date range');
		// Older clients send inclusive dates. Explicit ranges use [start, end).
		if (granularity === undefined) {
			start.setUTCHours(0, 0, 0, 0);
			end.setUTCHours(24, 0, 0, 0);
		}
		const step = hourly ? 3600000 : 86400000;
		const count = Math.ceil((end - start) / step);
		if (count <= 0 || count > (hourly ? 24 * 31 : 36600))
			throw new ApiError(400, 'Invalid date range');

		const views = metricType === 'view';
		const table = views ? '"watchHistory"' : '"videoReactions"';
		const time = views ? '"watchedAt"' : '"createdAt"';
		const { rows } = await db.query(
			`WITH totals AS (
      SELECT floor(extract(epoch FROM (${time} - $2::timestamptz)) * 1000 / $4::numeric)::int AS bucket,
             count(*)::int AS value
      FROM ${table}
      WHERE "videoId"=$1 AND ${time} >= $2 AND ${time} < $3::timestamptz
      ${views ? '' : 'AND "reactionType"=$6'}
      GROUP BY 1
    )
    SELECT bucket, COALESCE(value,0) AS value
    FROM generate_series(0,$5::int-1) AS series(bucket)
    LEFT JOIN totals USING(bucket)
    ORDER BY bucket`,
			[videoId, start, end, step, count, ...(views ? [] : [metricType])],
		);
		res.json(
			rows.map(({ bucket, value }) => {
				const date = new Date(start.getTime() + bucket * step).toISOString();
				return { timestamp: hourly ? date : date.slice(0, 10), value };
			}),
		);
	}

	async deleteVideo(req, res) {
		await db.query('DELETE FROM videos WHERE id=$1', [id(req.params.videoId)]);
		res.status(204).end();
	}
}
export default new VideoController();
