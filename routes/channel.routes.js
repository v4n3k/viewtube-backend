import express from 'express';
import channel from '../controllers/channel.controller.js';
import { handleError as route } from '../utils/utils.js';
import { ownChannel, requireUser } from '../utils/session.js';
import { uploadFiles } from '../utils/uploads.js';

export const router = express.Router();
router.get('/channels', route(channel.searchChannels));
router.get('/channels/:channelId', route(channel.getChannelById));
router.get('/me/channels', requireUser, route(channel.getChannelsByUserId));
router.post(
	'/channels',
	requireUser,
	...uploadFiles(['avatarFile', 'bannerFile'], channel.createChannel, {
		required: false,
	}),
);
router.post(
	'/channels/select/:channelId',
	ownChannel,
	route(channel.selectChannel),
);
router.delete('/channels/:channelId', ownChannel, route(channel.deleteChannel));
