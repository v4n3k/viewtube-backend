import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { promisify } from 'node:util';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import sharp from 'sharp';

let directory, cluster, db, server, storage, api, started;
const objects = new Map();
async function listen(server) {
	server.listen(0, '127.0.0.1');
	await once(server, 'listening');
	return 'http://127.0.0.1:' + server.address().port;
}
before(async () => {
	directory = await mkdtemp(join(tmpdir(), 'vt-'));
	cluster = join(directory, 'db');
	execFileSync('initdb', [
		'-D',
		cluster,
		'-A',
		'trust',
		'-U',
		'tester',
		'--no-locale',
		'--encoding=UTF8',
	]);
	execFileSync('pg_ctl', [
		'-D',
		cluster,
		'-l',
		join(directory, 'postgres.log'),
		'-o',
		`-F -k "${directory}" -h ''`,
		'-w',
		'start',
	]);
	started = true;
	storage = createServer(async (req, res) => {
		if (req.method === 'GET') {
			const object = objects.get(req.url.split('?')[0]);
			if (!object) return res.writeHead(404).end();
			res.setHeader('Content-Type', 'image/webp');
			res.setHeader('Content-Length', object.length);
			return res.end(object);
		}
		const chunks = [];
		for await (const chunk of req) chunks.push(chunk);
		if (req.method === 'PUT')
			objects.set(req.url.split('?')[0], Buffer.concat(chunks));
		if (req.method === 'DELETE') objects.delete(req.url.split('?')[0]);
		res.end();
	});
	Object.assign(process.env, {
		NODE_ENV: 'test',
		DB_USER: 'tester',
		DB_PASSWORD: 'unused',
		DB_HOST: directory,
		DB_PORT: '5432',
		DATABASE: 'postgres',
		LOCAL_FRONTEND_URL: 'http://localhost:3000',
		JWT_SECRET: 'test-only',
		S3_ENDPOINT: await listen(storage),
		S3_BUCKET_NAME: 'test-bucket',
		S3_REGION: 'us-east-1',
		S3_ACCESS_KEY_ID: 'fixture',
		S3_SECRET_ACCESS_KEY: 'fixture',
	});
	const database = await import('../db.js');
	db = database.db;
	await database.initializeDatabase();
	const { createApp } = await import('../app.js');
	server = createServer(createApp());
	api = (await listen(server)) + '/api';
});
after(async () => {
	await db?.end();
	storage?.close();
	server?.close();
	if (started)
		execFileSync('pg_ctl', ['-D', cluster, '-m', 'fast', '-w', 'stop']);
	if (directory) await rm(directory, { recursive: true, force: true });
});

function client() {
	let cookie = '';
	return async (path, status = 200, method = 'GET', body) => {
		const form = body instanceof FormData;
		const response = await fetch(api + path, {
			method,
			headers: {
				cookie,
				...(form ? {} : { 'content-type': 'application/json' }),
			},
			body: form ? body : JSON.stringify(body),
		});
		const data = await response.text();
		if (status === null) return response.status;
		assert.equal(
			response.status,
			status,
			method + ' ' + path + ' ' + data.slice(0, 200),
		);
		if (response.headers.has('set-cookie'))
			cookie = response.headers.get('set-cookie').split(';')[0];
		return data ? JSON.parse(data) : null;
	};
}
const image = new Blob(
	[
		Buffer.from(
			'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
			'base64',
		),
	],
	{ type: 'image/png' },
);
async function account(login) {
	const call = client();
	const password = 'sample-password';
	await call('/auth/sign_up', 201, 'POST', {
		login,
		password,
		passwordConfirmation: password,
	});
	const session = await call('/auth/sign_in', 200, 'POST', { login, password });
	assert.ok(session.channelId);
	return { call, id: session.channelId };
}

function channelForm(name) {
	const form = new FormData();
	form.set('name', name);
	form.set('description', 'channel');
	form.set('userId', '999');
	form.set('avatarFile', image, 'avatar.png');
	form.set('bannerFile', image, 'banner.png');
	return form;
}

