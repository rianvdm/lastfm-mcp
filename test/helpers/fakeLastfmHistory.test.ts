// ABOUTME: Tests the in-memory Last.fm history that artist-history tests run against.
// ABOUTME: Checks the 1,000-row chart cap, undated rows, records and autocorrect, memoised requests, and policy charging.
import { describe, it, expect } from 'vitest'

import { RequestBudgetExceeded, runWithRequestPolicy } from '../../src/utils/lastfmRequestPolicy'
import { fakeLastfmHistory, fillerWeek } from './fakeLastfmHistory'

const WEEK = 1451606400 // 2016-01-01T00:00Z
const YEAR_END = 1483228799 // 2016-12-31T23:59:59Z
const FLOOR = 1009843200

const policy = (maxRequests: number) => ({ maxRequests, deadlineMs: 10_000, maxConcurrent: 4, maxRetries: 0, maxRetryDelayMs: 0 })

describe('fakeLastfmHistory', () => {
	it('caps artist charts at 1,000 rows, most played first', async () => {
		const { client } = fakeLastfmHistory({ scrobbles: [...fillerWeek(WEEK), { artist: 'Rare', track: 'One', uts: WEEK + 30 * 86400 }] })

		const chart = await client.getWeeklyArtistChart('rj', WEEK, YEAR_END)

		expect(chart.weeklyartistchart.artist).toHaveLength(1000)
		expect(chart.weeklyartistchart.artist[0].playcount).toBe('2')
		expect(chart.weeklyartistchart.artist.some((row) => row.name === 'Rare')).toBe(false)
	})

	it('serves undated rows only to ranges without a start', async () => {
		const { client } = fakeLastfmHistory({
			scrobbles: [
				{ artist: 'A', track: 'Old', uts: 0 },
				{ artist: 'A', track: 'New', uts: WEEK },
			],
		})

		const undated = await client.getRecentTracks('rj', 1000, undefined, FLOOR, 1)
		const dated = await client.getRecentTracks('rj', 1000, FLOOR + 1, undefined, 1)

		expect(undated.recenttracks.track).toEqual([expect.objectContaining({ name: 'Old' })])
		expect(dated.recenttracks.track).toEqual([
			expect.objectContaining({ name: 'New', date: expect.objectContaining({ uts: String(WEEK) }) }),
		])
		expect(dated.recenttracks['@attr']).toMatchObject({ page: '1', perPage: '1000', total: '1', totalPages: '1' })
	})

	it('pages recent tracks newest first', async () => {
		const { client } = fakeLastfmHistory({
			scrobbles: [1, 2, 3].map((i) => ({ artist: 'A', track: `T${i}`, uts: WEEK + i })),
		})

		const page = await client.getRecentTracks('rj', 1, FLOOR + 1, undefined, 3)

		expect(page.recenttracks.track).toEqual([expect.objectContaining({ name: 'T1' })])
		expect(page.recenttracks['@attr'].totalPages).toBe('3')
	})

	it('reports a play count per record and error 6 for an unknown artist', async () => {
		const { client } = fakeLastfmHistory({
			scrobbles: [
				{ artist: 'The Paper Kites', track: 'Young', uts: WEEK },
				{ artist: 'the paper kites', track: 'Bloom', uts: WEEK + 1 },
				{ artist: 'Paper Kites', track: 'Odd', uts: WEEK + 2 },
			],
			corrections: { 'paper kites': 'The Paper Kites' },
		})

		const kites = await client.getArtistInfo('The Paper Kites', 'rj')
		const plain = await client.getArtistInfo('Paper Kites', 'rj')
		const corrected = await client.getArtistInfo('Paper Kites', 'rj', true)

		expect(kites.artist.stats.userplaycount).toBe('2')
		expect(plain.artist.stats.userplaycount).toBe('1')
		expect(plain.artist.url).not.toBe(kites.artist.url)
		expect(corrected.artist).toMatchObject({ name: 'The Paper Kites', url: kites.artist.url })
		await expect(client.getArtistInfo('Nobody', 'rj')).rejects.toThrow(/^Last\.fm API error 6\b/)
	})

	it('serves a cached total until a lookup forces a refresh', async () => {
		const { client } = fakeLastfmHistory({ scrobbles: [{ artist: 'A', track: 'T', uts: WEEK }], cachedTotals: { A: 5 } })

		expect((await client.getArtistInfo('a', 'rj')).artist.stats.userplaycount).toBe('5')
		expect((await client.getArtistInfo('a', 'rj', false, { forceRefresh: true })).artist.stats.userplaycount).toBe('1')
	})

	it('memoises identical requests', async () => {
		const fake = fakeLastfmHistory({ scrobbles: [{ artist: 'A', track: 'T', uts: WEEK }] })

		await fake.client.getWeeklyArtistChart('rj', WEEK, YEAR_END)
		await fake.client.getWeeklyArtistChart('rj', WEEK, YEAR_END)

		expect(fake.requests).toEqual([`getWeeklyArtistChart("rj",${WEEK},${YEAR_END})`])
	})

	it('fails a request when told to', async () => {
		const { client } = fakeLastfmHistory({
			scrobbles: [],
			failWhen: (method) => (method === 'getWeeklyArtistChart' ? 'HTTP 500' : undefined),
		})

		await expect(client.getWeeklyArtistChart('rj', WEEK, YEAR_END)).rejects.toThrow('HTTP 500')
	})

	it('charges each uncached request against the active policy', async () => {
		const { client } = fakeLastfmHistory({ scrobbles: [] })

		const third = runWithRequestPolicy(policy(2), async () => {
			await client.getWeeklyArtistChart('rj', 1, 2)
			await client.getWeeklyArtistChart('rj', 1, 2)
			await client.getWeeklyArtistChart('rj', 3, 4)
			await client.getWeeklyArtistChart('rj', 5, 6)
		})

		await expect(third).rejects.toEqual(new RequestBudgetExceeded('budget'))
	})
})
