// ABOUTME: Tests traceArtistHistory, which finds an artist's totals, plays per year, undated plays, and first and last play.
// ABOUTME: Runs against an in-memory Last.fm history whose charts stop at 1,000 rows, so cut-off charts behave as they do live.
import { describe, it, expect } from 'vitest'

import { UNDATED_FLOOR, traceArtistHistory, type TraceOptions } from '../../../src/mcp/tools/artistHistory'
import { fakeLastfmHistory, fillerWeek, type FakeHistoryOptions, type FakeScrobble } from '../../helpers/fakeLastfmHistory'

/** 2017-06-01T00:00Z: the current year in these tests is 2017. */
const NOW = 1496275200
const KITES = 'The Paper Kites'

/** Noon UTC on a date, as Unix seconds. */
const at = (y: number, m: number, d: number, h = 12) => Date.UTC(y, m - 1, d, h) / 1000

const playsBy = (artist: string, ...times: number[]): FakeScrobble[] => times.map((uts, i) => ({ artist, track: `Track ${i + 1}`, uts }))

async function trace(history: FakeHistoryOptions, artist = KITES, options: Partial<TraceOptions> = {}) {
	const fake = fakeLastfmHistory(history)
	const h = await traceArtistHistory(fake.client, 'rj', artist, { timezone: 'UTC', now: NOW, ...options })
	return { fake, h }
}

/** The from/to of every artist chart the trace requested. */
function chartRanges(requests: string[]): Array<{ from: number; to: number }> {
	return requests
		.filter((r) => r.startsWith('getWeeklyArtistChart('))
		.map((r) => {
			const [, from, to] = JSON.parse(`[${r.slice(r.indexOf('(') + 1, -1)}]`) as [string, number, number]
			return { from, to }
		})
}

const DAY = 86400