test('migration preserves long names and removes the old channel uniqueness constraint', async () => {
	const { initializeDatabase } = await import('../db.js');
	const login = 'x'.repeat(60);
	await db.query(`ALTER TABLE users DROP CONSTRAINT users_login_length;
		ALTER TABLE channels DROP CONSTRAINT channels_name_length;
		ALTER TABLE channels ADD UNIQUE (name)`);
	const { default: bcrypt } = await import('bcrypt');
	await db.query(
		`WITH legacy AS (
			INSERT INTO users (login, password) VALUES ($1, $2) RETURNING id, login
		) INSERT INTO channels ("userId", name) SELECT id, login FROM legacy`,
		[login, await bcrypt.hash('sample-password', 4)],
	);
	await initializeDatabase();
	await initializeDatabase();
	const call = client();
	await call('/auth/sign_in', 200, 'POST', { login, password: 'sample-password' });
	assert.equal((await call('/me/channels'))[0].name, login);
});

test('registration creates one active channel and applies the same name limit to both forms', async () => {
	const login = '𐐀'.repeat(50);
	const { call, id } = await account('  ' + login + '  ');
	const channels = await call('/me/channels');
	assert.equal(channels.length, 1);
	assert.equal(channels[0].id, id);
	assert.equal(channels[0].name, login);
	assert.equal(channels[0].description, '');
	assert.equal(channels[0].avatarUrl, null);
	assert.equal(channels[0].bannerUrl, null);
	const password = 'sample-password';
	const details = { login, password, passwordConfirmation: password };
	await call('/auth/sign_up', 409, 'POST', details);
	await call('/auth/sign_up', 400, 'POST', { ...details, login: login + 'x' });
	await call('/channels', 400, 'POST', channelForm(login + 'x'));
	await call('/channels', 201, 'POST', channelForm(login));
	assert.equal((await call('/me/channels')).length, 2);
});

test('manual channel creation requires only a name and handles each image independently', async () => {
	const { call } = await account('channels');
	const form = new FormData();
	form.set('name', '   ');
	await call('/channels', 400, 'POST', form);
	form.set('name', '  Studio  ');
	const size = objects.size;
	const { id } = await call('/channels', 201, 'POST', form);
	assert.equal((await call('/auth/check_token')).channelId, id);
	const channel = await call('/channels/' + id);
	assert.equal(channel.name, 'Studio');
	assert.equal(channel.description, '');
	assert.equal(channel.avatarUrl, null);
	assert.equal(channel.bannerUrl, null);
	assert.equal(objects.size, size);

	form.set('description', 'x'.repeat(1001));
	await call('/channels', 400, 'POST', form);
	form.set('description', '  About  ');
	form.set('avatarFile', image.slice(0, 12, 'image/png'), 'broken.png');
	await call('/channels', 415, 'POST', form);
	for (const field of ['avatarFile', 'bannerFile']) {
		form.set(field, image, 'picture.png');
		const { id } = await call('/channels', 201, 'POST', form);
		const created = await call('/channels/' + id);
		assert.equal(created.description, 'About');
		assert.equal(
			created.avatarUrl,
			field === 'avatarFile' ? '/media/avatars/' + id : null,
		);
		assert.equal(
			created.bannerUrl,
			field === 'bannerFile' ? '/media/banners/' + id : null,
		);
		form.delete(field);
	}
	assert.equal(objects.size, size + 2);
});

