// ABOUTME: Tests for LastfmClient, the typed Last.fm API client.
// ABOUTME: Covers request formation, response parsing, error handling, retry options, request counting and the request policy.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

import { LastfmClient } from '../../src/clients/lastfm'
import { runWithCacheTally, type CacheTally } from '../../src/utils/cacheTally'
import { RequestBudgetExceeded, isRateLimited, runWithRequestPolicy, type RequestPolicy } from '../../src/utils/lastfmRequestPolicy'
import { fetchWithRetry } from '../../src/utils/retry'
import type {
	LastfmRecentTracksResponse,
	LastfmTopArtistsResponse,
	LastfmTopAlbumsResponse,
	LastfmLovedTracksResponse,
	LastfmTrackInfoResponse,
	LastfmArtistInfoResponse,
	LastfmAlbumInfoResponse,
	LastfmUserInfoResponse,
	LastfmSimilarArtistsResponse,
	LastfmSimilarTracksResponse,
	LastfmError,
} from '../../src/clients/lastfm'

// Mock fetchWithRetry to control API responses
vi.mock('../../src/utils/retry', () => ({
	fetchWithRetry: vi.fn(),
}))

const mockFetchWithRetry = vi.mocked(fetchWithRetry)

// Mock realistic Last.fm API responses
const mockRecentTracksResponse: LastfmRecentTracksResponse = {
	recenttracks: {
		track: [
			{
				name: 'Bohemian Rhapsody',
				artist: { '#text': 'Queen', mbid: 'abc123' },
				album: { '#text': 'A Night at the Opera', mbid: 'def456' },
				url: 'https://www.last.fm/music/Queen/_/Bohemian+Rhapsody',
				streamable: '0',
				date: { uts: '1642123456', '#text': '14 Jan 2022, 12:30' },
				image: [
					{ '#text': 'small.jpg', size: 'small' },
					{ '#text': 'medium.jpg', size: 'medium' },
				],
			},
		],
		'@attr': {
			user: 'testuser',
			totalPages: '1',
			page: '1',
			perPage: '50',
			total: '1',
		},
	},
}

const mockArtistInfoResponse: LastfmArtistInfoResponse = {
	artist: {
		name: 'Queen',
		mbid: 'abc123',
		url: 'https://www.last.fm/music/Queen',
		image: [{ '#text': 'artist.jpg', size: 'large' }],
		streamable: '0',
		stats: {
			listeners: '4000000',
			playcount: '100000000',
		},
		similar: {
			artist: [
				{
					name: 'Led Zeppelin',
					url: 'https://www.last.fm/music/Led+Zeppelin',
					image: [{ '#text': 'led.jpg', size: 'medium' }],
					playcount: '50000000',
				},
			],
		},
		tags: {
			tag: [
				{ name: 'rock', url: 'https://www.last.fm/tag/rock', count: 100 },
				{ name: 'classic rock', url: 'https://www.last.fm/tag/classic+rock', count: 95 },
			],
		},
		bio: {
			published: '2022-01-01 12:00:00',
			summary: 'Queen are a British rock band...',
			content: 'Queen are a British rock band formed in London in 1970...',
		},
	},
}

const mockErrorResponse: LastfmError = {
	error: 6,
	message: 'User not found',
}

