// ABOUTME: Tests that every tool returning Last.fm data ends its result with the "Data from Last.fm" credit and the right link.
// ABOUTME: Registers the public and authenticated tools against one stub client and runs a table of cases, one or more per tool.
import { env } from 'cloudflare:test'
import { Client, InMemoryTransport } from '@modelcontextprotocol/client'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { z } from 'zod'

import type { CachedLastfmClient } from '../../../src/clients/cachedLastfm'
import { createMcpServer } from '../../../src/mcp/server'
import { registerAuthenticatedTools } from '../../../src/mcp/tools/authenticated'
import { registerPublicTools } from '../../../src/mcp/tools/public'
import { fakeLastfmHistory } from '../../helpers/fakeLastfmHistory'

type ToolResult = { content: Array<{ type: string; text: string }> }
type ToolHandler = (args: Record<string, unknown>) => Promise<ToolResult>

interface ToolMeta {
	inputSchema: z.ZodType
}

const CREDIT = '**Data from Last.fm**'
const NEXT_STEPS = '**Next steps:**'

/** The client methods the data tools call, each a vi.fn the cases stub. */
function stubClient() {
	return {
		getTrackInfo: vi.fn(),
		getArtistInfo: vi.fn(),
		getAlbumInfo: vi.fn(),
		getArtistTopTracks: vi.fn(),
		getArtistTopAlbums: vi.fn(),
		getSimilarArtists: vi.fn(),
		getSimilarTracks: vi.fn(),
		getRecentTracks: vi.fn(),
		getTopArtists: vi.fn(),
		getTopAlbums: vi.fn(),
		getTopTracks: vi.fn(),
		getLovedTracks: vi.fn(),
		getUserInfo: vi.fn(),
		getListeningStats: vi.fn(),
		getWeeklyChartList: vi.fn(),
		getWeeklyArtistChart: vi.fn(),
		getWeeklyTrackChart: vi.fn(),
		getTagTopArtists: vi.fn(),
		getRecommendationCandidates: vi.fn(),
	}
}

/** One seed artist (Slowdive) with one similar artist (Mojave 3), as the recommendation engine reads them. */
function useRecommendations(c: StubClient): void {
	c.getTopArtists.mockResolvedValue({ topartists: { artist: [{ name: 'Slowdive', playcount: '1', url: '' }], '@attr': total(1) } })
	c.getSimilarArtists.mockResolvedValue({ similarartists: { artist: [{ name: 'Mojave 3', match: '0.9', url: '' }] } })
	c.getTagTopArtists.mockResolvedValue({ topartists: { artist: [] } })
	c.getArtistTopAlbums.mockResolvedValue({ topalbums: { album: [{ name: 'Excuses for Travellers' }] } })
	c.getArtistTopTracks.mockResolvedValue({ toptracks: { track: [{ name: 'Who Do You Love' }] } })
	c.getRecommendationCandidates.mockImplementation((_username: string, _genre: string | undefined, build: () => Promise<unknown>) =>
		build(),
	)
}

/** Tools that report on the server or the session rather than Last.fm data, so they carry no credit. */
const EXEMPT_TOOLS = ['ping', 'server_info', 'lastfm_auth_status']

const KITES = 'The Paper Kites'
const KITES_SCROBBLES = [
	{ artist: KITES, track: 'Bloom', uts: Date.UTC(2016, 7, 20, 12) / 1000 },
	{ artist: 'Filler', track: 'Other', uts: Date.UTC(2016, 7, 21, 12) / 1000 },
]

/** Swaps the history-reading methods for an in-memory scrobble history, for the tools that scan it. */
function useHistory(client: StubClient): void {
	Object.assign(client, fakeLastfmHistory({ scrobbles: KITES_SCROBBLES }).client)
}

function total(n: number) {
	return { total: String(n) }
}

type StubClient = ReturnType<typeof stubClient>

interface CreditCase {
	name: string
	tool: string
	args: Record<string, unknown>
	url: string
	setup: (client: StubClient) => void
}

/** The credit appears exactly once, carries `url`, and sits above the Next steps block when there is one. */
function expectCredit(text: string, url: string): void {
	const line = `${CREDIT} → <${url}>`
	expect(text).toContain(line)
	expect(text.split(CREDIT).length - 1).toBe(1)
	const nextSteps = text.indexOf(NEXT_STEPS)
	if (nextSteps !== -1) expect(text.indexOf(line)).toBeLessThan(nextSteps)
}

