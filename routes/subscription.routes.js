import { ownSubscriberChannel } from '../utils/session.js';
import express from 'express';
import subscriptionController from '../controllers/subscription.controller.js';
import { handleError } from '../utils/utils.js';

export const router = express.Router();

router.post(
	'/subscriptions',
	ownSubscriberChannel,
	handleError(subscriptionController.createSubscription),
);
router.delete(
	'/subscriptions',
	ownSubscriberChannel,
	handleError(subscriptionController.deleteSubscription),
);
