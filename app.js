import { router as search } from './routes/search.routes.js';
import cookieParser from 'cookie-parser';
import cors from 'cors';
import express from 'express';
import helmet from 'helmet';
import { router as auth } from './routes/auth.routes.js';
import { router as videos } from './routes/video.routes.js';
import { router as channels } from './routes/channel.routes.js';
import { router as comments } from './routes/comment.routes.js';
import { router as media } from './routes/media.routes.js';
import { router as subscriptions } from './routes/subscription.routes.js';
import { env, errorHandler } from './utils/utils.js';
import { readSession } from './utils/session.js';

export function createApp() {
	const app = express();
	const origin = env(
		['dev', 'test'].includes(process.env.NODE_ENV)
			? 'LOCAL_FRONTEND_URL'
			: 'FRONTEND_URL',
	);
	env('JWT_SECRET');
	app.use(helmet(), cors({ origin, credentials: true }));
	app.use((req, res, next) => {
		if (
			!['GET', 'HEAD', 'OPTIONS'].includes(req.method) &&
			req.headers.origin &&
			req.headers.origin !== origin
		)
			return res.status(403).json({ error: 'Origin not allowed' });
		next();
	});
	app.use(
		'/api',
		express.json(),
		media,
		cookieParser(),
		readSession,
		auth,
		search,
		videos,
		channels,
		comments,
		subscriptions,
	);
	app.use(errorHandler);
	return app;
}
