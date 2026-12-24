import { db } from '../db.js';
import { ApiError, id } from '../utils/utils.js';
import { publicImageUrl, storeMedia } from '../utils/uploads.js';
import { activeChannel, setSession } from '../utils/session.js';

function present(channel) {
	return {
		...channel,
		avatarUrl: publicImageUrl('avatars', channel.id, channel.avatarUrl),
		bannerUrl: publicImageUrl('banners', channel.id, channel.bannerUrl),
	};
}
const fields = `c.id,c.name,c.description,c."avatarUrl",c."bannerUrl",c."createdAt",
 (SELECT count(*)::int FROM subscriptions WHERE "subscribedToChannelId"=c.id) AS "subscribersCount"`;

class ChannelController {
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
 FROM channels c WHERE c."userId"=$1 ORDER BY c.id DESC`,
			[req.session.userId],
		);
		res.json(rows.map(present));
	}
	async createChannel(req, res) {
		const { userId } = req.session;
		const { name, description } = req.body;
		if (
			typeof name !== 'string' ||
			!name.trim() ||
			name.length > 100 ||
			typeof description !== 'string' ||
			!description.trim() ||
			description.length > 1000
		)
			throw new ApiError(400, 'Invalid channel details');
		const result = await storeMedia(
			[
				['avatars/' + userId, req.files.avatarFile[0]],
				['banners/' + userId, req.files.bannerFile[0]],
			],
			(avatar, banner) =>
				db.query(
					'INSERT INTO channels ("userId",name,description,"avatarUrl","bannerUrl") VALUES ($1,$2,$3,$4,$5) RETURNING id',
					[userId, name.trim(), description, avatar, banner],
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
		await db.query('DELETE FROM channels WHERE id=$1 AND "userId"=$2', [
			id(req.params.channelId),
			userId,
		]);
		setSession(res, req.session, await activeChannel(userId, channelId));
		res.status(204).end();
	}
}
export default new ChannelController();
