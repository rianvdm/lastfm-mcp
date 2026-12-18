// ABOUTME: Tests the Last.fm credit lines and the Last.fm page URL builders used to attribute tool results.
// ABOUTME: URL expectations match the url fields Last.fm's API returned on 2026-12-17, except where a comment says otherwise.
import { describe, it, expect } from 'vitest'

import {
	buildLastfmCredit,
	buildLastfmPickLine,
	lastfmAlbumUrl,
	lastfmArtistUrl,
	lastfmTrackUrl,
	lastfmUserArtistUrl,
	lastfmUserUrl,
	preferUrl,
} from '../../src/utils/lastfm-attribution'

describe('lastfm-attribution', () => {
	describe('credit lines', () => {
		it('builds the "Data from Last.fm" credit with the link', () => {
			expect(buildLastfmCredit('https://www.last.fm/music/Radiohead')).toBe('**Data from Last.fm** → <https://www.last.fm/music/Radiohead>')
		})

		it('builds the per-pick Last.fm line', () => {
			expect(buildLastfmPickLine('https://www.last.fm/music/Slowdive')).toBe('**Last.fm:** <https://www.last.fm/music/Slowdive>')
		})

		// A bare URL ending in "." or an unmatched ")" loses that character when Markdown auto-links it; <...> keeps the whole URL.
		it.each([['https://www.last.fm/music/AC%2FDC/_/T.N.T.'], ['https://www.last.fm/music/Sunn+O)))']])(
			'wraps %s in angle brackets so trailing punctuation stays in the link',
			(url) => {
				expect(buildLastfmCredit(url)).toBe(`**Data from Last.fm** → <${url}>`)
				expect(buildLastfmPickLine(url)).toBe(`**Last.fm:** <${url}>`)
			},
		)
	})

	describe('lastfmArtistUrl', () => {
		it.each([
			['AC/DC', 'https://www.last.fm/music/AC%2FDC'],
			['Sigur Rós', 'https://www.last.fm/music/Sigur+R%C3%B3s'],
			['"Weird Al" Yankovic', 'https://www.last.fm/music/%22Weird+Al%22+Yankovic'],
			['?uestlove', 'https://www.last.fm/music/%3Fuestlove'],
			// Last.fm itself prints & and + literally; encoding them keeps the URL unambiguous.
			['Simon & Garfunkel', 'https://www.last.fm/music/Simon+%26+Garfunkel'],
			['Mumford + Sons', 'https://www.last.fm/music/Mumford+%2B+Sons'],
		])('encodes %s the way Last.fm links it', (artist, url) => {
			expect(lastfmArtistUrl(artist)).toBe(url)
		})
	})

	it('builds track URLs with the /_/ separator', () => {
		expect(lastfmTrackUrl('AC/DC', 'T.N.T.')).toBe('https://www.last.fm/music/AC%2FDC/_/T.N.T.')
	})

	it('builds album URLs under the artist', () => {
		expect(lastfmAlbumUrl('Radiohead', 'OK Computer')).toBe('https://www.last.fm/music/Radiohead/OK+Computer')
	})

	describe('user pages', () => {
		it('builds the profile URL without a section', () => {
			expect(lastfmUserUrl('rj')).toBe('https://www.last.fm/user/rj')
		})

		it('appends a library section', () => {
			expect(lastfmUserUrl('rj', 'library/artists')).toBe('https://www.last.fm/user/rj/library/artists')
		})

		it('appends the loved section', () => {
			expect(lastfmUserUrl('rj', 'loved')).toBe('https://www.last.fm/user/rj/loved')
		})

		it("builds one artist's page in the user's library", () => {
			expect(lastfmUserArtistUrl('rj', 'The Paper Kites')).toBe('https://www.last.fm/user/rj/library/music/The+Paper+Kites')
		})
	})

	describe('preferUrl', () => {
		it('keeps a non-empty URL from the API', () => {
			expect(preferUrl('https://www.last.fm/music/X', () => 'fallback')).toBe('https://www.last.fm/music/X')
		})

		it('falls back when the API URL is empty', () => {
			expect(preferUrl('', () => 'fallback')).toBe('fallback')
		})

		it('falls back when the API URL is missing', () => {
			expect(preferUrl(undefined, () => 'fallback')).toBe('fallback')
		})

		it('drops the +noredirect segment Last.fm adds to some artist URLs', () => {
			expect(preferUrl('https://www.last.fm/music/+noredirect/Sigur+R%C3%B3s', () => 'fallback')).toBe(
				'https://www.last.fm/music/Sigur+R%C3%B3s',
			)
			expect(preferUrl('https://www.last.fm/music/+noredirect/Slowdive/_/Alison', () => 'fallback')).toBe(
				'https://www.last.fm/music/Slowdive/_/Alison',
			)
		})
	})
})
