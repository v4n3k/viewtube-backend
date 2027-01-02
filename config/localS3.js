import { HeadBucketCommand } from '@aws-sdk/client-s3';
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { env } from '../utils/utils.js';
import { s3 } from './s3.js';

// Keep file data and metadata together in the ignored uploads directory.
export async function startLocalS3() {
	if (env('S3_ENDPOINT') !== 'http://127.0.0.1:8333')
		throw new Error(
			'Local SeaweedFS requires S3_ENDPOINT=http://127.0.0.1:8333',
		);
	const bucket = env('S3_BUCKET_NAME');
	const root = resolve('uploads/seaweedfs');
	const cwd = resolve(root, 'data');
	await mkdir(cwd, { recursive: true, mode: 0o700 });
	const child = spawn(
		resolve(root, 'bin/weed'),
		[
			'mini',
			'-dir=.',
			'-ip=127.0.0.1',
			'-ip.bind=127.0.0.1',
			'-master.port=9333',
			'-volume.port=9340',
			'-filer.port=8888',
			'-s3.port=8333',
			'-bucket=' + bucket,
			'-master.telemetry=false',
			'-webdav=false',
			'-admin.ui=false',
			'-admin.dataDir=.admin',
			'-admin.port.legacy=0',
			'-mq.broker=false',
			'-vector=false',
			'-s3.port.iceberg=0',
			'-s3.port.lance=0',
			'-s3.iam=false',
		],
		{
			cwd,
			stdio: ['ignore', 'inherit', 'inherit'],
			env: {
				HOME: process.env.HOME,
				PATH: process.env.PATH,
				TMPDIR: process.env.TMPDIR,
				AWS_ACCESS_KEY_ID: env('S3_ACCESS_KEY_ID'),
				AWS_SECRET_ACCESS_KEY: env('S3_SECRET_ACCESS_KEY'),
			},
		},
	);
	let stopping = false;
	function stop() {
		if (stopping) return;
		stopping = true;
		child.kill('SIGTERM');
	}
	process.once('exit', stop);
	for (const signal of ['SIGINT', 'SIGTERM', 'SIGUSR2'])
		process.once(signal, stop);
	child.once('error', (error) => {
		console.error('Cannot start local SeaweedFS:', error.message);
		process.exit(1);
	});
	child.once('exit', (code, signal) => {
		if (!stopping) console.error('Local SeaweedFS stopped:', signal ?? code);
		process.exit(stopping ? 0 : 1);
	});

	// mini creates the bucket asynchronously. Don't accept uploads until it exists.
	for (let attempt = 0; attempt < 60; attempt++) {
		try {
			await s3.send(new HeadBucketCommand({ Bucket: bucket }), {
				abortSignal: AbortSignal.timeout(1000),
			});
			return;
		} catch (error) {
			if (attempt === 59) throw error;
			await delay(250);
		}
	}
}
