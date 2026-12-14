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
		const in2016 = chartRanges(fake.requests).filter(({ from }) => from >= at(2016, 1, 1, 0) && from < at(2017, 1, 1, 0))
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

	it('suggests near misses when nothing is found', async () => {
		const { h } = await trace({ scrobbles: playsBy('Slowdive', at(2015, 1, 5)) }, 'Slowdiv')

		expect(h.total).toBe(0)
		expect(h.years).toEqual([])
		expect(h.suggestions).toContain('Slowdive')
	})

	it('reads complete counts when the total is stale-low because plays happened today', async () => {
		const { h } = await trace({ scrobbles: playsBy(KITES, at(2017, 2, 1), at(2017, 3, 1), at(2017, 5, 31)), totals: { [KITES]: 2 } })

		expect(h.total).toBe(3)
		expect(h.unresolvedWeeks).toBe(0)
		expect(h.years).toEqual([{ year: 2017, plays: 3, exact: true }])
	})

	it('handles an account with only undated plays', async () => {
		const { h } = await trace({ scrobbles: playsBy(KITES, 0, 0, 0) })

		expect(h.noDatedPlays).toBe(true)
		expect(h.years).toEqual([])
		expect(h.undated).toBe(3)
		expect(h.total).toBe(3)
	})

	it('treats the floor itself as undated', async () => {
		const { h } = await trace({ scrobbles: [...playsBy(KITES, UNDATED_FLOOR), ...playsBy(KITES, at(2015, 4, 1))] })

		expect(h.undated).toBe(1)
	})
})
