// ABOUTME: Artist-name matching helpers for tools that filter Last.fm history by artist.
// ABOUTME: Exact case-insensitive matching, close-spelling keys, and "did you mean" suggestions for near misses.

const MIN_CONTAINED_NAME_LENGTH = 3

/** Canonical form used to compare artist names: Unicode NFC, trimmed, lower-cased. */
export function normalizeArtistName(name: string): string {
	return name.normalize('NFC').trim().toLowerCase()
}

/** True when both names are the same artist after normalisation. */
export function isSameArtist(a: string, b: string): boolean {
	return normalizeArtistName(a) === normalizeArtistName(b)
}

/**
 * A key that close spellings of one artist share: no case, accents, leading "the ", or punctuation, and "&" read as
 * "and". "The Paper Kites", "paper kites" and "Paper-Kites" share one. A name with no letters or digits left keys by
 * its normalised form, which still holds punctuation, so it can't collide with a real key.
 */
export function artistKey(name: string): string {
	const key = name
		.toLowerCase()
		.normalize('NFKD')
		.replace(/\p{M}/gu, '')
		.trim()
		.replace(/&/g, ' and ')
		.replace(/^the\s+/, '')
		.replace(/[^\p{L}\p{N}]/gu, '')
	return key || normalizeArtistName(name)
}

/** True when both names are close spellings of the same artist (see artistKey). */
export function isSameArtistKey(a: string, b: string): boolean {
	return artistKey(a) === artistKey(b)
}

/**
 * Distinct names (input order, first spelling kept) that are close to `query` without matching it exactly:
 * the name contains the query, or the query contains a name of 3+ characters.
 */
export function suggestArtistNames(names: string[], query: string, max = 5): string[] {
	const q = normalizeArtistName(query)
	if (!q) return []

	const seen = new Set<string>()
	const suggestions: string[] = []
	for (const name of names) {
		const n = normalizeArtistName(name)
		if (n === q || seen.has(n)) continue
		seen.add(n)
		if (n.includes(q) || (n.length >= MIN_CONTAINED_NAME_LENGTH && q.includes(n))) {
			suggestions.push(name)
			if (suggestions.length >= max) break
		}
	}
	return suggestions
}
