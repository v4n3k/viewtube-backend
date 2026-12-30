import {
	DeleteObjectCommand,
	GetObjectCommand,
	PutObjectCommand,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import ffprobe from '@ffprobe-installer/ffprobe';
import multer from 'multer';
import sharp from 'sharp';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { open, rename, rm, stat, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { promisify } from 'node:util';
import { extractAccentColor } from './accentColor.js';
import { s3 } from '../config/s3.js';
import { ApiError, env, handleError } from './utils.js';

const imageLimit = 15 * 1024 * 1024;
const videoLimit = 800 * 1024 * 1024;
const imageTypes = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];
const imageWidths = { avatarFile: 512, bannerFile: 2560, previewFile: 1280 };
const formats = {
	'video/mp4': 'mov',
	'video/webm': 'matroska',
	'video/quicktime': 'mov',
	'video/mov': 'mov',
	'video/avi': 'avi',
	'video/x-msvideo': 'avi',
	'video/x-ms-wmv': 'asf',
	'video/wmv': 'asf',
};
const videoTypes = Object.keys(formats);

export function uploadFiles(fields, controller, { required = true } = {}) {
	const upload = multer({
		dest: tmpdir(),
		limits: {
			fileSize: fields.includes('videoFile') ? videoLimit : imageLimit,
			files: fields.length,
			fields: 4,
			fieldSize: 8192,
			parts: 8,
		},
		fileFilter(req, file, done) {
			const types = file.fieldname === 'videoFile' ? videoTypes : imageTypes;
			done(
				types.includes(file.mimetype)
					? null
					: new ApiError(415, 'Unsupported media type'),
				true,
			);
		},
	}).fields(fields.map((name) => ({ name, maxCount: 1 })));
	return [
		upload,
		handleError(async (req, res) => {
			const files = Object.values(req.files ?? {}).flat();
			try {
				if (required && fields.some((field) => !req.files?.[field]?.length))
					throw new ApiError(400, 'Missing required file');
				for (const file of files)
					if (file.fieldname !== 'videoFile') await validateImage(file);
				await controller(req, res);
			} finally {
				await Promise.allSettled(files.map((file) => unlink(file.path)));
			}
		}),
	];
}

async function validateImage(file) {
	if (file.size > imageLimit) throw new ApiError(413, 'Image too large');
	const handle = await open(file.path, 'r');
	const header = Buffer.alloc(12);
	try {
		await handle.read(header, 0, 12, 0);
	} finally {
		await handle.close();
	}
	const matches = {
		'image/jpeg': header.subarray(0, 3).toString('hex') === 'ffd8ff',
		'image/png': header.subarray(0, 8).toString('hex') === '89504e470d0a1a0a',
		'image/gif': ['GIF89a', 'GIF87a'].includes(header.toString('ascii', 0, 6)),
		'image/webp':
			header.toString('ascii', 0, 4) === 'RIFF' &&
			header.toString('ascii', 8, 12) === 'WEBP',
	};
	if (!matches[file.mimetype]) throw new ApiError(415, 'Invalid image');
}

async function prepareImage(file) {
	const width = imageWidths[file.fieldname];
	try {
		const buffer = await sharp(file.path, {
			animated: true,
			limitInputPixels: 64_000_000,
		})
			.autoOrient()
			.resize(width, width, { fit: 'inside', withoutEnlargement: true })
			.webp({ quality: 85 })
			.toBuffer();
		if (buffer.length > imageLimit) throw new ApiError(413, 'Image too large');
		return { buffer, size: buffer.length, mimetype: 'image/webp' };
	} catch (error) {
		if (error instanceof ApiError) throw error;
		throw new ApiError(415, 'Invalid or unsupported image');
	}
}

export async function fastStart(file) {
	if (formats[file.mimetype] !== 'mov') return;
	const output = file.path + '.faststart';
	try {
		await promisify(execFile)(
			process.env.QT_FASTSTART_PATH || 'qt-faststart',
			[file.path, output],
			{ timeout: 60_000 },
		);
		const { size } = await stat(output);
		if (!size || size > videoLimit) return;
		await rename(output, file.path);
		file.size = size;
	} catch (error) {
		if (error.code !== 'ENOENT')
			console.warn('Skipping fast start:', error.code);
	} finally {
		await rm(output, { force: true });
	}
}

export async function videoDuration(file) {
	try {
		const { stdout } = await promisify(execFile)(
			process.env.FFPROBE_PATH || ffprobe.path,
			[
				'-v',
				'error',
				'-protocol_whitelist',
				'file',
				'-f',
				formats[file.mimetype],
				'-select_streams',
				'V:0',
				'-show_entries',
				'stream=codec_name:format=duration',
				'-of',
				'json',
				file.path,
			],
			{ timeout: 30000 },
		);
		const data = JSON.parse(stdout);
		const duration = Number(data.format.duration);
		if (!data.streams?.length || !Number.isFinite(duration) || duration <= 0)
			throw new Error('Invalid video');
		return Math.max(1, Math.floor(duration));
	} catch (error) {
		if (error.code === 'ENOENT' || error.code === 'EACCES') throw error;
		throw new ApiError(415, 'Invalid or unsupported video');
	}
}

// Store keys, not temporary credentials. Older records contain absolute S3 locations.
function mediaKey(value) {
	const bucket = env('S3_BUCKET_NAME');
	if (!/^https?:\/\//.test(value)) return value;
	const url = new URL(value);
	const path = decodeURIComponent(url.pathname.slice(1));
	if (path.startsWith(bucket + '/')) return path.slice(bucket.length + 1);
	if (url.hostname.startsWith(bucket + '.')) return path;
	return null;
}

export async function storedAccentColor(value) {
	const { body } = await readImage(value);
	return extractAccentColor(await body.transformToByteArray());
}

export function publicImageUrl(kind, id, value) {
	if (!value || !mediaKey(value)) return value;
	return `/media/${kind}/${id}`;
}

export async function readImage(value) {
	const key = mediaKey(value);
	if (!key) throw new ApiError(404, 'Image not found');
	const { Body, ContentType, ContentLength } = await s3.send(
		new GetObjectCommand({ Bucket: env('S3_BUCKET_NAME'), Key: key }),
	);
	if (
		!imageTypes.includes(ContentType) ||
		!ContentLength ||
		ContentLength > imageLimit
	) {
		Body.destroy();
		throw new ApiError(415, 'Invalid image');
	}
	return { body: Body, type: ContentType, size: ContentLength };
}

export function mediaUrl(value) {
	if (!value) return null;
	const key = mediaKey(value);
	if (!key) return value;
	const bucket = env('S3_BUCKET_NAME');
	return getSignedUrl(s3, new GetObjectCommand({ Bucket: bucket, Key: key }), {
		expiresIn: 3600,
	});
}

export async function storeMedia(entries, save) {
	const bucket = env('S3_BUCKET_NAME');
	const keys = [];
	try {
		for (const [prefix, source] of entries) {
			// Keep the callback arguments aligned when only one image is supplied.
			if (!source) {
				keys.push(null);
				continue;
			}
			const file =
				source.fieldname === 'videoFile' ? source : await prepareImage(source);
			const key =
				prefix +
				'/' +
				randomUUID() +
				(file.mimetype === 'video/webm'
					? '.webm'
					: file.mimetype === 'video/mp4'
						? '.mp4'
						: '');
			await s3.send(
				new PutObjectCommand({
					// Use the bucket's private default, including when object ACLs are disabled.
					ContentLength: file.size,
					Bucket: bucket,
					Key: key,
					Body: file.buffer ?? createReadStream(file.path),
					ContentType: file.mimetype,
				}),
			);
			keys.push(key);
		}
		return await save(...keys);
	} catch (error) {
		await Promise.allSettled(
			keys.filter(Boolean).map((Key) =>
				s3.send(new DeleteObjectCommand({ Bucket: bucket, Key })),
			),
		);
		throw error;
	}
}