function artistInfo(url: string) {
	return {
		artist: {
			name: 'Radiohead',
			url,
			stats: { playcount: '1000', listeners: '500' },
			tags: { tag: [{ name: 'alternative' }] },
			similar: { artist: [{ name: 'Muse' }] },
			bio: { summary: 'A band.' },
		},
	}
}

const CASES: CreditCase[] = [
	{
		name: 'get_artist_info with the url Last.fm returned',
		tool: 'get_artist_info',
		args: { artist: 'radiohead' },
		url: 'https://www.last.fm/music/Radiohead',
		setup: (c) => c.getArtistInfo.mockResolvedValue(artistInfo('https://www.last.fm/music/Radiohead')),
	},
	{
		name: 'get_artist_info with an empty url',
		tool: 'get_artist_info',
		args: { artist: 'radiohead' },
		url: 'https://www.last.fm/music/Radiohead',
		setup: (c) => c.getArtistInfo.mockResolvedValue(artistInfo('')),
	},
	{
		name: 'get_album_info, linked by the names Last.fm returned',
		tool: 'get_album_info',
		args: { artist: 'radiohead', album: 'ok computer' },
		url: 'https://www.last.fm/music/Radiohead/OK+Computer',
		setup: (c) =>
			c.getAlbumInfo.mockResolvedValue({
				album: {
					name: 'OK Computer',
					artist: 'Radiohead',
					playcount: '1000',
					listeners: '500',
					tags: { tag: [] },
					tracks: { track: [{ name: 'Airbag' }] },
				},
			}),
	},
	{
		name: 'get_track_info with an empty url',
		tool: 'get_track_info',
		args: { artist: 'AC/DC', track: 'T.N.T.' },
		url: 'https://www.last.fm/music/AC%2FDC/_/T.N.T.',
		setup: (c) =>
			c.getTrackInfo.mockResolvedValue({
				track: {
					name: 'T.N.T.',
					url: '',
					artist: { '#text': 'AC/DC' },
					album: { '#text': 'High Voltage' },
					playcount: '10',
					listeners: '5',
					toptags: { tag: [] },
				},
			}),
	},
	{
		name: 'get_artist_top_tracks',
		tool: 'get_artist_top_tracks',
		args: { artist: 'Sigur Rós' },
		url: 'https://www.last.fm/music/Sigur+R%C3%B3s',
		setup: (c) =>
			c.getArtistTopTracks.mockResolvedValue({ toptracks: { track: [{ name: 'Hoppípolla', playcount: '9', listeners: '3' }] } }),
	},
	{
		name: 'get_artist_top_albums',
		tool: 'get_artist_top_albums',
		args: { artist: 'Sigur Rós' },
		url: 'https://www.last.fm/music/Sigur+R%C3%B3s',
		setup: (c) => c.getArtistTopAlbums.mockResolvedValue({ topalbums: { album: [{ name: 'Takk...', playcount: '9' }] } }),
	},
	{
		name: 'get_artist_top_tracks links to the artist Last.fm resolved, not the name passed with an mbid',
		tool: 'get_artist_top_tracks',
		args: { artist: 'Madonna', mbid: 'bfcc6d75-a6a5-4bc6-8282-47aec8531818' },
		url: 'https://www.last.fm/music/Cher',
		setup: (c) =>
			c.getArtistTopTracks.mockResolvedValue({
				toptracks: { track: [{ name: 'Believe', playcount: '9', listeners: '3' }], '@attr': { artist: 'Cher' } },
			}),
	},
	{
		name: 'get_artist_top_albums links to the artist Last.fm resolved, not the name passed with an mbid',
		tool: 'get_artist_top_albums',
		args: { artist: 'Madonna', mbid: 'bfcc6d75-a6a5-4bc6-8282-47aec8531818' },
		url: 'https://www.last.fm/music/Cher',
		setup: (c) =>
			c.getArtistTopAlbums.mockResolvedValue({ topalbums: { album: [{ name: 'Believe', playcount: '9' }], '@attr': { artist: 'Cher' } } }),
	},
	{
		name: 'get_similar_artists',
		tool: 'get_similar_artists',
		args: { artist: 'Slowdive' },
		url: 'https://www.last.fm/music/Slowdive',
		setup: (c) => c.getSimilarArtists.mockResolvedValue({ similarartists: { artist: [{ name: 'Mojave 3', match: '0.9', url: '' }] } }),
	},
	{
		name: 'get_similar_tracks',
		tool: 'get_similar_tracks',
		args: { artist: 'Slowdive', track: 'Alison' },
		url: 'https://www.last.fm/music/Slowdive/_/Alison',
		setup: (c) =>
			c.getSimilarTracks.mockResolvedValue({
				similartracks: { track: [{ name: 'Blue Skied an Clear', artist: { name: 'Slowdive' }, match: '0.8', url: '' }] },
			}),
	},
	{
		name: 'get_recent_tracks',
		tool: 'get_recent_tracks',
		args: {},
		url: 'https://www.last.fm/user/rj/library',
		setup: (c) =>
			c.getRecentTracks.mockResolvedValue({
				recenttracks: {
					track: [{ name: 'Bloom', artist: { '#text': KITES }, url: '', streamable: '0', date: { uts: '1471694400', '#text': '' } }],
					'@attr': { user: 'rj', page: '1', perPage: '50', total: '1', totalPages: '1' },
				},
			}),
	},
	{
		name: 'get_recent_tracks filtered to one artist',
		tool: 'get_recent_tracks',
		args: { artist: KITES, from: Date.UTC(2016, 0, 1) / 1000, to: Date.UTC(2016, 11, 31) / 1000 },
		url: 'https://www.last.fm/user/rj/library/music/The+Paper+Kites',
		setup: useHistory,
	},
	{
		name: 'get_top_artists',
		tool: 'get_top_artists',
		args: {},
		url: 'https://www.last.fm/user/rj/library/artists',
		setup: (c) =>
			c.getTopArtists.mockResolvedValue({ topartists: { artist: [{ name: KITES, playcount: '9', url: '' }], '@attr': total(1) } }),
	},
	{
		name: "get_top_artists for another user links to that user's library",
		tool: 'get_top_artists',
		args: { username: 'other' },
		url: 'https://www.last.fm/user/other/library/artists',
		setup: (c) =>
			c.getTopArtists.mockResolvedValue({ topartists: { artist: [{ name: KITES, playcount: '9', url: '' }], '@attr': total(1) } }),
	},
	{
		name: 'get_top_albums',
		tool: 'get_top_albums',
		args: {},
		url: 'https://www.last.fm/user/rj/library/albums',
		setup: (c) =>
			c.getTopAlbums.mockResolvedValue({
				topalbums: { album: [{ name: 'States', artist: { name: KITES }, playcount: '9', url: '' }], '@attr': total(1) },
			}),
	},
	{
		name: 'get_top_tracks',
		tool: 'get_top_tracks',
		args: {},
		url: 'https://www.last.fm/user/rj/library/tracks',
		setup: (c) =>
			c.getTopTracks.mockResolvedValue({
				toptracks: { track: [{ name: 'Bloom', artist: { name: KITES }, playcount: '9', url: '' }], '@attr': total(1) },
			}),
	},
	{
		name: 'get_loved_tracks',
		tool: 'get_loved_tracks',
		args: {},
		url: 'https://www.last.fm/user/rj/loved',
		setup: (c) =>
			c.getLovedTracks.mockResolvedValue({
				lovedtracks: { track: [{ name: 'Bloom', artist: { name: KITES }, url: '' }], '@attr': total(1) },
			}),
	},
	{
		name: 'get_user_info with an empty profile url',
		tool: 'get_user_info',
		args: {},
		url: 'https://www.last.fm/user/rj',
		setup: (c) =>
			c.getUserInfo.mockResolvedValue({
				user: { name: 'rj', url: '', playcount: '100', registered: { unixtime: '1262304000' }, subscriber: '0' },
			}),
	},
	{
		name: 'get_listening_stats',
		tool: 'get_listening_stats',
		args: {},
		url: 'https://www.last.fm/user/rj/library',
		setup: (c) =>
			c.getListeningStats.mockResolvedValue({
				totalScrobbles: 100,
				topGenres: [],
				listeningTrends: { averageTracksPerDay: 1, mostActiveDay: 'Monday', recentActivity: 5 },
				topArtistsCount: 1,
				topAlbumsCount: 1,
			}),
	},
	{
		name: 'get_weekly_chart_list',
		tool: 'get_weekly_chart_list',
		args: {},
		url: 'https://www.last.fm/user/rj/library',
		setup: (c) => c.getWeeklyChartList.mockResolvedValue({ weeklychartlist: { chart: [{ from: '1471132800', to: '1471737600' }] } }),
	},
	{
		name: 'get_weekly_artist_chart',
		tool: 'get_weekly_artist_chart',
		args: {},
		url: 'https://www.last.fm/user/rj/library/artists',
		setup: (c) =>
			c.getWeeklyArtistChart.mockResolvedValue({
				weeklyartistchart: {
					artist: [{ name: KITES, url: '', playcount: '9', '@attr': { rank: '1' } }],
					'@attr': { user: 'rj', from: '1471132800', to: '1471737600' },
				},
			}),
	},
	{
		name: 'get_weekly_track_chart',
		tool: 'get_weekly_track_chart',
		args: {},
		url: 'https://www.last.fm/user/rj/library/tracks',
		setup: (c) =>
			c.getWeeklyTrackChart.mockResolvedValue({
				weeklytrackchart: {
					track: [{ name: 'Bloom', artist: { '#text': KITES }, url: '', streamable: '0', playcount: '9', '@attr': { rank: '1' } }],
					'@attr': { user: 'rj', from: '1471132800', to: '1471737600' },
				},
			}),
	},
	{
		name: 'get_artist_history',
		tool: 'get_artist_history',
		args: { artist: 'paper kites' },
		url: 'https://www.last.fm/user/rj/library/music/The+Paper+Kites',
		setup: useHistory,
	},
	{
		name: 'get_music_recommendations',
		tool: 'get_music_recommendations',
		args: {},
		url: 'https://www.last.fm/user/rj/library',
		setup: useRecommendations,
	},
]