describe('traceArtistHistory: counts', () => {
	it('counts per year without splitting when the yearly charts reconcile', async () => {
		const { fake, h } = await trace({
			scrobbles: [...playsBy(KITES, at(2015, 3, 1), at(2015, 5, 1), at(2015, 9, 1)), ...playsBy(KITES, at(2016, 2, 1), at(2016, 8, 1))],
		})

		expect(h.total).toBe(5)
		expect(h.years).toEqual([
			{ year: 2015, plays: 3, exact: true },
			{ year: 2016, plays: 2, exact: true },
		])
		expect(h.undated).toBe(0)
		expect(h.complete).toBe(true)
		expect(chartRanges(fake.requests).every(({ from, to }) => to - from >= 27 * DAY)).toBe(true)
	})

	it('ends the current year at now', async () => {
		const { fake } = await trace({ scrobbles: playsBy(KITES, at(2017, 2, 1)) })

		expect(chartRanges(fake.requests)).toContainEqual({ from: at(2017, 1, 1, 0), to: NOW })
	})

	it('finds plays hidden in a cut-off year by splitting, and stops once nothing is missing', async () => {
		const { fake, h } = await trace({ scrobbles: [...fillerWeek(at(2016, 3, 1, 0)), ...playsBy(KITES, at(2016, 9, 1))] })

		expect(h.years).toEqual([{ year: 2016, plays: 1, exact: true }])
		expect(h.unresolvedWeeks).toBe(0)
		// Month charts belong to the edge search; the splits are the longer ranges
		const in2016 = chartRanges(fake.requests).filter(
			({ from, to }) => from >= at(2016, 1, 1, 0) && from < at(2017, 1, 1, 0) && to - from > 31 * DAY,
		)
		expect(in2016).toHaveLength(3) // the year and its two halves
	})

	it('reports a week that stays cut off as unresolved, never as 0', async () => {
		const { h } = await trace({
			scrobbles: [...fillerWeek(at(2016, 3, 1, 0)), { artist: KITES, track: 'Hidden', uts: at(2016, 3, 1, 0) + 5001 }],
		})

		expect(h.unresolvedWeeks).toBe(1)
		expect(h.years).toEqual([{ year: 2016, plays: 0, exact: false }])
		expect(h.complete).toBe(false)
	})

	it('counts undated plays and keeps them out of the years', async () => {
		const { h } = await trace({ scrobbles: [...playsBy(KITES, 0, 0), ...playsBy(KITES, at(2015, 4, 1))] })

		expect(h.undated).toBe(2)
		expect(h.total).toBe(3)
		expect(h.years).toEqual([{ year: 2015, plays: 1, exact: true }])
	})

	it('counts a "The" variant whose plays sit only below the cut', async () => {
		const { h } = await trace({ scrobbles: [...fillerWeek(at(2016, 3, 1, 0)), ...playsBy(KITES, at(2016, 9, 1))] }, 'Paper Kites')

		expect(h.spellings).toEqual([KITES])
		expect(h.total).toBe(1)
		expect(h.years).toEqual([{ year: 2016, plays: 1, exact: true }])
	})

	it('counts two spellings that share a record url once', async () => {
		const record = { url: 'https://www.last.fm/music/The+Paper+Kites', name: KITES }
		const { h } = await trace(
			{
				scrobbles: [...playsBy(KITES, at(2015, 1, 5), at(2015, 2, 5)), ...playsBy('Paper Kites', at(2015, 3, 5))],
				records: { 'paper kites': record, 'the paper kites': record },
			},
			'Paper Kites',
		)

		expect(h.total).toBe(3)
		expect(h.spellings).toEqual([KITES])
	})

	it('keeps splitting a range that shows spelling A while spelling B has plays missing', async () => {
		const { h } = await trace({
			scrobbles: [
				...fillerWeek(at(2016, 3, 1, 0)),
				...playsBy(KITES, at(2016, 2, 1), at(2016, 2, 2), at(2016, 2, 3)),
				...playsBy('Paper Kites', at(2016, 9, 1)),
			],
		})

		expect(h.total).toBe(4)
		expect(h.years).toEqual([{ year: 2016, plays: 4, exact: true }])
		expect(h.spellings).toEqual([KITES, 'Paper Kites'])
	})

	it('adds the Last.fm total for a spelling first seen in a chart row', async () => {
		const { fake, h } = await trace({
			scrobbles: [...playsBy(KITES, at(2015, 1, 5)), ...playsBy('Paper-Kites', at(2015, 2, 5), at(2015, 3, 5))],
		})

		expect(fake.requests).toContain('getArtistInfo("Paper-Kites","rj",false)')
		expect(h.total).toBe(3)
		expect(h.spellings).toEqual(['Paper-Kites', KITES])
		expect(h.years).toEqual([{ year: 2015, plays: 3, exact: true }])
	})

	it('keeps chart plays whose spelling lookup failed, and reads partial', async () => {
		const { h } = await trace({
			scrobbles: [...playsBy('Paper-Kites', at(2015, 2, 1)), ...playsBy(KITES, at(2016, 5, 1))],
			failWhen: (method, args) => (method === 'getArtistInfo' && args[0] === 'Paper-Kites' ? 'HTTP 500' : undefined),
		})

		expect(h.complete).toBe(false)
		expect(h.total).toBe(2)
		expect(h.years).toContainEqual({ year: 2015, plays: 1, exact: false })
		expect(h.first?.uts).toBe(at(2015, 2, 1))
	})

	it('does not answer "no plays" when charts list a spelling Last.fm says is unknown', async () => {
		const { h } = await trace({
			scrobbles: playsBy('Paper-Kites', at(2015, 2, 1)),
			failWhen: (method) => (method === 'getArtistInfo' ? 'Last.fm API error 6: The artist you supplied could not be found' : undefined),
		})

		expect(h.total).toBe(1)
		expect(h.complete).toBe(false)
	})

	it('suggests near misses when nothing is found', async () => {
		const { h } = await trace({ scrobbles: playsBy('Slowdive', at(2015, 1, 5)) }, 'Slowdiv')

		expect(h.total).toBe(0)
		expect(h.years).toEqual([])
		expect(h.suggestions).toContain('Slowdive')
	})

	it('reads complete counts when the total is stale-low because plays happened today', async () => {
		const { h } = await trace({ scrobbles: playsBy(KITES, at(2017, 2, 1), at(2017, 3, 1), at(2017, 5, 31)), cachedTotals: { [KITES]: 2 } })

		expect(h.total).toBe(3)
		expect(h.unresolvedWeeks).toBe(0)
		expect(h.years).toEqual([{ year: 2017, plays: 3, exact: true }])
		expect(h.complete).toBe(true)
	})

	it('reads totals fresh, so plays since a cached total cannot close an older hidden range', async () => {
		const hidden = { artist: KITES, track: 'Hidden', uts: at(2016, 3, 1, 0) + 5001 }
		const { h } = await trace({
			scrobbles: [...fillerWeek(at(2016, 3, 1, 0)), hidden, ...playsBy(KITES, at(2017, 2, 1), at(2017, 3, 1))],
			cachedTotals: { [KITES]: 1 },
		})

		expect(h.total).toBe(3)
		expect(h.complete).toBe(false)
		expect(h.first).toBeNull()
		expect(h.years).toContainEqual({ year: 2016, plays: 0, exact: false })
	})

	it('handles an account with only undated plays', async () => {
		const { h } = await trace({ scrobbles: playsBy(KITES, 0, 0, 0) })

		expect(h.noDatedPlays).toBe(true)
		expect(h.years).toEqual([])
		expect(h.undated).toBe(3)
		expect(h.total).toBe(3)
		expect(h.first).toBeNull()
		expect(h.last).toBeNull()
		expect(h.complete).toBe(true)
	})

	it('pins the oldest-scrobble probe to now, so both of its pages read the same range', async () => {
		const { fake } = await trace({ scrobbles: playsBy(KITES, at(2015, 4, 1), at(2016, 4, 1)) })

		expect(fake.requests).toContain(`getRecentTracks("rj",1,${UNDATED_FLOOR + 1},${NOW},1)`)
		expect(fake.requests).toContain(`getRecentTracks("rj",1,${UNDATED_FLOOR + 1},${NOW},2)`)
	})

	it('keeps a scrobble at the floor out of the dated charts', async () => {
		const { h } = await trace({ scrobbles: [...playsBy(KITES, UNDATED_FLOOR), ...playsBy(KITES, UNDATED_FLOOR + 3600)] })

		expect(h.undated).toBe(1)
		expect(h.years).toEqual([{ year: 2002, plays: 1, exact: true }])
		expect(h.total).toBe(2)
		expect(h.first?.uts).toBe(UNDATED_FLOOR + 3600)
	})

	it('reads the undated pages after the first in parallel', async () => {
		const undated: FakeScrobble[] = Array.from({ length: 3500 }, (_, i) => ({
			artist: i % 100 === 0 ? KITES : 'Other',
			track: 'Undated',
			uts: 0,
		}))
		const { fake, h } = await trace({ scrobbles: [...undated, ...playsBy(KITES, at(2015, 4, 1))], delayMs: 5 })

		expect(h.undated).toBe(35)
		expect(h.complete).toBe(true)
		expect(fake.peakInFlight.getRecentTracks).toBeGreaterThanOrEqual(3)
	})

	it('treats the floor itself as undated', async () => {
		const { h } = await trace({ scrobbles: [...playsBy(KITES, UNDATED_FLOOR), ...playsBy(KITES, at(2015, 4, 1))] })

		expect(h.undated).toBe(1)
	})
})

