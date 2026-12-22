import bcrypt from 'bcrypt';
import { db } from '../db.js';
import { ApiError } from '../utils/utils.js';
import { activeChannel, setSession, clearSession } from '../utils/session.js';

class AuthController {
	async signUp(req, res) {
		const { login, password, passwordConfirmation, email } = req.body;
		if (
			typeof login !== 'string' ||
			!login.trim() ||
			login.length > 255 ||
			typeof password !== 'string' ||
			password.length < 6 ||
			Buffer.byteLength(password) > 72 ||
			password !== passwordConfirmation ||
			(email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))
		)
			throw new ApiError(400, 'Invalid registration details');
		await db.query(
			'INSERT INTO users (login,password,email) VALUES ($1,$2,$3)',
			[login.trim(), await bcrypt.hash(password, 12), email || null],
		);
		res.status(201).json({ message: 'User created successfully' });
	}
	async signIn(req, res) {
		const { login, password } = req.body;
		if (typeof login !== 'string' || typeof password !== 'string')
			throw new ApiError(400, 'Invalid credentials');
		const {
			rows: [user],
		} = await db.query('SELECT id,login,password FROM users WHERE login=$1', [
			login.trim(),
		]);
		if (!user || !(await bcrypt.compare(password, user.password)))
			throw new ApiError(401, 'Invalid login or password');
		const channelId = await activeChannel(user.id, null);
		res.json(
			setSession(res, { userId: user.id, login: user.login }, channelId),
		);
	}
	signOut(req, res) {
		clearSession(res);
		res.status(204).end();
	}
	checkIsAuth(req, res) {
		res.json(req.session);
	}
}
export default new AuthController();
