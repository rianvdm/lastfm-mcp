// ABOUTME: Tests the get_artist_history tool: sign-in, username, timezone handling, and next steps.
// ABOUTME: Drives the registered handler through a stub server and an in-memory Last.fm history.
import { describe, it, expect, beforeEach } from 'vitest'
import type { z } from 'zod'

import { AUTH_REQUIRED_HEADING, registerAuthenticatedTools } from '../../../src/mcp/tools/authenticated'
import { LASTFM_READ } from '../../../src/mcp/tools/annotations'
import { fakeLastfmHistory, type FakeScrobble } from '../../helpers/fakeLastfmHistory'

type ToolHandler = (args: Record<string, unknown>) => Promise<{ content: Array<{ type: string; text: string }> }>

interface ToolMeta {
	inputSchema: z.ZodType
	annotations?: unknown
}

const KITES = 'The Paper Kites'
const NEW_YEAR = Date.UTC(2015, 11, 31, 13) / 1000 // 02:00 on 1 Jan 2016 in Auckland
const scrobbles: FakeScrobble[] = [
	{ artist: KITES, track: 'New Year', uts: NEW_YEAR },
	{ artist: KITES, track: 'Bloom', uts: Date.UTC(2016, 7, 20, 12) / 1000 },
]

describe('get_artist_history', () => {
	let tool: { meta: ToolMeta; handler: ToolHandler }
	let requests: string[]
	let signedIn: boolean

	beforeEach(() => {
		signedIn = true
		const fake = fakeLastfmHistory({ scrobbles })
		requests = fake.requests
		const server = {
			registerTool: (name: string, meta: ToolMeta, handler: ToolHandler) => {
				if (name === 'get_artist_history') tool = { meta, handler }
			},
		}
		registerAuthenticatedTools(server as never, fake.client, () => (signedIn ? { username: 'rj', sessionKey: 'key' } : null))
	})

	async function textOf(args: Record<string, unknown>): Promise<string> {
		const result = await tool.handler(tool.meta.inputSchema.parse(args) as Record<string, unknown>)
		return result.content[0].text
	}

	it('is a read-only Last.fm tool', () => {
		expect(tool.meta.annotations).toEqual(LASTFM_READ)
	})

	it('asks to sign in when signed out', async () => {
		signedIn = false
		expect(await textOf({ artist: KITES })).toMatch(new RegExp(`^${AUTH_REQUIRED_HEADING.replace(/\*/g, '\\*')}`))
	})

	it("traces another user's history when given a username", async () => {
		const text = await textOf({ artist: KITES, username: 'other' })

		expect(text).toContain(`🎤 Artist history for other: ${KITES}`)
		expect(requests.some((r) => r.includes('"other"'))).toBe(true)
		expect(requests.some((r) => r.includes('"rj"'))).toBe(false)
		expect(text).toMatch(/get_weekly_track_chart\([^)]*username="other"\)/)
	})

	it('uses UTC by default', async () => {
		expect(await textOf({ artist: KITES })).toContain('Plays per year: 2015: 1 · 2016: 1')
	})

	it('moves year boundaries with the timezone', async () => {
		expect(await textOf({ artist: KITES, timezone: 'Pacific/Auckland' })).toContain('Plays per year: 2016: 2')
	})

	it('falls back to UTC for an unrecognised timezone', async () => {
		const text = await textOf({ artist: KITES, timezone: 'Mars/Olympus' })

		expect(text.startsWith('⚠️ Unrecognized timezone "Mars/Olympus" — falling back to UTC.')).toBe(true)
		expect(text).toContain('Plays per year: 2015: 1 · 2016: 1')
	})

	it('suggests the peak year track chart and the first-play month', async () => {
		const text = await textOf({ artist: KITES })

		expect(text).toContain(
			`get_weekly_track_chart(from=${Date.UTC(2015, 0, 1) / 1000}, to=${Date.UTC(2016, 0, 1) / 1000 - 1}, artist="${KITES}")`,
		)
		expect(text).toContain(
			`get_recent_tracks(artist="${KITES}", from=${Date.UTC(2015, 11, 1) / 1000}, to=${Date.UTC(2016, 0, 1) / 1000 - 1})`,
		)
	})
})