describe('traceArtistHistory: first and last play', () => {
	const young = { artist: KITES, track: 'Young', uts: at(2015, 3, 10) }
	const bloom = { artist: KITES, track: 'Bloom', uts: at(2016, 8, 20) }

	it('finds the first and last play from the edge months', async () => {
		const { h } = await trace({ scrobbles: [young, { artist: KITES, track: 'Middle', uts: at(2015, 11, 2) }, bloom] })

		expect(h.first).toEqual({ uts: young.uts, track: 'Young', artist: KITES })
		expect(h.last).toEqual({ uts: bloom.uts, track: 'Bloom', artist: KITES })
		expect(h.complete).toBe(true)
	})

	it('never takes a 1970 scrobble as the first play', async () => {
		const { h } = await trace({ scrobbles: [{ artist: KITES, track: 'Undated', uts: 0 }, young] })

		expect(h.first?.uts).toBe(young.uts)
		expect(h.first!.uts).toBeGreaterThan(UNDATED_FLOOR)
	})

	it('moves past a cut-off month with no match', async () => {
		const february = { artist: KITES, track: 'February', uts: at(2015, 2, 5) }
		const { fake, h } = await trace({ scrobbles: [...fillerWeek(at(2015, 1, 10, 0)), february] })

		expect(h.first).toEqual({ uts: february.uts, track: 'February', artist: KITES })
		expect(h.last?.uts).toBe(february.uts)
		expect(fake.requests).toContain(`getRecentTracks("rj",1000,${at(2015, 1, 1, 0)},${at(2015, 2, 1, 0) - 1},1)`)
	})

	it('finds both edges in the current month, scanning up to now', async () => {
		const now = at(2017, 6, 20, 0)
		const { fake, h } = await trace({ scrobbles: playsBy(KITES, at(2017, 6, 3), at(2017, 6, 19)) }, KITES, { now })

		expect(h.first?.uts).toBe(at(2017, 6, 3))
		expect(h.last?.uts).toBe(at(2017, 6, 19))
		expect(fake.requests).toContain(`getRecentTracks("rj",1000,${at(2017, 6, 1, 0)},${now},1)`)
	})

	it('uses the local timezone for years and edge months', async () => {
		const newYear = { artist: KITES, track: 'New Year', uts: Date.UTC(2015, 11, 31, 13) / 1000 } // 02:00 on 1 Jan 2016 in Auckland
		const { h } = await trace({ scrobbles: [newYear, bloom] }, KITES, { timezone: 'Pacific/Auckland' })

		expect(h.years).toEqual([{ year: 2016, plays: 2, exact: true }])
		expect(h.first?.track).toBe('New Year')
	})

	it('counts a spelling the edge search finds, so the first play is never by an uncounted spelling', async () => {
		const early = { artist: 'Paper-Kites', track: 'Early', uts: at(2016, 2, 5) }
		const { h } = await trace({
			scrobbles: [...fillerWeek(at(2016, 3, 1, 0)), early, ...playsBy(KITES, at(2016, 9, 1), at(2016, 9, 2), at(2016, 9, 3))],
		})

		expect(h.first).toEqual({ uts: early.uts, track: 'Early', artist: 'Paper-Kites' })
		expect(h.spellings).toEqual([KITES, 'Paper-Kites'])
		expect(h.total).toBe(4)
		expect(h.years).toEqual([{ year: 2016, plays: 4, exact: true }])
		expect(h.complete).toBe(true)
	})

	it("doesn't report a first play when an earlier year is unknown", async () => {
		const hidden = { artist: KITES, track: 'Hidden', uts: at(2015, 3, 1, 0) + 5001 }
		const { h } = await trace({ scrobbles: [...fillerWeek(at(2015, 3, 1, 0)), hidden, bloom] })

		expect(h.first).toBeNull()
		expect(h.firstYear).toBe(2016)
		expect(h.last?.track).toBe('Bloom')
		expect(h.complete).toBe(false)
	})

	it('reads complete with no edges when every play is undated', async () => {
		const { h } = await trace({ scrobbles: [{ artist: KITES, track: 'Undated', uts: 0 }, ...playsBy('Slowdive', at(2015, 1, 5))] })

		expect(h.first).toBeNull()
		expect(h.last).toBeNull()
		expect(h.undated).toBe(1)
		expect(h.complete).toBe(true)
	})
})

