// ABOUTME: Tests that every tool returning Last.fm data ends its result with the "Data from Last.fm" credit and the right link.
// ABOUTME: Registers the public and authenticated tools against one stub client and runs a table of cases, one or more per tool.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { z } from 'zod'

import type { CachedLastfmClient } from '../../../src/clients/cachedLastfm'
import { registerAuthenticatedTools } from '../../../src/mcp/tools/authenticated'
import { registerPublicTools } from '../../../src/mcp/tools/public'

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
	}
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
	const line = `${CREDIT} → ${url}`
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
]

describe('Last.fm credit in tool results', () => {
	const tools = new Map<string, { meta: ToolMeta; handler: ToolHandler }>()
	let client: StubClient

	beforeEach(() => {
		tools.clear()
		client = stubClient()
		const server = {
			registerTool: (name: string, meta: ToolMeta, handler: ToolHandler) => {
				tools.set(name, { meta, handler })
			},
		}
		const session = () => ({ username: 'rj', sessionKey: 'key' })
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
})
