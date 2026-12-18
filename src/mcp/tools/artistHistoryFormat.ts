// ABOUTME: Turns a traced artist history into get_artist_history's text and its next-step suggestions.
// ABOUTME: A partial answer says what's missing and why; an unfinished year reads ≥N or ?, never 0.
import type { NextStep } from '../../utils/breadcrumb'
import { formatTimestamp, localYearMonth, periodStartUTC } from '../../utils/dateFormat'
import { ARTIST_HISTORY_POLICY } from '../../utils/lastfmRequestPolicy'
import type { ArtistHistory, HistoryPlay, HistoryStop, YearCount } from './artistHistory'

const count = (n: number) => n.toLocaleString('en-US')

const STOP_REASONS: Record<HistoryStop, string> = {
	budget: `this call used its ${ARTIST_HISTORY_POLICY.maxRequests} Last.fm requests`,
	deadline: 'this call ran out of time',
	rate_limited: 'Last.fm asked this server to slow down',
	lastfm_error: 'a Last.fm request failed',
}

const CONTINUE = 'Call again with the same arguments to continue: finished work is cached for 24 hours.'

/** The name to show: the most-played spelling counted, or the query when none was. */
/** The artist name a history is shown under: the most-played spelling, or the name asked for when nothing was counted. */
export const displayName = (history: ArtistHistory) => history.spellings[0] ?? history.query

const formatYear = ({ year, plays, exact }: YearCount) => `${year}: ${exact ? count(plays) : plays > 0 ? `≥${count(plays)}` : '?'}`

function formatEdge(label: string, play: HistoryPlay | null, history: ArtistHistory, timezone: string, bound: string | undefined): string {
	if (play) return `${label}: ${formatTimestamp(play.uts, timezone)} · "${play.track}"`
	if (history.complete && history.years.length === 0) return `${label}: none dated`
	return `${label}: not found yet${bound ? ` (${bound})` : ''}`
}

function statusLines(history: ArtistHistory): string[] {
	if (history.complete) return ['✅ Complete: per-year plays plus undated plays add up to the total.']
	const lines: string[] = []
	if (history.stoppedBy) lines.push(`⚠️ Partial: ${STOP_REASONS[history.stoppedBy]}. ${CONTINUE}`)
	if (history.unresolvedWeeks > 0) {
		const weeks = history.unresolvedWeeks === 1 ? '1 week is' : `${count(history.unresolvedWeeks)} weeks are`
		lines.push(`⚠️ Partial: ${weeks} still cut off by Last.fm's 1,000-row limit, so some plays aren't placed in a year.`)
	}
	if (lines.length === 0) lines.push("⚠️ Partial: some plays couldn't be placed in a year.")
	return lines
}

/** get_artist_history's text for one traced history, dates in `timezone`. */
export function formatArtistHistory(history: ArtistHistory, timezone: string): string {
	if (history.complete && history.total === 0) {
		const none = `No plays of ${JSON.stringify(history.query)} found.`
		return history.suggestions.length > 0 ? `${none}\nDid you mean: ${history.suggestions.join(', ')}?` : none
	}

	const lines = [
		`🎤 Artist history for ${history.username}: ${displayName(history)}`,
		'',
		formatEdge(
			'First play',
			history.first,
			history,
			timezone,
			history.firstYear === undefined ? undefined : `${history.firstYear} at the latest`,
		),
		formatEdge('Last play', history.last, history, timezone, history.lastYear === undefined ? undefined : `${history.lastYear} or later`),
		`Total plays: ${count(history.total)}`,
	]
	if (history.years.length > 0) lines.push(`Plays per year: ${history.years.map(formatYear).join(' · ')}`)
	if (history.spellings.length > 1) lines.push(`Spellings counted: ${history.spellings.join(', ')}`)
	if (history.undated === null) lines.push('Undated plays: not counted yet')
	else if (history.undated > 0) lines.push(`Undated plays: ${count(history.undated)}`)

	return [...lines, '', ...statusLines(history)].join('\n')
}

/** Follow-ups: the peak year's track chart and the first-play month's scrobbles, for the most-played spelling. */
export function artistHistoryNextSteps(history: ArtistHistory, timezone: string): NextStep[] {
	const artist = JSON.stringify(displayName(history))
	const steps: NextStep[] = []

	const peak = history.years.reduce<YearCount | undefined>((best, y) => (y.plays > (best?.plays ?? 0) ? y : best), undefined)
	if (peak) {
		const from = periodStartUTC(peak.year, 1, timezone)
		const to = periodStartUTC(peak.year + 1, 1, timezone) - 1
		steps.push({
			tool: 'get_weekly_track_chart',
			args: `from=${from}, to=${to}, artist=${artist}`,
			hint: `which tracks you played most in ${peak.year}`,
		})
	}

	if (history.first) {
		const { year, month } = localYearMonth(history.first.uts, timezone)
		const from = periodStartUTC(year, month, timezone)
		const to = periodStartUTC(year, month + 1, timezone) - 1
		steps.push({
			tool: 'get_recent_tracks',
			args: `artist=${artist}, from=${from}, to=${to}`,
			hint: 'every play in the month of the first play',
		})
	}

	return steps
}