describe('Last.fm credit in tool results', () => {
	const tools = new Map<string, { meta: ToolMeta; handler: ToolHandler }>()
	let client: StubClient
	let signedIn: boolean

	beforeEach(() => {
		tools.clear()
		client = stubClient()
		signedIn = true
		const server = {
			registerTool: (name: string, meta: ToolMeta, handler: ToolHandler) => {
				tools.set(name, { meta, handler })
			},
		}
		const session = () => (signedIn ? { username: 'rj', sessionKey: 'key' } : null)
		registerPublicTools(server as never, client as unknown as CachedLastfmClient, session)
		registerAuthenticatedTools(server as never, client as unknown as CachedLastfmClient, session)
	})

	/** Calls the handler with arguments parsed by the tool's own schema, as the SDK does. */
	async function textOf(tool: string, args: Record<string, unknown>): Promise<string> {
		const { meta, handler } = tools.get(tool)!
		const result = await handler(meta.inputSchema.parse(args) as Record<string, unknown>)
		return result.content[0].text
	}

	it.each(CASES)('$name', async ({ tool, args, url, setup }) => {
		setup(client)
		expectCredit(await textOf(tool, args), url)
	})

	it('links each recommended artist to its Last.fm page, under its ListenToMore line', async () => {
		useRecommendations(client)
		const text = await textOf('get_music_recommendations', {})
		expect(text).toMatch(/\*\*ListenToMore:\*\*[^\n]*Mojave\+3[^\n]*\n\*\*Last\.fm:\*\* <https:\/\/www\.last\.fm\/music\/Mojave\+3>\n/)
	})

	it('covers every data tool the production server advertises', async () => {
		const { server } = createMcpServer(env)
		const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
		const mcpClient = new Client({ name: 'attribution-guard', version: '0.0.0' })
		await Promise.all([server.connect(serverTransport), mcpClient.connect(clientTransport)])
		const { tools: advertised } = await mcpClient.listTools()

		const dataTools = advertised
			.map((t) => t.name)
			.filter((name) => !EXEMPT_TOOLS.includes(name))
			.sort()
		const covered = [...new Set(CASES.map((c) => c.tool))].sort()
		expect(
			dataTools.filter((name) => !covered.includes(name)),
			'data tools with no credit case',
		).toEqual([])
		expect(dataTools).toEqual(covered)
	})

	it.each(EXEMPT_TOOLS)('leaves the credit off %s', async (tool) => {
		expect(await textOf(tool, {})).not.toContain(CREDIT)
	})

	it('leaves the credit off tool errors', async () => {
		client.getArtistInfo.mockRejectedValue(new Error('boom'))
		expect(await textOf('get_artist_info', { artist: 'Radiohead' })).not.toContain(CREDIT)
	})

	it('leaves the credit off the sign-in message', async () => {
		signedIn = false
		expect(await textOf('get_top_artists', {})).not.toContain(CREDIT)
	})
})
