import { db } from '../db.js';
import { activeChannel, setSession } from '../utils/session.js';
import { publicImageUrl, storeMedia } from '../utils/uploads.js';
import { ApiError, id, pagination, validAccountName } from '../utils/utils.js';
import { searchPlan } from '../utils/search.js';

function present(channel) {
	return {
		...channel,
		avatarUrl: publicImageUrl('avatars', channel.id, channel.avatarUrl),
		bannerUrl: publicImageUrl('banners', channel.id, channel.bannerUrl),
	};
}
const overview = `c.id,c.name,c."avatarUrl",
 (SELECT count(*)::int FROM subscriptions WHERE "subscribedToChannelId"=c.id) AS "subscribersCount"`;
const fields = `${overview},c.description,c."bannerUrl",c."createdAt"`;

class ChannelController {
	async searchChannels(req, res) {
		const {params, where, order} = searchPlan(req.query, false);
		const { page, limit, offset } = pagination(req.query);
		const from = `FROM channels c WHERE ${where}`;
		const count = await db.query('SELECT count(*)::int AS total ' + from, params);
		const totalItems = count.rows[0].total;
		const { rows } = await db.query(
			`SELECT ${overview} ${from}
			 ORDER BY ${order}
			 LIMIT $${params.length+1} OFFSET $${params.length+2}`,
			[...params, limit, offset],
		);
		res.json({
			items: rows.map(channel => ({
				...channel,
				avatarUrl: publicImageUrl('avatars', channel.id, channel.avatarUrl),
			})),
			currentPage: page,
			totalPages: Math.ceil(totalItems / limit),
			totalItems,
		});
	}

	async getChannelById(req, res) {
		const {
			rows: [channel],
		} = await db.query(
			`SELECT ${fields},
 (SELECT count(*)::int FROM videos WHERE "channelId"=c.id AND visibility='public') AS "videosCount",
 EXISTS(SELECT 1 FROM subscriptions WHERE "subscriberChannelId"=$2 AND "subscribedToChannelId"=c.id) AS "isSubscribed"
 FROM channels c WHERE c.id=$1`,
			[id(req.params.channelId), req.session?.channelId],
		);
		if (!channel) throw new ApiError(404, 'Channel not found');
		res.json(present(channel));
	}
	async getChannelsByUserId(req, res) {
		const { rows } = await db.query(
			`SELECT ${fields},
 (SELECT count(*)::int FROM videos WHERE "channelId"=c.id) AS "videosCount"
 FROM channels c WHERE c."userId"=$1 ORDER BY c.id ASC`,
			[req.session.userId],
		);
		res.json(rows.map(present));
	}
	async createChannel(req, res) {
		const { userId } = req.session;
		const { name, description = '' } = req.body ?? {};
		if (
			!validAccountName(name) ||
			typeof description !== 'string' ||
			description.trim().length > 1000
		)
			throw new ApiError(400, 'Invalid channel details');
		const result = await storeMedia(
			[
				['avatars/' + userId, req.files?.avatarFile?.[0]],
				['banners/' + userId, req.files?.bannerFile?.[0]],
			],
			(avatar, banner) =>
				db.query(
					'INSERT INTO channels ("userId",name,description,"avatarUrl","bannerUrl") VALUES ($1,$2,$3,$4,$5) RETURNING id',
					[userId, name.trim(), description.trim(), avatar, banner],
				),
		);
		const channel = result.rows[0];
		setSession(res, req.session, channel.id);
		res.status(201).json(channel);
	}
	async selectChannel(req, res) {
		const channelId = id(req.params.channelId);
		setSession(res, req.session, channelId);
		res.json({ id: channelId });
	}
	async deleteChannel(req, res) {
		const { userId, channelId } = req.session;
		// Lock in a consistent order so concurrent deletes cannot remove both channels.
		const { rowCount } = await db.query(
			`WITH owned AS (
				SELECT id FROM channels WHERE "userId"=$2 ORDER BY id FOR UPDATE
			)
			DELETE FROM channels WHERE id=$1 AND "userId"=$2
				AND (SELECT count(*) FROM owned) > 1`,
			[id(req.params.channelId), userId],
		);
		if (!rowCount) throw new ApiError(409, 'You must keep at least one channel');
		setSession(res, req.session, await activeChannel(userId, channelId));
		res.status(204).end();
	}
}
export default new ChannelController();
