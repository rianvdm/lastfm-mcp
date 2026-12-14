// ABOUTME: Tests the artist and limit filters on get_weekly_artist_chart and get_weekly_track_chart.
// ABOUTME: Drives the registered handlers through a stub server and a stubbed Last.fm client.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { z } from 'zod'

import type { CachedLastfmClient } from '../../../src/clients/cachedLastfm'
import { registerAuthenticatedTools } from '../../../src/mcp/tools/authenticated'

type ToolHandler = (args: Record<string, unknown>) => Promise<{ content: Array<{ type: string; text: string }> }>

interface ToolMeta {
	inputSchema: z.ZodType
}

const FROM = 1700000000
const TO = 1700600000

/** 40 artists; The Paper Kites sits at position 35 with a single play. */
function artistChart() {
	return Array.from({ length: 40 }, (_, i) =>
		i === 34 ? { name: 'The Paper Kites', playcount: '1' } : { name: `Artist ${i + 1}`, playcount: String(100 - i) },
	)
}

const trackChart = [
	{ name: 'Alison', artist: { '#text': 'Slowdive' }, playcount: '9' },
	{ name: 'Holocene', artist: { '#text': 'Bon Iver' }, playcount: '8' },
	{ name: 'When the Sun Hits', artist: { '#text': 'Slowdive' }, playcount: '7' },
	{ name: 'Wasteland', artist: { '#text': 'Slowdive Tribute' }, playcount: '6' },
]

