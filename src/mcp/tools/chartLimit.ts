// ABOUTME: Last.fm's 1,000-row cap on weekly artist and track charts, and the check for a chart it cut off.
// ABOUTME: Shared by the chart tools and get_artist_history, which both have to treat a cut-off chart as incomplete.

/** Last.fm returns at most this many rows from user.getWeeklyArtistChart and user.getWeeklyTrackChart, most-played first. */
export const CHART_ROW_LIMIT = 1000

/**
 * Whether Last.fm cut a chart off at CHART_ROW_LIMIT rows, and the play count of its last row. Anything missing from a
 * cut-off chart had at most `atMost` plays in the period. `playcounts` are the chart rows' counts in chart order.
 */
export function chartCut(playcounts: string[]): { cutOff: boolean; atMost: string } {
	return { cutOff: playcounts.length >= CHART_ROW_LIMIT, atMost: playcounts.at(-1) ?? '' }
}
