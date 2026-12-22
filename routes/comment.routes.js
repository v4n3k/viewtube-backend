import { ownCommentChannel, readableVideo } from '../utils/session.js';
import express from 'express';
import CommentController from '../controllers/comment.controller.js';
import { handleError } from '../utils/utils.js';

export const router = express.Router();

router.get(
	'/comments/:videoId',
	readableVideo,
	handleError(CommentController.getCommentsByVideoId),
);
router.get(
	'/comments/:commentId/replies',
	readableVideo,
	handleError(CommentController.getRepliesByCommentId),
);
router.post(
	'/comments',
	ownCommentChannel,
	readableVideo,
	handleError(CommentController.createComment),
);
