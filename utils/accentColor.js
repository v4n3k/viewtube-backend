import { oklch } from 'culori';
import sharp from 'sharp';

const hueCount = 16;

export async function extractAccentColor(input) {
	const pixels = await sharp(input, { limitInputPixels: 64_000_000 })
		.resize(160, 160, { fit: 'inside', withoutEnlargement: true })
		.toColourspace('srgb')
		.ensureAlpha()
		.raw()
		.toBuffer();

	// Group similar hues even when shadows and highlights differ.
	const hues = Array.from({ length: hueCount }, () => ({
		count: 0,
		chroma: 0,
		r: 0,
		g: 0,
		b: 0,
	}));
	let visible = 0;
	for (let i = 0; i < pixels.length; i += 4) {
		if (pixels[i + 3] < 128) continue;
		visible++;
		const r = pixels[i],
			g = pixels[i + 1],
			b = pixels[i + 2];
		const { c, h } = oklch({ mode: 'rgb', r: r / 255, g: g / 255, b: b / 255 });
		if (c < 0.04) continue;
		const hue = hues[Math.round((h * hueCount) / 360) % hueCount];
		hue.count++;
		hue.chroma += c;
		hue.r += r * c;
		hue.g += g * c;
		hue.b += b * c;
	}

	let best;
	let bestScore = 0;
	for (const hue of hues) {
		// Ignore small specks. Score by mean chroma times sqrt(area).
		if (!hue.count || hue.count < visible * 0.005) continue;
		const score = hue.chroma / Math.sqrt(hue.count);
		if (score > bestScore) {
			best = hue;
			bestScore = score;
		}
	}
	if (!best) return '#808080';
	const rgb = [best.r, best.g, best.b].map((value) =>
		Math.round(value / best.chroma),
	);
	return '#' + Buffer.from(rgb).toString('hex');
}