test('Guest can read public content. Private content and mutations require ownership', async () => {
	const guest = client();
	const { call: owner, id: initial } = await account('creator');
	const { id } = await owner('/channels', 201, 'POST', channelForm('creator'));
	assert.equal((await owner('/auth/check_token')).channelId, id);
	assert.deepEqual(
		(await owner('/me/channels')).map((channel) => channel.id),
		[initial, id],
	);
	const { call: viewer, id: other } = await account('viewer');
	const channel = '/channels/' + id;
	const page = '?page=1&limit=30';
	const upload = channel + '/videos/upload';
	await guest(upload, 401, 'POST');
	await viewer(upload, 403, 'POST');
	const form = new FormData();
	form.set('title', 'Sample');
	form.set('description', 'Description');
	form.set('previewFile', image, 'preview.png');
	await owner(upload, 400, 'POST', form);
	form.set('videoFile', new Blob(['bad'], { type: 'video/webm' }), 'bad.webm');
	await owner(upload, 415, 'POST', form);
	const bytes = await readFile(new URL('fixtures/tiny.webm', import.meta.url));
	form.set(
		'videoFile',
		new Blob([bytes], { type: 'video/webm' }),
		'sample.webm',
	);
	const invalidPng = image.slice(0, 12, 'image/png');
	form.set('previewFile', invalidPng, 'broken.png');
	await owner(upload, 415, 'POST', form);
	// One blue pixel and two red pixels.
	const preview = await sharp(
		Buffer.from(
			'iVBORw0KGgoAAAANSUhEUgAAAAMAAAABCAIAAACUgoPjAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAEklEQVQImWNgYPj/n4HhPwMDAA/6Av6ziihzAAAAAElFTkSuQmCC',
			'base64',
		),
	)
		.resize(1500, 500, { kernel: 'nearest' })
		.withMetadata()
		.png()
		.toBuffer();
	form.set(
		'previewFile',
		new Blob([preview], { type: 'image/png' }),
		'preview.png',
	);
	const { id: video, accentColor } = await owner(upload, 201, 'POST', form);
	assert.equal(accentColor, '#ff0000');
	const stored = await db.query(
		'SELECT "accentColor" FROM videos WHERE id=$1',
		[video],
	);
	assert.equal(stored.rows[0].accentColor, accentColor);
	const path = '/videos/' + video;
	const detail = await guest(path);
	assert.equal(detail.accentColor, accentColor);
	assert.equal(detail.isLiked, false);
	assert.equal(detail.likesCount, 0);
	assert.equal(detail.channel.name, 'creator');
	assert.equal(detail.previewUrl, '/media/previews/' + video);
	assert.equal(detail.channel.avatarUrl, '/media/avatars/' + id);
	const banner = (await guest(channel)).bannerUrl;
	assert.equal(banner, '/media/banners/' + id);
	for (const url of [detail.previewUrl, detail.channel.avatarUrl, banner]) {
		const response = await fetch(api + url);
		assert.equal(response.status, 200);
		assert.equal(response.headers.get('content-type'), 'image/webp');
		const metadata = await sharp(await response.arrayBuffer()).metadata();
		assert.equal(metadata.format, 'webp');
		assert.equal(metadata.width, url === detail.previewUrl ? 1280 : 1);
		assert.equal(metadata.exif, undefined);
	}
	await guest(detail.previewUrl, 200, 'HEAD');
	await guest('/media/videos/' + video, 404);
	const media = new URL(detail.videoUrl);
	assert.ok(media.searchParams.has('X-Amz-Signature'));
	assert.deepEqual(objects.get(media.pathname), bytes);
	assert.equal((await guest(channel)).videosCount, 1);
	const feed = await guest('/videos' + page);
	assert.equal(feed.items[0].videoUrl, undefined);
	assert.equal(feed.items[0].id, video);
	assert.equal(feed.items[0].accentColor, accentColor);
	assert.equal(feed.items[0].previewUrl, detail.previewUrl);
	assert.equal(feed.items[0].channelAvatar, detail.channel.avatarUrl);
	await guest('/videos?page=1&limit=1000', 400);
	await guest(path, 401, 'DELETE');
	await viewer(path, 404, 'DELETE');
	await viewer(channel + path + '/visibility', 403, 'PATCH', {
		visibility: 'private',
	});
	await viewer(channel + '/history' + page, 403);
	await viewer(path + '/stats?metricType=view', 404);
	const my = '/channels/' + other;
	await viewer(my + path + '/like', 204, 'POST');
	await viewer(my + path + '/watchLater', 204, 'POST');
	await viewer(my + path + '/history', 204, 'POST');
	await viewer(my + path + '/history', 204, 'POST');
	assert.equal((await viewer(my + '/history' + page)).totalItems, 1);
	assert.equal((await viewer(path)).views, 2);
	const end = Date.now() + 1000;
	const stats = (step, count) =>
		'?startDate=' +
		new Date(end - step * count).toISOString() +
		'&endDate=' +
		new Date(end).toISOString();
	const hours = await owner(
		path + '/stats' + stats(3600000, 24) + '&metricType=view&granularity=hour',
	);
	assert.equal(hours.length, 24);
	assert.equal(hours[23].value, 2);
	assert.equal(hours[22].value, 0);
	assert.equal(
		new Date(hours[1].timestamp) - new Date(hours[0].timestamp),
		3600000,
	);
	const days = await owner(
		path + '/stats' + stats(86400000, 7) + '&metricType=like&granularity=day',
	);
	assert.equal(days.length, 7);
	assert.equal(days[6].value, 1);
	await owner(path + '/stats?metricType=view&granularity=invalid', 400);
	const liked = await viewer(path);
	assert.equal(liked.isLiked, true);
	assert.equal(liked.likesCount, 1);
	assert.equal((await owner(channel + '/my-videos' + page)).items[0].likesCount, 1);
	const guestDetail = await guest(path);
	assert.equal(guestDetail.isLiked, false);
	assert.equal(guestDetail.likesCount, 1);
	await viewer(my + path + '/dislike', 204, 'POST');
	assert.equal((await guest(path)).likesCount, 0);
	assert.equal((await owner(channel + '/my-videos' + page)).items[0].likesCount, 0);
	await viewer(my + path + '/like', 204, 'POST');
	await viewer('/subscriptions', 201, 'POST', {
		subscriberChannelId: other,
		subscribeToChannelId: id,
	});
	assert.ok((await viewer(my + '/subscribed' + page)).items[0].createdAt);
	const body = { videoId: video, channelId: other, text: 'comment' };
	const parent = await viewer('/comments', 201, 'POST', body);
	const reply = await viewer('/comments', 201, 'POST', {
		...body,
		parentCommentId: parent.id,
	});
	assert.equal(reply.parentRepliesCount, 1);
	await viewer('/comments', 400, 'POST', {
		...body,
		parentCommentId: reply.id,
	});
	await viewer('/comments', 400, 'POST', { ...body, text: ' '.repeat(5) });
	await viewer('/comments', 400, 'POST', { ...body, text: 'x'.repeat(5001) });
	assert.equal(
		(await guest('/comments/' + video + page)).items[0].repliesCount,
		1,
	);
	const thread = '/comments/' + parent.id + '/replies';
	assert.equal((await guest(thread)).length, 1);
	const second = await viewer('/comments', 201, 'POST', {
		...body,
		text: '  second  ',
		parentCommentId: parent.id,
	});
	assert.equal(second.parentRepliesCount, 2);
	const firstPage = await guest(thread + '?page=1&limit=1');
	assert.equal(firstPage.totalPages, 2);
	assert.equal(firstPage.totalItems, 2);
	assert.equal(firstPage.items.length, 1);
	assert.equal(firstPage.items[0].id, second.id);
	assert.equal(firstPage.items[0].parentCommentId, parent.id);
	assert.equal(firstPage.items[0].text, 'second');
	assert.equal(firstPage.items[0].channel.id, other);
	assert.equal(firstPage.items[0].repliesCount, undefined);
	assert.equal((await guest(thread + '?page=2&limit=1')).items[0].id, reply.id);
	assert.deepEqual((await guest(thread + '?page=3&limit=1')).items, []);
	await guest(thread + '?page=1', 400);
	await guest(thread + '?page=1&limit=101', 400);
	await db.query('UPDATE videos SET "allowComments"=false WHERE id=$1', [
		video,
	]);
	await guest(thread + page, 403);
	await guest('/comments/' + video + page, 403);
	await viewer('/comments', 403, 'POST', body);
	await db.query('UPDATE videos SET "allowComments"=true WHERE id=$1', [video]);
	await owner(channel + path + '/visibility', 204, 'PATCH', {
		visibility: 'private',
	});
	await guest(detail.previewUrl, 404);
	await guest(detail.previewUrl, 404, 'HEAD');
	const privatePreview = new URL((await owner(path)).previewUrl);
	assert.ok(privatePreview.searchParams.has('X-Amz-Signature'));
	await guest(path, 404);
	await viewer(path, 404);
	await guest(thread, 404);
	await viewer('/comments', 404, 'POST', body);
	for (const list of [
		'/videos',
		channel + '/videos',
		my + '/liked',
		my + '/watchLater',
		my + '/history',
		my + '/subscribed',
	]) {
		const result = await viewer(list + page);
		assert.deepEqual(result.items, []);
		assert.equal(result.totalItems, 0);
	}
	assert.equal(
		(await owner(channel + '/my-videos' + page)).items[0].visibility,
		'private',
	);
	assert.equal((await owner(path)).id, video);
	await owner(path, 204, 'DELETE');
	await owner(channel, 204, 'DELETE');
	assert.equal((await owner('/auth/check_token')).channelId, initial);
	await owner('/channels/' + initial, 409, 'DELETE');
	assert.equal((await owner('/auth/check_token')).channelId, initial);
	await owner('/auth/sign_out', 204, 'POST');
	assert.equal(await owner('/auth/check_token'), null);
});

