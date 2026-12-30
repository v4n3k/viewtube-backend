export function env(name) {
	const value = process.env[name];
	if (!value) throw new Error('Missing configuration: ' + name);
	return value;
}

export function validAccountName(value) {
	if (typeof value !== 'string') return false;
	const name = value.trim();
	// Match PostgreSQL char_length, including characters outside the BMP.
	return name.length > 0 && [...name].length <= 50;
}

export class ApiError extends Error {
	constructor(status, message) {
		super(message);
		this.status = status;
	}
}

export const handleError = (fn) => (req, res, next) =>
	Promise.resolve()
		.then(() => fn(req, res, next))
		.catch(next);

export function errorHandler(error, req, res, next) {
	if (res.headersSent) return next(error);
	if (error instanceof ApiError)
		return res.status(error.status).json({ error: error.message });
	if (error.name === 'MulterError' || error.type === 'entity.too.large')
		return res
			.status(
				error.code === 'LIMIT_FILE_SIZE' || error.status === 413 ? 413 : 400,
			)
			.json({ error: 'Invalid upload or request size' });
	if (error.code === '23505')
		return res.status(409).json({ error: 'Already exists' });
	if (
		['23503', '22P02', '22001', '22003'].includes(error.code) ||
		error.status === 400
	)
		return res.status(400).json({ error: 'Invalid request' });
	console.error('Request failed', req.method, req.path, error);
	res.status(500).json({ error: 'Internal server error' });
}

export function id(value) {
	if (
		!['number', 'string'].includes(typeof value) ||
		!/^\d+$/.test(String(value)) ||
		Number(value) < 1 ||
		Number(value) > 2147483647
	)
		throw new ApiError(400, 'Invalid ID');
	return Number(value);
}

export function pagination(query) {
	const page = id(query.page),
		limit = id(query.limit);
	if (limit > 100) throw new ApiError(400, 'Limit must not exceed 100');
	return { page, limit, offset: (page - 1) * limit };
}