describe('traceArtistHistory: partial answers', () => {
	const NILS = 'Nils Frahm'
	const policy = (maxRequests: number, deadlineMs = 10_000) => ({
		maxRequests,
		deadlineMs,
		maxConcurrent: 4,
		maxRetries: 0,
		maxRetryDelayMs: 0,
	})
	/** Plays in 2015, one hidden behind a cut-off 2016, and one in 2017. */
	const scrobbles = [
		...playsBy(NILS, at(2015, 2, 1), at(2015, 6, 1)),
		...fillerWeek(at(2016, 3, 1, 0)),
		...playsBy(NILS, at(2016, 9, 1), at(2017, 2, 1)),
	]
	const playsIn = (year: number) => scrobbles.filter((s) => s.artist === NILS && new Date(s.uts * 1000).getUTCFullYear() === year).length

	it('stops at the budget with unfinished years unknown, not 0, and a repeat call completes', async () => {
		const fake = fakeLastfmHistory({ scrobbles })

		const first = await traceArtistHistory(fake.client, 'rj', NILS, { timezone: 'UTC', now: NOW, policy: policy(8) })

		expect(first.complete).toBe(false)
		expect(first.stoppedBy).toBe('budget')
		// Unfinished years stay in the list as inexact; an exact year always matches the history
		expect(first.years.some((y) => !y.exact)).toBe(true)
		for (const y of first.years) if (y.exact) expect(y.plays).toBe(playsIn(y.year))

		const second = await traceArtistHistory(fake.client, 'rj', NILS, { timezone: 'UTC', now: NOW, policy: policy(90) })

		expect(second.complete).toBe(true)
		expect(second.years).toEqual([
			{ year: 2015, plays: 2, exact: true },
			{ year: 2016, plays: 1, exact: true },
			{ year: 2017, plays: 1, exact: true },
		])
	})

	it('splits the current year at fixed dates, so a later call reuses the past halves', async () => {
		const history = { scrobbles: [...fillerWeek(at(2017, 2, 1, 0)), ...playsBy(NILS, at(2017, 2, 10))] }
		const fake = fakeLastfmHistory(history)
		const later = NOW + 3600

		await traceArtistHistory(fake.client, 'rj', NILS, { timezone: 'UTC', now: NOW })
		const before = fake.requests.length
		const repeat = await traceArtistHistory(fake.client, 'rj', NILS, { timezone: 'UTC', now: later })

		expect(repeat.complete).toBe(true)
		const newCharts = chartRanges(fake.requests.slice(before))
		expect(newCharts.length).toBeGreaterThan(0)
		expect(newCharts.every(({ to }) => to === later)).toBe(true)
	})

	it('reports a Last.fm failure on one chart as partial, not a thrown error', async () => {
		const { h } = await trace(
			{
				scrobbles: playsBy(NILS, at(2015, 2, 1), at(2016, 2, 1)),
				failWhen: (method, args) => (method === 'getWeeklyArtistChart' && args[1] === at(2016, 1, 1, 0) ? 'HTTP 500' : undefined),
			},
			NILS,
		)

		expect(h.stoppedBy).toBe('lastfm_error')
		expect(h.complete).toBe(false)
		expect(h.years.find((y) => y.year === 2016)).toEqual({ year: 2016, plays: 0, exact: false })
	})

	it('rethrows an unknown user', async () => {
		await expect(
			trace(
				{ scrobbles: [], failWhen: (method) => (method === 'getRecentTracks' ? 'Last.fm API error 6: User not found' : undefined) },
				NILS,
			),
		).rejects.toThrow(/error 6/)
	})

	it('reports the deadline', async () => {
		const { h } = await trace({ scrobbles: playsBy(NILS, at(2015, 2, 1)), delayMs: 20 }, NILS, { policy: policy(90, 5) })

		expect(h.stoppedBy).toBe('deadline')
		expect(h.complete).toBe(false)
	})
})
