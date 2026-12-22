import express from 'express';
import video from '../controllers/video.controller.js';
import { handleError as route } from '../utils/utils.js';
import { ownChannel, ownVideo, readableVideo } from '../utils/session.js';
import { uploadFiles } from '../utils/uploads.js';

export const router = express.Router();
router.get('/videos', route(video.getRecommendedVideos));
router.get('/videos/:videoId', route(video.getVideoById));
router.get('/channels/:channelId/videos', route(video.getVideosByChannelId));
router.get(
	'/channels/:channelId/my-videos',
	ownChannel,
	route(video.getMyVideos),
);
router.get(
	'/channels/:channelId/watchLater',
	ownChannel,
	route(video.getWatchLaterVideosByChannelId),
);
router.get(
	'/channels/:channelId/history',
	ownChannel,
	route(video.getHistoryVideosByChannelId),
);
router.get(
	'/channels/:channelId/liked',
	ownChannel,
	route(video.getLikedVideosByChannelId),
);
router.get(
	'/channels/:channelId/subscribed',
	ownChannel,
	route(video.getSubscriptionVideos),
);

const action = '/channels/:channelId/videos/:videoId/';
router.post(
	action + 'watchLater',
	ownChannel,
	readableVideo,
	route(video.addToWatchLater),
);
router.delete(
	action + 'watchLater',
	ownChannel,
	route(video.deleteFromWatchLater),
);
router.post(action + 'like', ownChannel, readableVideo, route(video.likeVideo));
router.delete(action + 'unlike', ownChannel, route(video.unlikeVideo));
router.post(
	action + 'dislike',
	ownChannel,
	readableVideo,
	route(video.dislikeVideo),
);
router.delete(action + 'undislike', ownChannel, route(video.undislikeVideo));
router.post(
	action + 'history',
	ownChannel,
	readableVideo,
	route(video.addVideoToHistory),
);
router.delete(
	action + 'history',
	ownChannel,
	route(video.deleteVideoFromHistory),
);
router.patch(action + 'visibility', ownChannel, route(video.toggleVisibility));
router.post(
	'/channels/:channelId/videos/upload',
	ownChannel,
	...uploadFiles(['videoFile', 'previewFile'], video.uploadVideo),
);
router.get('/videos/:videoId/stats', ownVideo, route(video.getVideoStats));
router.delete('/videos/:videoId', ownVideo, route(video.deleteVideo));
