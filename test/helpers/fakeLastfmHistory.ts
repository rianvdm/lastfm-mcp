// ABOUTME: An in-memory Last.fm history standing in for CachedLastfmClient in artist-history tests.
// ABOUTME: Caps charts at 1,000 rows like Last.fm, memoises requests like the cache, and charges misses to the request policy.
import type { CachedLastfmClient } from '../../src/clients/cachedLastfm'
import { normalizeArtistName } from '../../src/mcp/tools/artistMatch'
import { withPolicy } from '../../src/utils/lastfmRequestPolicy'

/** One scrobble; `uts` 0 is a scrobble Last.fm dates 1 Jan 1970. */
export interface FakeScrobble {
	artist: string
	track: string
	uts: number
}

export interface FakeHistoryOptions {
	scrobbles: FakeScrobble[]
	/** Spellings Last.fm treats as one record, by lower-cased name. Unlisted names get a record per lower-cased name. */
	records?: Record<string, { url: string; name: string }>
	/** What an autocorrected lookup maps a lower-cased name to. */
	corrections?: Record<string, string>
	/** A record's play count as an earlier, cached lookup saw it, by record name. A forceRefresh lookup reads the real count. */
	cachedTotals?: Record<string, number>
	/** Makes a request fail with the returned message instead of answering. */
	failWhen?: (method: string, args: unknown[]) => string | undefined
	/** Milliseconds each uncached request takes. */
	delayMs?: number
}

const CHART_ROWS = 1000

/** `artists` filler artists with `playsEach` plays each, all in the day starting at `startUts`. Enough to cut any chart. */
export function fillerWeek(startUts: number, artists = 1000, playsEach = 2): FakeScrobble[] {
	const scrobbles: FakeScrobble[] = []
	for (let a = 0; a < artists; a++) {
		for (let p = 0; p < playsEach; p++)
			scrobbles.push({ artist: `Filler ${a + 1}`, track: `Filler track ${p + 1}`, uts: startUts + a * 10 + p })
	}
	return scrobbles
}

export function fakeLastfmHistory(options: FakeHistoryOptions): {
	client: CachedLastfmClient
	requests: string[]
	/** The most requests of each method that were in flight at once. */
	peakInFlight: Record<string, number>
} {
	const requests: string[] = []
	const inFlight: Record<string, number> = {}
	const peakInFlight: Record<string, number> = {}
	const memo = new Map<string, unknown>()
	const scrobbles = [...options.scrobbles].sort((a, b) => b.uts - a.uts)

	const recordOf = (name: string) => {
		const lower = normalizeArtistName(name)
		const known = options.records?.[lower]
		if (known) return known
		// The record takes the spelling that appears first in the test's own list
		const first = options.scrobbles.find((s) => normalizeArtistName(s.artist) === lower)
		return { url: `https://www.last.fm/music/${encodeURIComponent(lower)}`, name: first?.artist ?? name }
	}

	/** Answers once per distinct call, charging the active policy on each miss. */
	async function request<T>(method: string, args: unknown[], answer: () => T, forceRefresh = false): Promise<T> {
		const key = `${method}(${args.map((a) => JSON.stringify(a ?? null)).join(',')})`
		if (memo.has(key) && !forceRefresh) return memo.get(key) as T
		const value = await withPolicy(async (retry) => {
			retry.onAttempt?.(1)
			inFlight[method] = (inFlight[method] ?? 0) + 1
			peakInFlight[method] = Math.max(peakInFlight[method] ?? 0, inFlight[method])
			try {
				if (options.delayMs) await new Promise((resolve) => setTimeout(resolve, options.delayMs))
			} finally {
				inFlight[method]--
			}
			const failure = options.failWhen?.(method, args)
			if (failure) throw new Error(failure)
			return answer()
		})
		requests.push(key)
		memo.set(key, value)
		return value
	}

	const inRange = (uts: number, from?: number, to?: number) =>
		(from === undefined ? true : uts >= from && uts > 0) && (to === undefined || uts <= to)

	const client = {
		getRecentTracks: (username: string, limit = 50, from?: number, to?: number, page = 1) =>
			request('getRecentTracks', [username, limit, from, to, page], () => {
				const rows = scrobbles.filter((s) => inRange(s.uts, from, to))
				const totalPages = Math.max(1, Math.ceil(rows.length / limit))
				return {
					recenttracks: {
						track: rows.slice((page - 1) * limit, page * limit).map((s) => ({
							name: s.track,
							artist: { '#text': s.artist },
							url: '',
							streamable: '0',
							date: { uts: String(s.uts), '#text': '' },
						})),
						'@attr': {
							user: username,
							page: String(page),
							perPage: String(limit),
							total: String(rows.length),
							totalPages: String(totalPages),
						},
					},
				}
			}),

		getWeeklyArtistChart: (username: string, from?: number, to?: number) =>
			request('getWeeklyArtistChart', [username, from, to], () => {
				const plays = new Map<string, number>()
				for (const s of scrobbles) {
					if (s.uts <= 0 || (from !== undefined && s.uts < from) || (to !== undefined && s.uts > to)) continue
					const name = recordOf(s.artist).name
					plays.set(name, (plays.get(name) ?? 0) + 1)
				}
				const rows = [...plays.entries()]
					.sort(([a, x], [b, y]) => y - x || a.localeCompare(b))
					.slice(0, CHART_ROWS)
					.map(([name, count], i) => ({ name, playcount: String(count), url: '', '@attr': { rank: String(i + 1) } }))
				return { weeklyartistchart: { artist: rows, '@attr': { user: username, from: String(from ?? ''), to: String(to ?? '') } } }
			}),

		getArtistInfo: (artist: string, username?: string, autocorrect = false, opts: { forceRefresh?: boolean } = {}) =>
			request(
				'getArtistInfo',
				[artist, username, autocorrect],
				() => {
					const corrected = autocorrect ? options.corrections?.[normalizeArtistName(artist)] : undefined
					const record = recordOf(corrected ?? artist)
					const plays = scrobbles.filter((s) => recordOf(s.artist).url === record.url).length
					const isKnown = plays > 0 || Object.values(options.records ?? {}).some((r) => r.url === record.url)
					if (!isKnown) throw new Error('Last.fm API error 6: The artist you supplied could not be found')
					const userplaycount = opts.forceRefresh ? plays : (options.cachedTotals?.[record.name] ?? plays)
					return {
						artist: {
							name: record.name,
							url: record.url,
							stats: { listeners: '0', playcount: '0', userplaycount: String(userplaycount) },
							bio: { published: '', summary: '', content: '' },
						},
					}
				},
				opts.forceRefresh,
			),
	}

	return { client: client as unknown as CachedLastfmClient, requests, peakInFlight }
}