test('concurrent deletions leave one channel', async () => {
	const { call, id } = await account('concurrent');
	const extra = await call('/channels', 201, 'POST', channelForm('extra'));
	const statuses = await Promise.all(
		[id, extra.id].map(channelId => call('/channels/' + channelId, null, 'DELETE')),
	);
	assert.deepEqual(statuses.sort(), [204, 409]);
	assert.equal((await call('/me/channels')).length, 1);
});

test('selection only accepts owned channels and deletion chooses a valid fallback', async () => {
	const { call, id } = await account('switcher');
	const { call: second } = await account('other');
	const form = channelForm('another channel');
	const { id: additional } = await call('/channels', 201, 'POST', form);
	assert.equal((await call('/auth/check_token')).channelId, additional);
	await second('/channels/select/' + id, 403, 'POST');
	await call('/channels/select/' + id, 200, 'POST');
	assert.equal((await call('/auth/check_token')).channelId, id);
	await call('/channels/' + id, 204, 'DELETE');
	assert.equal((await call('/auth/check_token')).channelId, additional);
	// Force an insert failure for both registration and media upload.
	await db.query("CREATE UNIQUE INDEX test_conflict ON channels (name) WHERE name = 'another channel'");
	const size = objects.size;
	try {
		await call('/channels', 409, 'POST', form);
		await call('/auth/sign_up', 409, 'POST', {
			login: 'another channel',
			password: 'sample-password',
			passwordConfirmation: 'sample-password',
		});
	} finally {
		await db.query('DROP INDEX test_conflict');
	}
	assert.equal(
		objects.size,
		size,
		'temporary objects are removed when the insert fails',
	);
	// Retrying succeeds only if registration rolled back the user too.
	await account('another channel');
});

