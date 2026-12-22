import { S3Client } from '@aws-sdk/client-s3';
import { env } from '../utils/utils.js';
const endpoint = env('S3_ENDPOINT');
export const s3 = new S3Client({
	endpoint: /^https?:\/\//.test(endpoint) ? endpoint : 'https://' + endpoint,
	region: env('S3_REGION'),
	forcePathStyle: true,
	credentials: {
		accessKeyId: env('S3_ACCESS_KEY_ID'),
		secretAccessKey: env('S3_SECRET_ACCESS_KEY'),
	},
	requestChecksumCalculation: 'WHEN_REQUIRED',
});
