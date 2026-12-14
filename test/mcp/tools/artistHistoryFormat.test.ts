// ABOUTME: Tests formatArtistHistory and artistHistoryNextSteps, which turn a traced artist history into tool output.
// ABOUTME: Covers complete and partial answers, unfinished years, unfound edges, undated plays, and no plays at all.
import { describe, it, expect } from 'vitest'

import type { ArtistHistory } from '../../../src/mcp/tools/artistHistory'
import { artistHistoryNextSteps, formatArtistHistory } from '../../../src/mcp/tools/artistHistoryFormat'
import { formatTimestamp } from '../../../src/utils/dateFormat'

const FIRST = Date.UTC(2013, 10, 11, 13, 58) / 1000
const LAST = Date.UTC(2026, 11, 3, 8, 42) / 1000

const complete: ArtistHistory = {
	username: 'rj',
	query: 'paper kites',
	spellings: ['The Paper Kites'],
	total: 9,
	undated: 0,
	years: [
		{ year: 2013, plays: 8, exact: true },
		{ year: 2014, plays: 1, exact: true },
	],
	first: { uts: FIRST, track: 'Young', artist: 'The Paper Kites' },
	last: { uts: LAST, track: 'Bloom', artist: 'The Paper Kites' },
	firstYear: 2013,
	lastYear: 2014,
	noDatedPlays: false,
	complete: true,
	unresolvedWeeks: 0,
	suggestions: [],
}

const partial = (changes: Partial<ArtistHistory>): ArtistHistory => ({ ...complete, complete: false, ...changes })

describe('formatArtistHistory', () => {
	it('formats a complete history', () => {
		const text = formatArtistHistory(complete, 'UTC')

		expect(text).toContain('🎤 Artist history for rj: The Paper Kites')
		expect(text).toContain(`First play: ${formatTimestamp(FIRST, 'UTC')} · "Young"`)
		expect(text).toContain(`Last play: ${formatTimestamp(LAST, 'UTC')} · "Bloom"`)
		expect(text).toContain('Total plays: 9')
		expect(text).toContain('Plays per year: 2013: 8 · 2014: 1')
		expect(text).toContain('✅ Complete: per-year plays plus undated plays add up to the total.')
		expect(text).not.toContain('Undated plays')
		expect(text).not.toContain('Spellings counted')
	})

	it('lists spellings and undated plays when there are any', () => {
		const text = formatArtistHistory({ ...complete, spellings: ['The Paper Kites', 'Paper Kites'], undated: 4, total: 13 }, 'UTC')

		expect(text).toContain('Spellings counted: The Paper Kites, Paper Kites')
		expect(text).toContain('Undated plays: 4')
	})

	it('marks unfinished years and never prints them as 0', () => {
		const text = formatArtistHistory(
			partial({
				stoppedBy: 'budget',
				years: [
					{ year: 2016, plays: 3, exact: false },
					{ year: 2017, plays: 0, exact: false },
				],
			}),
			'UTC',
		)

		expect(text).toContain('2016: ≥3')
		expect(text).toContain('2017: ?')
		expect(text).not.toMatch(/2017: 0/)
	})

	it('explains a partial stop and how to continue', () => {
		const text = formatArtistHistory(partial({ stoppedBy: 'budget' }), 'UTC')

		expect(text).toContain('⚠️ Partial: this call used its 90 Last.fm requests.')
		expect(text).toContain('Call again with the same arguments to continue: finished work is cached for 24 hours.')
		expect(text).not.toContain('✅')
	})

	it.each([
		['deadline', 'this call ran out of time'],
		['rate_limited', 'Last.fm asked this server to slow down'],
		['lastfm_error', 'a Last.fm request failed'],
	] as const)('names the %s stop', (stoppedBy, reason) => {
		expect(formatArtistHistory(partial({ stoppedBy }), 'UTC')).toContain(`⚠️ Partial: ${reason}.`)
	})

	it('names an unresolved week without suggesting a repeat call', () => {
		const text = formatArtistHistory(partial({ unresolvedWeeks: 1 }), 'UTC')

		expect(text).toContain("1 week is still cut off by Last.fm's 1,000-row limit")
		expect(text).not.toContain('Call again')
	})

	it('shows an unfound edge with the year it is known to be in', () => {
		const text = formatArtistHistory(partial({ stoppedBy: 'deadline', first: null, last: null, firstYear: 2014, lastYear: 2025 }), 'UTC')

		expect(text).toContain('First play: not found yet (2014 at the latest)')
		expect(text).toContain('Last play: not found yet (2025 or later)')
	})

	it('says no plays, with suggestions', () => {
		const text = formatArtistHistory(
			{
				...complete,
				query: 'Slowdiv',
				spellings: [],
				total: 0,
				years: [],
				first: null,
				last: null,
				firstYear: undefined,
				lastYear: undefined,
				suggestions: ['Slowdive'],
			},
			'UTC',
		)

		expect(text).toContain('No plays of "Slowdiv" found.')
		expect(text).toContain('Did you mean: Slowdive?')
		expect(text).not.toContain('First play')
	})

	it('reports no dated plays', () => {
		const text = formatArtistHistory(
			{ ...complete, total: 3, undated: 3, years: [], first: null, last: null, firstYear: undefined, lastYear: undefined },
			'UTC',
		)

		expect(text).toContain('First play: none dated')
		expect(text).toContain('Undated plays: 3')
		expect(text).not.toContain('Plays per year')
	})
})

describe('artistHistoryNextSteps', () => {
	it('points at the peak year and the first-play month', () => {
		const steps = artistHistoryNextSteps({ ...complete, years: [...complete.years, { year: 2015, plays: 20, exact: true }] }, 'UTC')

		expect(steps).toContainEqual(
			expect.objectContaining({
				tool: 'get_weekly_track_chart',
				args: `from=${Date.UTC(2015, 0, 1) / 1000}, to=${Date.UTC(2016, 0, 1) / 1000 - 1}, artist="The Paper Kites"`,
			}),
		)
		expect(steps).toContainEqual(
			expect.objectContaining({
				tool: 'get_recent_tracks',
				args: `artist="The Paper Kites", from=${Date.UTC(2013, 10, 1) / 1000}, to=${Date.UTC(2013, 11, 1) / 1000 - 1}`,
			}),
		)
	})

	it('suggests nothing without plays', () => {
		expect(artistHistoryNextSteps({ ...complete, total: 0, years: [], first: null }, 'UTC')).toEqual([])
	})
})