test('session and protected endpoints handle absent or expired cookies', async () => {
	const guest = client();
	assert.equal(await guest('/auth/check_token'), null);
	await guest('/me/channels', 401);
	await guest('/channels', 401, 'POST');
	await guest('/comments', 401, 'POST', {});
	await guest('/subscriptions', 401, 'POST', {});
	const result = await fetch(api + '/auth/check_token', {
		headers: { cookie: 'authToken=expired' },
	});
	assert.equal(await result.json(), null);
	assert.match(result.headers.get('set-cookie'), /Expires=Thu, 01 Jan 1970/);
});

test('public channel videos are sorted before pagination', async () => {
	const { id } = await account('sorting');
	await db.query(
		`INSERT INTO videos ("channelId", title, "videoUrl", "accentColor", views, "createdAt", visibility)
		 VALUES ($1,'First','clip','#808080',10,'2025-01-01','public'),
		        ($1,'Popular','clip','#808080',50,'2025-01-02','public'),
		        ($1,'Latest','clip','#808080',10,'2025-01-03','public'),
		        ($1,'Hidden','clip','#808080',90,'2025-01-04','private')`,
		[id],
	);
	const guest = client();
	const path = `/channels/${id}/videos?limit=2`;
	const titles = async (sort, page = 1) => {
		const result = await guest(`${path}&page=${page}${sort ? '&sort=' + sort : ''}`);
		assert.equal(result.totalItems, 3);
		return result.items.map(video => video.title);
	};
	assert.deepEqual(await titles(), ['Latest', 'Popular']);
	assert.deepEqual(await titles('new'), ['Latest', 'Popular']);
	assert.deepEqual(await titles('popular'), ['Popular', 'Latest']);
	assert.deepEqual(await titles('popular', 2), ['First']);
	assert.deepEqual(await titles('old'), ['First', 'Popular']);
	await guest(path + '&page=1&sort=unknown', 400);
});

