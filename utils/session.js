import jwt from 'jsonwebtoken';
import { db } from '../db.js';
import { ApiError, env, handleError, id } from './utils.js';

const cookieOptions = () => ({
	httpOnly: true,
	secure: !['dev', 'test'].includes(process.env.NODE_ENV),
	sameSite: 'lax',
	path: '/',
});

export function setSession(res, { userId, login }, channelId) {
	const session = { userId, login, channelId };
	const token = jwt.sign(session, env('JWT_SECRET'), { expiresIn: '7d' });
	res.cookie('authToken', token, { ...cookieOptions(), maxAge: 7 * 86400000 });
	return session;
}

export function clearSession(res) {
	res.clearCookie('authToken', cookieOptions());
}

export async function activeChannel(userId, preferred) {
	const { rows } = await db.query(
		'SELECT id FROM channels WHERE "userId"=$1 ORDER BY (id=$2) DESC, id LIMIT 1',
		[userId, preferred],
	);
	return rows[0]?.id ?? null;
}

export const readSession = handleError(async (req, res, next) => {
	res.set('Cache-Control', 'private, no-store');
	req.session = null;
	const token = req.cookies.authToken;
	if (token) {
		const secret = env('JWT_SECRET');
		let payload;
		try {
			payload = jwt.verify(token, secret, { algorithms: ['HS256'] });
		} catch {
			clearSession(res);
		}
		if (payload) {
			const { userId, login, channelId } = payload;
			req.session = {
				userId,
				login,
				channelId: await activeChannel(userId, channelId),
			};
		}
	}
	next();
});

export function requireUser(req, res, next) {
	if (!req.session) return next(new ApiError(401, 'Sign in required'));
	next();
}

function requireOwnedChannel(readId) {
	return handleError(async (req, res, next) => {
		if (!req.session) throw new ApiError(401, 'Sign in required');
		const channelId = id(readId(req));
		if (channelId !== req.session.channelId) {
			const { rowCount } = await db.query(
				'SELECT 1 FROM channels WHERE id=$1 AND "userId"=$2',
				[channelId, req.session.userId],
			);
			if (!rowCount) throw new ApiError(403, 'Channel access denied');
		}
		next();
	});
}
export const ownChannel = requireOwnedChannel((req) => req.params.channelId);
export const ownCommentChannel = requireOwnedChannel(
	(req) => req.body?.channelId,
);
export const ownSubscriberChannel = requireOwnedChannel(
	(req) => req.body?.subscriberChannelId,
);

export const ownVideo = handleError(async (req, res, next) => {
	if (!req.session) throw new ApiError(401, 'Sign in required');
	const { rowCount } = await db.query(
		'SELECT 1 FROM videos v JOIN channels c ON c.id=v."channelId" WHERE v.id=$1 AND c."userId"=$2',
		[id(req.params.videoId), req.session.userId],
	);
	if (!rowCount) throw new ApiError(404, 'Video not found');
	next();
});

export const readableVideo = handleError(async (req, res, next) => {
	const reply = req.params.commentId != null;
	const resourceId = id(
		reply ? req.params.commentId : req.params.videoId ?? req.body?.videoId,
	);
	const { rows } = await db.query(
		`SELECT v."allowComments" FROM videos v JOIN channels c ON c.id=v."channelId"
 ${reply ? 'JOIN comments parent ON parent."videoId"=v.id WHERE parent.id=$1' : 'WHERE v.id=$1'}
 AND (v.visibility='public' OR c."userId"=$2)`,
		[resourceId, req.session?.userId],
	);
	if (!rows.length) throw new ApiError(404, 'Video not found');
	if (req.path.startsWith('/comments') && !rows[0].allowComments)
		throw new ApiError(403, 'Comments disabled');
	next();
});