describe('LastfmClient', () => {
	let client: LastfmClient
	const mockApiKey = 'test-api-key'

	beforeEach(() => {
		client = new LastfmClient(mockApiKey)
		vi.clearAllMocks()
		vi.useFakeTimers()
	})

	afterEach(() => {
		vi.useRealTimers()
		vi.restoreAllMocks()
	})

	describe('constructor', () => {
		it('should initialize with API key', () => {
			expect(client).toBeInstanceOf(LastfmClient)
		})
	})

	describe('request throttling', () => {
		it('should throttle requests to respect rate limits', async () => {
			const mockResponse = {
				json: vi.fn().mockResolvedValue(mockRecentTracksResponse),
			}
			mockFetchWithRetry.mockResolvedValue(mockResponse)

			// Make first request
			const promise1 = client.getRecentTracks('testuser')

			// Advance time by 100ms (less than 250ms throttle)
			vi.advanceTimersByTime(100)

			// Make second request immediately
			const promise2 = client.getRecentTracks('testuser')

			// Should delay second request by ~150ms more
			vi.advanceTimersByTime(150)

			await Promise.all([promise1, promise2])

			// Should have made exactly 2 requests
			expect(mockFetchWithRetry).toHaveBeenCalledTimes(2)
		})

		it('should not throttle if enough time has passed', async () => {
			const mockResponse = {
				json: vi.fn().mockResolvedValue(mockRecentTracksResponse),
			}
			mockFetchWithRetry.mockResolvedValue(mockResponse)

			// Make first request
			await client.getRecentTracks('testuser')

			// Advance time by more than throttle delay
			vi.advanceTimersByTime(300)

			// Make second request
			await client.getRecentTracks('testuser')

			expect(mockFetchWithRetry).toHaveBeenCalledTimes(2)
		})
	})

	describe('API request formation', () => {
		it('should form correct URL with parameters', async () => {
			const mockResponse = {
				json: vi.fn().mockResolvedValue(mockRecentTracksResponse),
			}
			mockFetchWithRetry.mockResolvedValue(mockResponse)

			await client.getRecentTracks('testuser', 25)

			expect(mockFetchWithRetry).toHaveBeenCalledWith(
				expect.stringContaining('api_key=test-api-key'),
				expect.objectContaining({
					method: 'GET',
					headers: {
						'User-Agent': 'lastfm-mcp/1.0.0',
					},
				}),
				expect.any(Object),
			)

			const [url] = mockFetchWithRetry.mock.calls[0]
			expect(url).toContain('method=user.getRecentTracks')
			expect(url).toContain('user=testuser')
			expect(url).toContain('limit=25')
			expect(url).toContain('format=json')
		})

		it('should include optional parameters when provided', async () => {
			const mockResponse = {
				json: vi.fn().mockResolvedValue(mockRecentTracksResponse),
			}
			mockFetchWithRetry.mockResolvedValue(mockResponse)

			await client.getRecentTracks('testuser', 50, 1640000000, 1650000000)

			const [url] = mockFetchWithRetry.mock.calls[0]
			expect(url).toContain('from=1640000000')
			expect(url).toContain('to=1650000000')
		})
	})

	describe('API response parsing', () => {
		it('should parse successful response correctly', async () => {
			const mockResponse = {
				json: vi.fn().mockResolvedValue(mockRecentTracksResponse),
			}
			mockFetchWithRetry.mockResolvedValue(mockResponse)

			const result = await client.getRecentTracks('testuser')

			expect(result).toEqual(mockRecentTracksResponse)
			expect(result.recenttracks.track[0]).toMatchObject({
				name: 'Bohemian Rhapsody',
				artist: { '#text': 'Queen' },
				album: { '#text': 'A Night at the Opera' },
			})
		})

		it('should handle complex nested data structures', async () => {
			const mockResponse = {
				json: vi.fn().mockResolvedValue(mockArtistInfoResponse),
			}
			mockFetchWithRetry.mockResolvedValue(mockResponse)

			const result = await client.getArtistInfo('Queen')

			expect(result.artist.similar.artist).toHaveLength(1)
			expect(result.artist.tags.tag).toHaveLength(2)
			expect(result.artist.bio.content).toContain('British rock band')
		})

		it('should preserve all metadata and attributes', async () => {
			const mockResponse = {
				json: vi.fn().mockResolvedValue(mockRecentTracksResponse),
			}
			mockFetchWithRetry.mockResolvedValue(mockResponse)

			const result = await client.getRecentTracks('testuser')

			expect(result.recenttracks['@attr']).toMatchObject({
				user: 'testuser',
				totalPages: '1',
				page: '1',
				perPage: '50',
				total: '1',
			})
		})
	})

	describe('error handling', () => {
		it('should throw error for Last.fm API errors', async () => {
			const mockResponse = {
				json: vi.fn().mockResolvedValue(mockErrorResponse),
			}
			mockFetchWithRetry.mockResolvedValue(mockResponse)

			await expect(client.getRecentTracks('nonexistentuser')).rejects.toThrow('Last.fm API error 6: User not found')
		})

		it('should handle network errors gracefully', async () => {
			mockFetchWithRetry.mockRejectedValue(new Error('Network error'))

			await expect(client.getRecentTracks('testuser')).rejects.toThrow('Network error')
		})

		it('should handle malformed JSON responses', async () => {
			const mockResponse = {
				json: vi.fn().mockRejectedValue(new Error('Invalid JSON')),
			}
			mockFetchWithRetry.mockResolvedValue(mockResponse)

			await expect(client.getRecentTracks('testuser')).rejects.toThrow('Invalid JSON')
		})

		it('should handle empty responses', async () => {
			const mockResponse = {
				json: vi.fn().mockResolvedValue(null),
			}
			mockFetchWithRetry.mockResolvedValue(mockResponse)

			await expect(client.getRecentTracks('testuser')).rejects.toThrow()
		})
	})

	describe('API method implementations', () => {
		beforeEach(() => {
			const mockResponse = {
				json: vi.fn().mockResolvedValue({}),
			}
			mockFetchWithRetry.mockResolvedValue(mockResponse)
		})

		it('should call getTopArtists with correct parameters', async () => {
			await client.getTopArtists('testuser', '1month', 25)

			const [url] = mockFetchWithRetry.mock.calls[0]
			expect(url).toContain('method=user.getTopArtists')
			expect(url).toContain('user=testuser')
			expect(url).toContain('period=1month')
			expect(url).toContain('limit=25')
		})

		it('should call getTopAlbums with correct parameters', async () => {
			await client.getTopAlbums('testuser', '3month', 30)

			const [url] = mockFetchWithRetry.mock.calls[0]
			expect(url).toContain('method=user.getTopAlbums')
			expect(url).toContain('period=3month')
			expect(url).toContain('limit=30')
		})

		it('should call getLovedTracks with correct parameters', async () => {
			await client.getLovedTracks('testuser', 100)

			const [url] = mockFetchWithRetry.mock.calls[0]
			expect(url).toContain('method=user.getLovedTracks')
			expect(url).toContain('limit=100')
		})

		it('should call getTrackInfo with optional username', async () => {
			await client.getTrackInfo('Queen', 'Bohemian Rhapsody', 'testuser')

			const [url] = mockFetchWithRetry.mock.calls[0]
			expect(url).toContain('method=track.getInfo')
			expect(url).toContain('artist=Queen')
			expect(url).toContain('track=Bohemian+Rhapsody')
			expect(url).toContain('username=testuser')
			expect(url).not.toContain('autocorrect')
		})

		it('should ask Last.fm to autocorrect the artist only when asked', async () => {
			await client.getArtistInfo('Paper Kites', 'testuser', true)

			const [url] = mockFetchWithRetry.mock.calls[0]
			expect(url).toContain('autocorrect=1')
		})

		it('should call getTrackInfo without username', async () => {
			await client.getTrackInfo('Queen', 'Bohemian Rhapsody')

			const [url] = mockFetchWithRetry.mock.calls[0]
			expect(url).not.toContain('username=')
		})

		it('should call getArtistInfo with correct parameters', async () => {
			await client.getArtistInfo('Queen', 'testuser')

			const [url] = mockFetchWithRetry.mock.calls[0]
			expect(url).toContain('method=artist.getInfo')
			expect(url).toContain('artist=Queen')
			expect(url).toContain('username=testuser')
		})

		it('should call getAlbumInfo with correct parameters', async () => {
			await client.getAlbumInfo('Queen', 'A Night at the Opera')

			const [url] = mockFetchWithRetry.mock.calls[0]
			expect(url).toContain('method=album.getInfo')
			expect(url).toContain('artist=Queen')
			expect(url).toContain('album=A+Night+at+the+Opera')
		})

		it('should call getUserInfo with correct parameters', async () => {
			await client.getUserInfo('testuser')

			const [url] = mockFetchWithRetry.mock.calls[0]
			expect(url).toContain('method=user.getInfo')
			expect(url).toContain('user=testuser')
		})

		it('should call getSimilarArtists with correct parameters', async () => {
			await client.getSimilarArtists('Queen', 20)

			const [url] = mockFetchWithRetry.mock.calls[0]
			expect(url).toContain('method=artist.getSimilar')
			expect(url).toContain('artist=Queen')
			expect(url).toContain('limit=20')
		})

		it('should call getTagTopArtists with correct parameters', async () => {
			await client.getTagTopArtists('shoegaze', 500)

			const [url] = mockFetchWithRetry.mock.calls[0]
			expect(url).toContain('method=tag.getTopArtists&tag=shoegaze&limit=500')
		})

		it('should default getTagTopArtists to 500 artists', async () => {
			await client.getTagTopArtists('post rock')

			const [url] = mockFetchWithRetry.mock.calls[0]
			expect(url).toContain('tag=post+rock')
			expect(url).toContain('limit=500')
		})

		it('should call getSimilarTracks with correct parameters', async () => {
			await client.getSimilarTracks('Queen', 'Bohemian Rhapsody', 15)

			const [url] = mockFetchWithRetry.mock.calls[0]
			expect(url).toContain('method=track.getSimilar')
			expect(url).toContain('artist=Queen')
			expect(url).toContain('track=Bohemian+Rhapsody')
			expect(url).toContain('limit=15')
		})
	})

	describe('retry logic integration', () => {
		it('should use retry options for API calls', async () => {
			const mockResponse = {
				json: vi.fn().mockResolvedValue(mockRecentTracksResponse),
			}
			mockFetchWithRetry.mockResolvedValue(mockResponse)

			await client.getRecentTracks('testuser')

			expect(mockFetchWithRetry).toHaveBeenCalledWith(
				expect.any(String),
				expect.any(Object),
				expect.objectContaining({
					maxRetries: 3,
					initialDelayMs: 1000,
					maxDelayMs: 15000,
					backoffMultiplier: 2,
					jitterFactor: 0.1,
				}),
			)
		})

		it('should count every HTTP attempt into the current tally', async () => {
			const actual = await vi.importActual<typeof import('../../src/utils/retry')>('../../src/utils/retry')
			mockFetchWithRetry.mockImplementationOnce(actual.fetchWithRetry)
			vi.spyOn(console, 'log').mockImplementation(() => {})
			const fetchSpy = vi
				.spyOn(globalThis, 'fetch')
				.mockResolvedValueOnce(new Response('Rate limited', { status: 429 }))
				.mockResolvedValueOnce(Response.json(mockArtistInfoResponse))
			const tally: CacheTally = { hits: 0, misses: 0, requests: 0 }

			const promise = runWithCacheTally(tally, () => client.getArtistInfo('Queen'))
			await vi.advanceTimersByTimeAsync(2000)
			await promise

			expect(fetchSpy).toHaveBeenCalledTimes(2)
			expect(tally.requests).toBe(2)
		})
	})

	describe('request policy', () => {
		const policy: RequestPolicy = { maxRequests: 40, deadlineMs: 8000, maxConcurrent: 4, maxRetries: 1, maxRetryDelayMs: 2000 }

		beforeEach(async () => {
			const actual = await vi.importActual<typeof import('../../src/utils/retry')>('../../src/utils/retry')
			mockFetchWithRetry.mockImplementation(actual.fetchWithRetry)
			vi.spyOn(console, 'log').mockImplementation(() => {})
		})

		afterEach(() => {
			// restoreAllMocks leaves vi.fn implementations in place; later tests expect the bare mock
			mockFetchWithRetry.mockReset()
		})

		it('should retry at most once under a policy', async () => {
			const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response('Rate limited', { status: 429 }))

			const promise = runWithRequestPolicy(policy, () => client.getArtistInfo('Queen')).catch((e: unknown) => e)
			await vi.advanceTimersByTimeAsync(2000)
			const error = await promise

			expect(fetchSpy).toHaveBeenCalledTimes(2)
			expect(error).toBeInstanceOf(Error)
			expect(isRateLimited(error)).toBe(true)
		})

		it('should keep the default retry options outside a policy', async () => {
			vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json(mockArtistInfoResponse))

			await client.getArtistInfo('Queen')

			expect(mockFetchWithRetry).toHaveBeenCalledWith(
				expect.any(String),
				expect.any(Object),
				expect.objectContaining({ maxRetries: 3, maxDelayMs: 15000 }),
			)
		})

		it('should count an attempt the budget accepts and neither send nor count one it refuses', async () => {
			const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json(mockArtistInfoResponse))
			const tally: CacheTally = { hits: 0, misses: 0, requests: 0 }

			const error = await runWithCacheTally(tally, () =>
				runWithRequestPolicy({ ...policy, maxRequests: 1 }, async () => {
					await client.getArtistInfo('Queen')
					return client.getArtistInfo('Queen').catch((e: unknown) => e)
				}),
			)

			expect(error).toBeInstanceOf(RequestBudgetExceeded)
			expect(fetchSpy).toHaveBeenCalledTimes(1)
			expect(tally.requests).toBe(1)
		})

		it('should not send or count a retry the budget refuses', async () => {
			const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response('Rate limited', { status: 429 }))
			const tally: CacheTally = { hits: 0, misses: 0, requests: 0 }

			const promise = runWithCacheTally(tally, () =>
				runWithRequestPolicy({ ...policy, maxRequests: 1 }, () => client.getArtistInfo('Queen')),
			).catch((e: unknown) => e)
			await vi.advanceTimersByTimeAsync(2000)
			const error = await promise

			expect(error).toBeInstanceOf(RequestBudgetExceeded)
			expect((error as RequestBudgetExceeded).reason).toBe('budget')
			expect(fetchSpy).toHaveBeenCalledTimes(1)
			expect(tally.requests).toBe(1)
		})

		it('should abort a hung fetch at the deadline and report it as a deadline refusal', async () => {
			let signal: AbortSignal | null | undefined
			const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation((_input, init) => {
				signal = init?.signal
				// A fetch that only ever ends by being aborted, as a hung Last.fm request would
				return new Promise<Response>((_resolve, reject) => init?.signal?.addEventListener('abort', () => reject(init.signal?.reason)))
			})

			const promise = runWithRequestPolicy(policy, () => client.getArtistInfo('Queen')).catch((e: unknown) => e)
			await vi.advanceTimersByTimeAsync(policy.deadlineMs)
			const error = await promise

			expect(signal?.aborted).toBe(true)
			expect(error).toBeInstanceOf(RequestBudgetExceeded)
			expect((error as RequestBudgetExceeded).reason).toBe('deadline')
			expect(fetchSpy).toHaveBeenCalledTimes(1)
		})

		it('should send nothing more once a request fails with HTTP 429 after its retry', async () => {
			const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response('Rate limited', { status: 429 }))
			const tally: CacheTally = { hits: 0, misses: 0, requests: 0 }

			const promise = runWithCacheTally(tally, () =>
				runWithRequestPolicy({ ...policy, maxConcurrent: 1 }, async () => {
					const first = client.getArtistInfo('Queen').catch((e: unknown) => e)
					// Queued behind the first request for the only slot
					const queued = client.getArtistInfo('Slowdive').catch((e: unknown) => e)
					const settled = await Promise.all([first, queued])
					const later = await client.getArtistInfo('Ride').catch((e: unknown) => e)
					return [...settled, later]
				}),
			)
			// Long enough for every request to fail with its retry if the rate limit didn't stop them
			await vi.advanceTimersByTimeAsync(policy.deadlineMs)
			const [first, queued, later] = await promise

			expect(isRateLimited(first)).toBe(true)
			for (const refused of [queued, later]) {
				expect(refused).toBeInstanceOf(RequestBudgetExceeded)
				expect((refused as RequestBudgetExceeded).reason).toBe('rate_limited')
			}
			expect(fetchSpy).toHaveBeenCalledTimes(2)
			expect(tally.requests).toBe(2)
		})

		it('should send nothing more once Last.fm answers with error 29', async () => {
			const fetchSpy = vi
				.spyOn(globalThis, 'fetch')
				.mockImplementation(async () => Response.json({ error: 29, message: 'Rate limit exceeded' }))
			const tally: CacheTally = { hits: 0, misses: 0, requests: 0 }

			const [first, queued, later] = await runWithCacheTally(tally, () =>
				runWithRequestPolicy({ ...policy, maxConcurrent: 1 }, async () => {
					const first = client.getArtistInfo('Queen').catch((e: unknown) => e)
					const queued = client.getArtistInfo('Slowdive').catch((e: unknown) => e)
					const settled = await Promise.all([first, queued])
					const later = await client.getArtistInfo('Ride').catch((e: unknown) => e)
					return [...settled, later]
				}),
			)

			expect(isRateLimited(first)).toBe(true)
			expect((first as Error).message).toBe('Last.fm API error 29: Rate limit exceeded')
			for (const refused of [queued, later]) {
				expect(refused).toBeInstanceOf(RequestBudgetExceeded)
				expect((refused as RequestBudgetExceeded).reason).toBe('rate_limited')
			}
			expect(fetchSpy).toHaveBeenCalledTimes(1)
			expect(tally.requests).toBe(1)
		})

		it('should keep sending after a Last.fm error other than 29', async () => {
			const fetchSpy = vi
				.spyOn(globalThis, 'fetch')
				.mockResolvedValueOnce(Response.json(mockErrorResponse))
				.mockResolvedValueOnce(Response.json(mockArtistInfoResponse))

			const [first, second] = await runWithRequestPolicy(policy, async () => [
				await client.getArtistInfo('Nobody').catch((e: unknown) => e),
				await client.getArtistInfo('Queen'),
			])

			expect((first as Error).message).toBe('Last.fm API error 6: User not found')
			expect(second).toEqual(mockArtistInfoResponse)
			expect(fetchSpy).toHaveBeenCalledTimes(2)
		})

		it('should send no abort signal outside a policy', async () => {
			const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json(mockArtistInfoResponse))

			await client.getArtistInfo('Queen')

			expect(fetchSpy.mock.calls[0][1]).not.toHaveProperty('signal')
		})
	})

	describe('parameter validation', () => {
		it('should handle special characters in parameters', async () => {
			const mockResponse = {
				json: vi.fn().mockResolvedValue({}),
			}
			mockFetchWithRetry.mockResolvedValue(mockResponse)

			await client.getTrackInfo('Motörhead', 'Ace of Spades')

			const [url] = mockFetchWithRetry.mock.calls[0]
			expect(url).toContain('artist=Mot%C3%B6rhead')
			expect(url).toContain('track=Ace+of+Spades')
		})

		it('should handle empty and whitespace parameters', async () => {
			const mockResponse = {
				json: vi.fn().mockResolvedValue({}),
			}
			mockFetchWithRetry.mockResolvedValue(mockResponse)

			await client.getTrackInfo('  Artist  ', '  Track  ')

			const [url] = mockFetchWithRetry.mock.calls[0]
			expect(url).toContain('artist=++Artist++')
			expect(url).toContain('track=++Track++')
		})
	})

	describe('rate limiting compliance', () => {
		it('should respect Last.fm rate limits with proper delays', async () => {
			const mockResponse = {
				json: vi.fn().mockResolvedValue(mockRecentTracksResponse),
			}
			mockFetchWithRetry.mockResolvedValue(mockResponse)

			const startTime = Date.now()

			// Make multiple requests
			const promises = Array.from({ length: 3 }, () => client.getRecentTracks('testuser'))

			// Should complete all requests with proper throttling
			vi.advanceTimersByTime(1000) // Advance enough time for all throttling
			await Promise.all(promises)

			expect(mockFetchWithRetry).toHaveBeenCalledTimes(3)
		})
	})
})