test('public search ranks literal, case-insensitive matches before pagination', async () => {
	const { id, call } = await account('searcher');
	await db.query(
		`INSERT INTO channels ("userId", name)
		 SELECT "userId", unnest(ARRAY['Канал про Лес', 'Лес']) FROM channels WHERE id=$1`,
		[id],
	);
	await db.query(
		`INSERT INTO videos ("channelId", title, description, "videoUrl", "accentColor", visibility)
		 VALUES ($1,'Лес',NULL,'clip','#808080','public'),
		        ($1,'Лес зимой','100%_','clip','#808080','public'),
		        ($1,'Прогулка','В лесу','clip','#808080','public'),
		        ($1,'Лес ночью','Лес','clip','#808080','private')`,
		[id],
	);
	const guest = client();
	const videos = '/videos?q=%20лЕС%20&limit=2&page=';
	const first = await guest(videos + '1');
	assert.equal(first.totalItems, 3);
	assert.equal(first.totalPages, 2);
	assert.deepEqual(first.items.map(v => v.title), ['Лес', 'Лес зимой']);
	assert.deepEqual((await call(videos + '2')).items.map(v => v.title), ['Прогулка']);
	const literal = await guest('/videos?q=%25_&page=1&limit=10');
	assert.deepEqual(literal.items.map(v => v.title), ['Лес зимой']);
	const channels = '/channels?q=лес&limit=1&page=';
	const result = await guest(channels + '1');
	assert.equal(result.totalItems, 2);
	assert.equal(result.items[0].name, 'Лес');
	assert.equal(result.items[0].subscribersCount, 0);
	assert.equal(result.items[0].avatarUrl, null);
	assert.equal((await guest(channels + '2')).items[0].name, 'Канал про Лес');
	for (const resource of ['videos', 'channels']) {
		const path = '/' + resource + '?page=1&limit=10&q=';
		assert.equal((await guest(path + 'missing-search-term')).totalItems, 0);
		await guest(path + '%20', 400);
		await guest(path + 'one&q=two', 400);
	}
});

test('migration invalidates legacy colors once and preserves calculated accents on restart', async () => {
	const { initializeDatabase } = await import('../db.js');
	const { id } = await account('migration');
	await db.query(
		'ALTER TABLE videos RENAME COLUMN "accentColor" TO "dominantColor"',
	);
	const {
		rows: [video],
	} = await db.query(
		`INSERT INTO videos ("channelId", title, "videoUrl", "dominantColor")
		 VALUES ($1,'Legacy','videos/test','#ffffff') RETURNING id`,
		[id],
	);
	await initializeDatabase();
	const read = () => client()('/videos/' + video.id);
	assert.equal((await read()).accentColor, '#808080');
	await assert.rejects(
		db.query('UPDATE videos SET "accentColor"=NULL WHERE id=$1', [video.id]),
		{ code: '23502' },
	);
	await db.query('UPDATE videos SET "accentColor"=$1 WHERE id=$2', [
		'#123456',
		video.id,
	]);
	await initializeDatabase();
	assert.equal((await read()).accentColor, '#123456');
});

