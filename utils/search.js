import { ApiError } from './utils.js';

export function searchTerm(value) {
	if (
		typeof value !== 'string' ||
		!value.trim() ||
		value.includes('\0') ||
		value.trim().length > 255
	)
		throw new ApiError(400, 'Invalid search query');
	return value.trim();
}

const groups = [
	['minecraft', 'майнкрафт'],
	['javascript', 'js', 'джаваскрипт'],
	['iphone', 'айфон'],
	['gta5', 'gta 5', 'gta v', 'grand theft auto v', 'гта 5'],
	['авто', 'автомобиль', 'автомобили', 'машина', 'машины'],
	['кино', 'фильм', 'фильмы'],
	['музыка', 'музыкальный', 'music'],
	['урок', 'уроки', 'туториал', 'tutorial'],
	['футбол', 'football', 'soccer'],
	['нейросеть', 'ии', 'ai'],
	['обзор', 'review'],
	['python', 'питон', 'пайтон'],
];
const latin = "qwertyuiop[]asdfghjkl;'zxcvbnm,.";
const russian = 'йцукенгшщзхъфывапролджэячсмитьбю';

function variants(term) {
	const alternatives = new Set();
	if (/^[a-zа-я]{4,}( [a-zа-я]+)*$/u.test(term)) {
		const [from, to] = /[а-я]/.test(term) ? [russian, latin] : [latin, russian];
		alternatives.add([...term].map(c => to[from.indexOf(c)] ?? c).join(''));
	}
	const last = term.split(' ').at(-1);
	const padded = ' ' + term + ' ';
	const expanded = new Set([padded]);
	for (const group of groups) {
		const hit = group.find(word => padded.includes(' ' + word + ' '));
		const prefix =
			!hit && last.length >= 4 && group.some(word => word.startsWith(last));
		if (!hit && !prefix) continue;
		for (const source of [...expanded]) {
			for (const word of group) {
				const next = hit
					? source.replace(' ' + hit + ' ', ' ' + word + ' ')
					: source.slice(0, -last.length - 1) + word + ' ';
				expanded.add(next);
				if (expanded.size >= 12) break;
			}
			if (expanded.size >= 12) break;
		}
		if (expanded.size >= 12) break;
	}
	for (const phrase of expanded) alternatives.add(phrase.trim());
	alternatives.delete(term);
	return [...alternatives].slice(0, 12);
}

// SQL identifiers come from the catalog selection. User text is always bound.
// Keep the indexed candidate filters separate from the ranking expressions.
export function searchPlan(query, video) {
	const term = searchTerm(query.q).toLowerCase().replaceAll('ё', 'е');
	const column = video ? 'v.title' : 'c.name';
	const field = `vt_fold(${column})`;
	const roman = `vt_roman(${column})`;
	const params = [term];
	const candidates = [];
	const scores = [];
	function rank(condition, weight, filter = condition) {
		scores.push(`WHEN ${condition} THEN ${weight}`);
		if (filter) candidates.push(filter);
	}
	const ts = p => `plainto_tsquery('russian', ${p}::text COLLATE "und-x-icu")`;
	const smart = query.literal !== '1' && /^[\p{L}\p{N}\s]+$/u.test(term);
	const transliterate = smart && term.replace(/[ьъ\s]/g, '').length >= 3;
	const contains = `strpos(${field}, $1)>0`;
	rank(`${field} = $1`, 100, null);
	rank(`starts_with(${field}, $1)`, 90, null);
	rank(contains, 80, transliterate ? null : contains);
	if (smart) {
		const words = term.split(/\s+/);
		rank(`vt_words(${column}) @@ ${ts('$1')}`, 75);
		if (transliterate) rank(`${roman} LIKE '%' || vt_roman($1) || '%'`, 70);
		const descriptions = [];
		for (const alternative of variants(words.join(' '))) {
			const p = '$' + params.push(alternative);
			const match = `vt_words(${column}) @@ ${ts(p)}`;
			rank(match, 60);
			if (video) descriptions.push(`vt_words(v.description) @@ ${ts(p)}`);
		}
		if (words.length <= 8 && words.some(word => word.length >= 5)) {
			const conditions = words.map(word => {
				const p = '$' + params.push(word);
				if (word.length < 5) return `strpos(${field}, ${p})>0`;
				return `(vt_roman(${p}) <% ${roman} OR vt_roman(${p}) % ${roman})`;
			});
			rank(
				conditions.join(' AND '),
				`35 + 20 * word_similarity(vt_roman($1), ${roman})`,
			);
		}
		if (video) rank(`vt_words(v.description) @@ ${ts('$1')}`, 20);
		if (descriptions.length) rank(descriptions.join(' OR '), 18);
	}
	if (video) {
		const description = 'strpos(vt_fold(v.description), $1)>0';
		rank(
			description,
			15,
			transliterate
				? `(vt_roman(v.description) LIKE '%' || vt_roman($1) || '%') AND ${description}`
				: description,
		);
	}
	const tieBreak = video
		? 'v.views DESC NULLS LAST, v."createdAt" DESC, v.id DESC'
		: '"subscribersCount" DESC, c.id';
	return {
		params,
		where:
			(video ? "v.visibility='public' AND " : '') +
			'(' +
			candidates.join(' OR ') +
			')',
		order: `(CASE ${scores.join(' ')} ELSE 0 END) DESC, ${tieBreak}`,
	};
}