describe('weekly chart artist and limit filters', () => {
	const tools = new Map<string, { meta: ToolMeta; handler: ToolHandler }>()
	let artists: unknown
	let tracks: unknown
	let hasArtistKey: boolean

	beforeEach(() => {
		tools.clear()
		artists = artistChart()
		tracks = trackChart
		hasArtistKey = true
		const server = {
			registerTool: (name: string, meta: ToolMeta, handler: ToolHandler) => {
				tools.set(name, { meta, handler })
			},
		}
		const client = {
			getWeeklyArtistChart: vi.fn(async () => ({ weeklyartistchart: hasArtistKey ? { artist: artists } : {} })),
			getWeeklyTrackChart: vi.fn(async () => ({ weeklytrackchart: { track: tracks } })),
		} as unknown as CachedLastfmClient
		registerAuthenticatedTools(server as never, client, () => ({ username: 'rj', sessionKey: 'key' }))
	})

	/** Calls a handler with arguments parsed by the tool's own schema, as the SDK does. */
	async function textOf(name: string, args: Record<string, unknown> = {}): Promise<string> {
		const { meta, handler } = tools.get(name)!
		const result = await handler(meta.inputSchema.parse({ from: FROM, to: TO, ...args }) as Record<string, unknown>)
		return result.content[0].text
	}

	const numberedRows = (text: string) => text.split('\n').filter((line) => /^\d+\. /.test(line))
	const nextSteps = (text: string) => text.split('**Next steps:**')[1] ?? ''

	describe('get_weekly_artist_chart', () => {
		it('shows the top 30 by default with a note', async () => {
			const text = await textOf('get_weekly_artist_chart')
			expect(numberedRows(text)).toHaveLength(30)
			expect(text).toContain('Showing top 30')
		})

		it('respects limit', async () => {
			const text = await textOf('get_weekly_artist_chart', { limit: 5 })
			expect(numberedRows(text)).toHaveLength(5)
			expect(text).toContain('Showing top 5')
		})

		it('finds an artist past the limit, case-insensitively, and lists no other artist', async () => {
			const text = await textOf('get_weekly_artist_chart', { artist: 'the paper kites' })
			expect(text).toContain('#35 of 40')
			expect(text).toContain('The Paper Kites (1 play)')
			expect(text).not.toContain('Artist 1 ')
			expect(numberedRows(text)).toHaveLength(0)
		})

		it('suggests expanding the matched artist and keeps the filter on the track chart step', async () => {
			const steps = nextSteps(await textOf('get_weekly_artist_chart', { artist: 'the paper kites' }))
			expect(steps).toContain('- `get_artist_info(artist="The Paper Kites")`')
			expect(steps).not.toContain('Artist 1')
			expect(steps).toContain(`- \`get_weekly_track_chart(from=${FROM}, to=${TO}, artist="the paper kites")\``)
		})

		it('says the artist is absent and suggests near matches', async () => {
			const text = await textOf('get_weekly_artist_chart', { artist: 'Paper Kites' })
			expect(text).toContain("doesn't appear in this period")
			expect(text).toContain('The Paper Kites')
		})

		it('finds the artist when Last.fm returns a single object instead of an array', async () => {
			artists = { name: 'The Paper Kites', playcount: '3' }
			const text = await textOf('get_weekly_artist_chart', { artist: 'The Paper Kites' })
			expect(text).toContain('#1 of 1')
			expect(text).toContain('The Paper Kites (3 plays)')
		})

		it.each([
			['an empty array', () => (artists = [])],
			['a missing artist key', () => (hasArtistKey = false)],
		])('treats %s as an empty chart', async (_label, arrange) => {
			arrange()
			const text = await textOf('get_weekly_artist_chart', { artist: 'The Paper Kites' })
			expect(text).toContain("doesn't appear in this period")
			expect(text).not.toContain('Did you mean')
		})

		it('rejects limit 0 and 1001', () => {
			const { meta } = tools.get('get_weekly_artist_chart')!
			expect(meta.inputSchema.safeParse({ limit: 0 }).success).toBe(false)
			expect(meta.inputSchema.safeParse({ limit: 1001 }).success).toBe(false)
		})
	})

	describe('get_weekly_track_chart', () => {
		it("lists every track by the artist with its chart position and no other artist's", async () => {
			const text = await textOf('get_weekly_track_chart', { artist: 'slowdive', limit: 1 })
			expect(text).toContain('#1 ')
			expect(text).toContain('Alison')
			expect(text).toContain('#3 ')
			expect(text).toContain('When the Sun Hits')
			expect(text).not.toContain('Holocene')
			expect(text).not.toContain('Wasteland')
		})

		it('suggests expanding the first matched track and keeps the filter on the artist chart step', async () => {
			const steps = nextSteps(await textOf('get_weekly_track_chart', { artist: 'bon iver' }))
			expect(steps).toContain('- `get_track_info(artist="Bon Iver", track="Holocene")`')
			expect(steps).not.toContain('Alison')
			expect(steps).toContain(`- \`get_weekly_artist_chart(from=${FROM}, to=${TO}, artist="bon iver")\``)
		})

		it('suggests chart artists when there is no exact match', async () => {
			const text = await textOf('get_weekly_track_chart', { artist: 'Slow' })
			expect(text).toContain("doesn't appear in this period")
			expect(text).toContain('Slowdive')
			expect(text).toContain('Slowdive Tribute')
		})

		it('respects limit', async () => {
			const text = await textOf('get_weekly_track_chart', { limit: 2 })
			expect(numberedRows(text)).toHaveLength(2)
			expect(text).toContain('Showing top 2')
		})

		it('rejects limit 0 and 1001', () => {
			const { meta } = tools.get('get_weekly_track_chart')!
			expect(meta.inputSchema.safeParse({ limit: 0 }).success).toBe(false)
			expect(meta.inputSchema.safeParse({ limit: 1001 }).success).toBe(false)
		})
	})
	describe('cut-off charts', () => {
		/** `rows` artists named Artist 1…N, play counts falling to `lastPlays` on the last row. */
		const longArtistChart = (rows: number, lastPlays: number) =>
			Array.from({ length: rows }, (_, i) => ({ name: `Artist ${i + 1}`, playcount: String(lastPlays + rows - 1 - i) }))

		/** 1,000 tracks: Slowdive - Alison first with 9 plays, then other artists' tracks with 4 plays each. */
		const longTrackChart = () => [
			{ name: 'Alison', artist: { '#text': 'Slowdive' }, playcount: '9' },
			...Array.from({ length: 999 }, (_, i) => ({ name: `Track ${i + 2}`, artist: { '#text': `Other ${i + 2}` }, playcount: '4' })),
		]

		const CUT_SUMMARY = "1,000 (Last.fm's limit, so this chart is cut off)"

		beforeEach(() => {
			artists = longArtistChart(1000, 2)
			tracks = longTrackChart()
		})

		it('says an absent artist has at most N plays on a cut-off artist chart', async () => {
			const text = await textOf('get_weekly_artist_chart', { artist: 'Paper Kites' })
			expect(text).toContain(`"Paper Kites" isn't in the top 1,000 artists for this period, so it has at most 2 plays.`)
			expect(text).toContain('Last.fm stops charts at 1,000 rows; narrow from/to (a month is usually complete) to check.')
			expect(text).not.toContain("doesn't appear in this period")
		})

		it('still suggests near matches after the cut-off message', async () => {
			const text = await textOf('get_weekly_artist_chart', { artist: 'tist 100' })
			expect(text).toContain("isn't in the top 1,000 artists")
			expect(text).toContain('Did you mean: Artist 100')
		})

		it('reports the cut in the unfiltered summary', async () => {
			expect(await textOf('get_weekly_artist_chart')).toContain(CUT_SUMMARY)
			expect(await textOf('get_weekly_track_chart')).toContain(CUT_SUMMARY)
		})

		it('reports the cut in the filtered summary', async () => {
			expect(await textOf('get_weekly_artist_chart', { artist: 'Artist 3' })).toContain(CUT_SUMMARY)
			expect(await textOf('get_weekly_track_chart', { artist: 'Slowdive' })).toContain(CUT_SUMMARY)
		})

		it('shows a match on a cut-off artist chart without the absence message', async () => {
			const text = await textOf('get_weekly_artist_chart', { artist: 'artist 999' })
			expect(text).toContain('Artist 999 (3 plays)')
			expect(text).not.toContain("isn't in the top 1,000")
		})

		it('notes hidden tracks after matches on a cut-off track chart', async () => {
			const text = await textOf('get_weekly_track_chart', { artist: 'slowdive' })
			expect(text).toContain('Slowdive - Alison (9 plays)')
			expect(text).toContain('Other tracks by slowdive with 4 or fewer plays may be missing (Last.fm stops charts at 1,000 rows).')
		})

		it('says an absent artist has at most N plays on a cut-off track chart', async () => {
			const text = await textOf('get_weekly_track_chart', { artist: 'Bon Iver' })
			expect(text).toContain('No tracks by "Bon Iver" are in the top 1,000 for this period; each missing track has at most 4 plays.')
			expect(text).toContain('Last.fm stops charts at 1,000 rows; narrow from/to (a month is usually complete) to check.')
			expect(text).not.toContain('so it has at most')
			expect(text).not.toContain("doesn't appear in this period")
		})

		it('uses the singular for a cut point of 1 play', async () => {
			artists = longArtistChart(1000, 1)
			const text = await textOf('get_weekly_artist_chart', { artist: 'Paper Kites' })
			expect(text).toContain('so it has at most 1 play.')
		})

		it('treats a 999-row chart as complete', async () => {
			artists = longArtistChart(999, 2)
			const text = await textOf('get_weekly_artist_chart', { artist: 'Paper Kites' })
			expect(text).toContain("doesn't appear in this period")
			expect(text).not.toContain('cut off')
			expect(text).toContain('**Total artists in this period:** 999')
		})

		it.each(['get_weekly_artist_chart', 'get_weekly_track_chart'])('describes the %s artist filter as limited to 1,000 rows', (name) => {
			const { meta } = tools.get(name)!
			const shape = (meta.inputSchema as unknown as { shape: Record<string, { description?: string }> }).shape
			expect(shape.artist.description).toBe(
				'Only show this artist (case-insensitive). Searches every row Last.fm returns, which is at most 1,000; long ranges get cut off, so a month is safer for rare artists.',
			)
		})
	})
})