test('backfill processes missing colors before enforcing NOT NULL', async () => {
	const { id } = await account('backfill');
	const key = 'previews/legacy';
	objects.set(
		'/test-bucket/' + key,
		await sharp({
			create: { width: 4, height: 4, channels: 3, background: '#ff0000' },
		})
			.webp({ lossless: true })
			.toBuffer(),
	);
	await db.query('ALTER TABLE videos ALTER COLUMN "accentColor" DROP NOT NULL');
	const {
		rows: [video],
	} = await db.query(
		`INSERT INTO videos ("channelId", title, "videoUrl", "previewUrl")
		 VALUES ($1,'Backfill','videos/test',$2) RETURNING id`,
		[id, key],
	);
	const read = () => client()('/videos/' + video.id);
	assert.equal((await read()).accentColor, '#808080');
	await promisify(execFile)(process.execPath, ['scripts/backfill-colors.js']);
	assert.equal((await read()).accentColor, '#ff0000');
	await assert.rejects(
		db.query('UPDATE videos SET "accentColor"=NULL WHERE id=$1', [video.id]),
		{ code: '23502' },
	);
});

test('FFmpeg fast start moves the MP4 index before media data', async (context) => {
	const { fastStart } = await import('../utils/uploads.js');
	try {
		execFileSync(process.env.QT_FASTSTART_PATH || 'qt-faststart', [], {
			stdio: 'ignore',
		});
	} catch (error) {
		if (error.code === 'ENOENT')
			return context.skip('qt-faststart is optional');
	}
	const path = join(directory, 'sample.mp4');
	const header = Buffer.from('000000106674797069736f6d00000000', 'hex');
	const data = Buffer.from('0000000c6d64617401020304', 'hex');
	const index = Buffer.from('000000106d6f6f760000000866726565', 'hex');
	await writeFile(path, Buffer.concat([header, data, index]));
	await fastStart({ path, mimetype: 'video/mp4' });
	assert.deepEqual(await readFile(path), Buffer.concat([header, index, data]));
});

test('smart search and history respect public and account boundaries', async () => {
	const { id, call } = await account('smartsearch');
	const other = (await account('othersearch')).call;
	await db.query(
		`INSERT INTO videos ("channelId",title,"videoUrl","accentColor",visibility)
	SELECT $1,title,'clip','#808080','public' FROM unnest(ARRAY['Minecraft survival','Уроки JavaScript','Обзор нового iPhone','Привет','Машины','Москва','Книгами']) title`,
		[id],
	);
	const guest = client();
	for (const [q, title] of Object.entries({
		майнкрафт: 'Minecraft survival',
		minecrfat: 'Minecraft survival',
		'js уроки': 'Уроки JavaScript',
		'новый айфон': 'Обзор нового iPhone',
		ghbdtn: 'Привет',
		авто: 'Машины',
		moskva: 'Москва',
		книги: 'Книгами',
	})) {
		const results = await guest(
			'/videos?page=1&limit=10&q=' + encodeURIComponent(q),
		);
		assert.equal(results.items[0]?.title, title, q);
	}
	assert.equal(
		(await guest('/search/suggestions?q=майнкр')).videos[0].title,
		'Minecraft survival',
	);
	assert.equal(
		(await guest('/videos?page=1&limit=10&literal=1&q=minecrfat')).totalItems,
		0,
	);
	const hints = await guest('/search/suggestions?q=mine');
	assert.equal(hints.videos[0].title, 'Minecraft survival');
	assert.ok(
		!(await guest('/search/suggestions?q=лес')).videos.some(
			v => v.title === 'Лес ночью',
		),
	);
	const path = '/search/history';
	await guest(path, 401);
	for (const term of ['Minecraft', 'minecraft'])
		await call(path, 204, 'POST', { term });
	const history = await call(path);
	assert.equal(history.length, 1);
	await other(path + '/' + history[0].id, 204, 'DELETE');
	assert.deepEqual(await call(path), history);
	await call(path, 204, 'DELETE');
	assert.deepEqual(await call(path), []);
});
