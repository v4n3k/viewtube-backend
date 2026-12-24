import { test } from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { extractAccentColor } from '../utils/accentColor.js';

async function accent(pixels) {
	const input = await sharp(Buffer.from(pixels.flat()), {
		raw: { width: pixels.length, height: 1, channels: 4 },
	})
		.png()
		.toBuffer();
	return extractAccentColor(input);
}

test('a saturated blue detail wins over a neutral background and a smaller green detail', async () => {
	const blue = [0, 56, 255, 255];
	const pixels = [
		...Array(70).fill([255, 255, 255, 255]),
		...Array(12).fill([0, 0, 0, 255]),
		...Array(10).fill(blue),
		...Array(8).fill([0, 220, 130, 255]),
	];
	assert.equal(await accent(pixels), '#0038ff');
});

test('grayscale previews stay neutral even with hidden RGB or isolated color noise', async () => {
	const pixels = [
		...Array(100).fill([255, 0, 0, 0]),
		...Array(80).fill([255, 255, 255, 255]),
		...Array(80).fill([0, 0, 0, 255]),
	];
	assert.equal(await accent(pixels), '#808080');
	const data = Buffer.alloc(40 * 40 * 3);
	data[0] = 255;
	const image = await sharp(data, {
		raw: { width: 40, height: 40, channels: 3 },
	})
		.png()
		.toBuffer();
	assert.equal(await extractAccentColor(image), '#808080');
});
