// ABOUTME: Unit tests for the artist-name matching helpers used by the history filter tools.
// ABOUTME: Covers normalisation, exact matching and near-miss suggestions.
import { describe, it, expect } from 'vitest'

import { artistKey, isSameArtist, isSameArtistKey, normalizeArtistName, suggestArtistNames } from '../../../src/mcp/tools/artistMatch'

describe('normalizeArtistName', () => {
	it('trims, lower-cases and composes Unicode', () => {
		expect(normalizeArtistName('  Sigur Rós ')).toBe('sigur rós')
	})
})

describe('isSameArtist', () => {
	it('ignores case and surrounding whitespace', () => {
		expect(isSameArtist('The Paper Kites', '  the paper kites ')).toBe(true)
	})

	it('treats composed and decomposed accents as equal', () => {
		expect(isSameArtist('Sigur Rós', 'Sigur Rós')).toBe(true)
		expect(isSameArtist('Sigur Rós', 'Sigur Rós')).toBe(true)
	})

	it('does not match a longer name', () => {
		expect(isSameArtist('Slowdive', 'Slowdive Tribute')).toBe(false)
	})
})

describe('suggestArtistNames', () => {
	it('returns distinct near matches in input order', () => {
		expect(suggestArtistNames(['The Paper Kites', 'Kites', 'Pink Floyd', 'The Paper Kites'], 'Paper Kites')).toEqual([
			'The Paper Kites',
			'Kites',
		])
	})

	it('excludes exact matches', () => {
		expect(suggestArtistNames(['Slowdive', 'Slowdive Tribute'], 'slowdive')).toEqual(['Slowdive Tribute'])
	})

	it('suggests a name contained in the query only when it has 3+ characters', () => {
		expect(suggestArtistNames(['Mu', 'Muse'], 'Muse Tribute')).toEqual(['Muse'])
	})

	it('caps the result at max (default 5)', () => {
		const names = Array.from({ length: 10 }, (_, i) => `x${i}`)
		expect(suggestArtistNames(names, 'x')).toHaveLength(5)
		expect(suggestArtistNames(names, 'x', 2)).toHaveLength(2)
	})

	it('returns [] for an empty list', () => {
		expect(suggestArtistNames([], 'x')).toEqual([])
	})
})

describe('artistKey', () => {
	it('merges case, a leading "The", and punctuation', () => {
		expect(artistKey('The Paper Kites')).toBe(artistKey('paper kites'))
		expect(artistKey('Paper-Kites')).toBe(artistKey('The Paper Kites'))
	})

	it('drops accents', () => {
		expect(artistKey('Sigur Rós')).toBe(artistKey('Sigur Ros'))
	})

	it('treats & as and', () => {
		expect(artistKey('Simon & Garfunkel')).toBe(artistKey('Simon and Garfunkel'))
	})

	it('keeps "The The" and "The" non-empty', () => {
		expect(artistKey('The The')).toBe('the')
		expect(artistKey('The')).toBe('the')
	})

	it('falls back to the normalised name when nothing alphanumeric is left', () => {
		expect(artistKey('!!!')).toBe('!!!')
		expect(isSameArtistKey('!!!', '!!')).toBe(false)
	})

	it('keeps non-Latin letters', () => {
		expect(artistKey('坂本 龍一')).toBe('坂本龍一')
	})
})

describe('isSameArtistKey', () => {
	it('matches close spellings and nothing else', () => {
		expect(isSameArtistKey('The Paper Kites', 'Paper Kites')).toBe(true)
		expect(isSameArtistKey('The Paper Kites', 'The Paper Kites Tribute')).toBe(false)
	})
})
