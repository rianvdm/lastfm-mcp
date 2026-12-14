// ABOUTME: Smart caching utility with TTL-based expiration, request deduplication, and KV storage.
// ABOUTME: Provides optimized cache TTLs per Last.fm endpoint type to reduce API calls.
import { countCacheHit, countCacheMiss } from './cacheTally'

// KVNamespace is available globally in Cloudflare Workers runtime
declare global {
	interface KVNamespace {
		get(key: string): Promise<string | null>
		get<ExpectedValue = unknown>(key: string, type: 'json'): Promise<ExpectedValue | null>
		put(key: string, value: string, options?: { expirationTtl?: number }): Promise<void>
		list(options?: { prefix?: string; limit?: number }): Promise<{ keys: Array<{ name: string }> }>
		delete(key: string): Promise<void>
	}
}

export interface CacheConfig {
	// User data (changes frequently)
	userRecentTracks: number // 5 minutes
	userTopArtists: number // 1 hour
	userTopAlbums: number // 1 hour
	userTopTracks: number // 1 hour
	userLovedTracks: number // 30 minutes
	userInfo: number // 6 hours
	userListeningStats: number // 1 hour
	userRecommendations: number // 1 hour

	// Temporal data (changes rarely - historical data)
	userWeeklyChartList: number // 24 hours
	userWeeklyArtistChart: number // 24 hours
	userWeeklyTrackChart: number // 24 hours

	// Static music data (changes rarely)
	trackInfo: number // 24 hours
	artistInfo: number // 24 hours
	albumInfo: number // 24 hours
	artistTopTracks: number // 24 hours
	artistTopAlbums: number // 24 hours
	similarArtists: number // 7 days
	similarTracks: number // 7 days
	tagTopArtists: number // 7 days
}

export const DEFAULT_CACHE_CONFIG: CacheConfig = {
	// User data (changes frequently)
	userRecentTracks: 5 * 60, // 5 minutes in seconds
	userTopArtists: 60 * 60, // 1 hour in seconds
	userTopAlbums: 60 * 60, // 1 hour in seconds
	userTopTracks: 60 * 60, // 1 hour in seconds
	userLovedTracks: 30 * 60, // 30 minutes in seconds
	userInfo: 6 * 60 * 60, // 6 hours in seconds
	userListeningStats: 60 * 60, // 1 hour in seconds
	userRecommendations: 60 * 60, // 1 hour in seconds

	// Temporal data (changes rarely - historical data)
	userWeeklyChartList: 24 * 60 * 60, // 24 hours in seconds
	userWeeklyArtistChart: 24 * 60 * 60, // 24 hours in seconds
	userWeeklyTrackChart: 24 * 60 * 60, // 24 hours in seconds

	// Static music data (changes rarely)
	trackInfo: 24 * 60 * 60, // 24 hours in seconds
	artistInfo: 24 * 60 * 60, // 24 hours in seconds
	albumInfo: 24 * 60 * 60, // 24 hours in seconds
	artistTopTracks: 24 * 60 * 60, // 24 hours in seconds
	artistTopAlbums: 24 * 60 * 60, // 24 hours in seconds
	similarArtists: 7 * 24 * 60 * 60, // 7 days in seconds
	similarTracks: 7 * 24 * 60 * 60, // 7 days in seconds
	tagTopArtists: 7 * 24 * 60 * 60, // 7 days in seconds
}

export interface CacheEntry<T> {
	data: T
	timestamp: number
	expiresAt: number
	version: string // For cache versioning/invalidation
}

export interface GetOrFetchOptions<T> {
	/** Skip the cache read and fetch fresh data. */
	forceRefresh?: boolean
	/** Treat a cached entry older than this many seconds as a miss. */
	maxAge?: number
	/** Return false to hand the fetched value back without writing it to KV, e.g. for an incomplete result. */
	shouldCache?: (value: T) => boolean
}

export interface PendingRequest {
	promise: Promise<unknown>
	timestamp: number
}

export class SmartCache {
	private kv: KVNamespace
	private config: CacheConfig
	private pendingRequests = new Map<string, PendingRequest>()
	private readonly CACHE_VERSION = '1.0.0'

	constructor(kv: KVNamespace, config: Partial<CacheConfig> = {}) {
		this.kv = kv
		this.config = { ...DEFAULT_CACHE_CONFIG, ...config }
	}

	/**
	 * Generate cache key with proper namespacing
	 */
	private getCacheKey(type: keyof CacheConfig, identifier: string): string {
		return `cache:${type}:${identifier}`
	}

	/**
	 * Generate deduplication key for pending requests
	 */
	private getDedupeKey(type: keyof CacheConfig, identifier: string): string {
		return `pending:${type}:${identifier}`
	}

	/**
	 * Get data from cache
	 */
	async get<T>(type: keyof CacheConfig, identifier: string): Promise<T | null> {
		try {
			const cacheKey = this.getCacheKey(type, identifier)
			const cached = await this.kv.get(cacheKey)

			if (!cached) {
				return null
			}

			const entry: CacheEntry<T> = JSON.parse(cached)

			// Check if cache entry has expired
			if (Date.now() > entry.expiresAt) {
				// Clean up expired entry asynchronously
				this.kv.delete(cacheKey).catch(console.error)
				return null
			}

			// Check cache version compatibility
			if (entry.version !== this.CACHE_VERSION) {
				// Clean up incompatible cache entry
				this.kv.delete(cacheKey).catch(console.error)
				return null
			}

			return entry.data
		} catch (error) {
			console.error('Cache get error:', error)
			return null
		}
	}

	/**
	 * Set data in cache with TTL
	 */
	async set<T>(type: keyof CacheConfig, identifier: string, data: T): Promise<void> {
		try {
			const ttl = this.config[type]
			const now = Date.now()

			const entry: CacheEntry<T> = {
				data,
				timestamp: now,
				expiresAt: now + ttl * 1000,
				version: this.CACHE_VERSION,
			}

			const cacheKey = this.getCacheKey(type, identifier)
			await this.kv.put(cacheKey, JSON.stringify(entry), {
				expirationTtl: ttl,
			})
		} catch (error) {
			console.error('Cache set error:', error)
			// Don't throw - caching failures shouldn't break the app
		}
	}

	/**
	 * Get data with automatic caching and request deduplication
	 */
	async getOrFetch<T>(type: keyof CacheConfig, identifier: string, fetcher: () => Promise<T>, options?: GetOrFetchOptions<T>): Promise<T> {
		const dedupeKey = this.getDedupeKey(type, identifier)

		// Check if there's already a pending request for this data
		const pending = this.pendingRequests.get(dedupeKey)
		if (pending) {
			console.log(`Deduplicating request for ${type}:${identifier}`)
			countCacheHit()
			return pending.promise as Promise<T>
		}

		// Check cache first (unless force refresh)
		if (!options?.forceRefresh) {
			const cached = await this.get<T>(type, identifier)
			if (cached) {
				// Check if cache is still fresh enough (optional maxAge override)
				if (options?.maxAge) {
					const cacheKey = this.getCacheKey(type, identifier)
					const cacheEntry = await this.kv.get(cacheKey)
					if (cacheEntry) {
						const entry: CacheEntry<T> = JSON.parse(cacheEntry)
						const age = (Date.now() - entry.timestamp) / 1000
						if (age > options.maxAge) {
							// Cache is too old, fetch fresh data
						} else {
							countCacheHit()
							return cached
						}
					}
				} else {
					countCacheHit()
					return cached
				}
			}
		}

		// Create new request and add to pending requests
		countCacheMiss()
		const promise = this.fetchAndCache(type, identifier, fetcher, options?.shouldCache)
		this.pendingRequests.set(dedupeKey, {
			promise,
			timestamp: Date.now(),
		})

		// Clean up pending request when done (success or failure).
		// `.finally()` returns a derived promise that rejects whenever `promise`
		// does. The caller handles rejection through the returned `promise`, so
		// swallow it here or every failed fetch also raises an unhandled rejection.
		promise
			.finally(() => {
				this.pendingRequests.delete(dedupeKey)
			})
			.catch(() => {})

		return promise
	}

	/**
	 * Fetch data and cache it
	 */
	private async fetchAndCache<T>(
		type: keyof CacheConfig,
		identifier: string,
		fetcher: () => Promise<T>,
		shouldCache?: (value: T) => boolean,
	): Promise<T> {
		try {
			console.log(`Fetching fresh data for ${type}:${identifier}`)
			const data = await fetcher()

			// Cache the fresh data unless the caller marked it unfit to keep; every waiter still gets it
			if (!shouldCache || shouldCache(data)) {
				await this.set(type, identifier, data)
			}

			return data
		} catch (error) {
			console.error(`Failed to fetch ${type}:${identifier}:`, error)
			throw error
		}
	}

	/**
	 * Invalidate cache entries by pattern
	 */
	async invalidate(pattern: string): Promise<void> {
		try {
			// List keys matching the pattern
			const keys = await this.kv.list({ prefix: `cache:${pattern}` })

			// Delete matching keys
			const deletePromises = keys.keys.map((key) => this.kv.delete(key.name))
			await Promise.all(deletePromises)

			console.log(`Invalidated ${keys.keys.length} cache entries matching: ${pattern}`)
		} catch (error) {
			console.error('Cache invalidation error:', error)
		}
	}

	/**
	 * Get cache statistics
	 */
	async getStats(): Promise<{
		totalEntries: number
		entriesByType: Record<string, number>
		pendingRequests: number
	}> {
		try {
			const allKeys = await this.kv.list({ prefix: 'cache:' })
			const entriesByType: Record<string, number> = {}

			for (const key of allKeys.keys) {
				const parts = key.name.split(':')
				if (parts.length >= 2) {
					const type = parts[1]
					entriesByType[type] = (entriesByType[type] || 0) + 1
				}
			}

			return {
				totalEntries: allKeys.keys.length,
				entriesByType,
				pendingRequests: this.pendingRequests.size,
			}
		} catch (error) {
			console.error('Cache stats error:', error)
			return {
				totalEntries: 0,
				entriesByType: {},
				pendingRequests: this.pendingRequests.size,
			}
		}
	}

	/**
	 * Clean up old pending requests (called periodically)
	 */
	cleanupPendingRequests(): void {
		const now = Date.now()
		const maxAge = 5 * 60 * 1000 // 5 minutes

		for (const [key, pending] of this.pendingRequests.entries()) {
			if (now - pending.timestamp > maxAge) {
				console.warn(`Cleaning up stale pending request: ${key}`)
				this.pendingRequests.delete(key)
			}
		}
	}
}

/**
 * Cache key generators for consistent naming
 */
export const CacheKeys = {
	// User data keys
	userRecentTracks: (username: string, limit?: number, from?: number, to?: number, page?: number) =>
		`${username}:${limit || 50}:${from || ''}:${to || ''}:${page || 1}`,

	userTopArtists: (username: string, period?: string, limit?: number) => `${username}:${period || 'overall'}:${limit || 50}`,

	userTopAlbums: (username: string, period?: string, limit?: number) => `${username}:${period || 'overall'}:${limit || 50}`,

	userTopTracks: (username: string, period?: string, limit?: number) => `${username}:${period || 'overall'}:${limit || 50}`,

	userLovedTracks: (username: string, limit?: number) => `${username}:${limit || 50}`,

	userInfo: (username: string) => username,

	userListeningStats: (username: string, period?: string) => `${username}:${period || 'overall'}`,

	// Ranked recommendation candidates per user and genre; the v2 prefix keeps them apart from the old recommendations shape.
	// A supplied genre sits under `tag:` so the genre "all" can't share the no-genre entry; blank counts as no genre.
	recommendationCandidates: (username: string, genre?: string) => {
		const tag = genre?.trim().toLowerCase()
		return tag ? `v2:${username}:tag:${encodeURIComponent(tag)}` : `v2:${username}:all`
	},

	// Static music data keys
	trackInfo: (artist: string, track: string, username?: string) =>
		`${encodeURIComponent(artist)}:${encodeURIComponent(track)}:${username || 'global'}`,

	// Autocorrected lookups get a suffix, so plain keys stay as they were
	artistInfo: (artist: string, username?: string, autocorrect = false) =>
		`${encodeURIComponent(artist)}:${username || 'global'}${autocorrect ? ':autocorrect' : ''}`,

	albumInfo: (artist: string, album: string, username?: string) =>
		`${encodeURIComponent(artist)}:${encodeURIComponent(album)}:${username || 'global'}`,

	artistTopTracks: (artist: string, limit?: number) => `${encodeURIComponent(artist)}:${limit || 10}`,

	artistTopAlbums: (artist: string, limit?: number) => `${encodeURIComponent(artist)}:${limit || 10}`,

	similarArtists: (artist: string, limit?: number) => `${encodeURIComponent(artist)}:${limit || 30}`,

	similarTracks: (artist: string, track: string, limit?: number) =>
		`${encodeURIComponent(artist)}:${encodeURIComponent(track)}:${limit || 30}`,

	// Last.fm tags are case-insensitive, so every spelling of a tag shares one entry
	tagTopArtists: (tag: string, limit: number) => `${encodeURIComponent(tag.trim().toLowerCase())}:${limit}`,

	// Temporal data keys
	userWeeklyChartList: (username: string) => username,

	userWeeklyArtistChart: (username: string, from?: number, to?: number) => `${username}:${from || ''}:${to || ''}`,

	userWeeklyTrackChart: (username: string, from?: number, to?: number) => `${username}:${from || ''}:${to || ''}`,
}

/**
 * Helper for creating Last.fm-specific cache instances
 */
export function createLastfmCache(kv?: KVNamespace): SmartCache {
	if (!kv) {
		console.log('No KV storage available, falling back to direct client')
		// Return a mock cache that doesn't actually cache anything
		return {
			async get() {
				return null
			},
			async set(): Promise<void> {
				return
			},
			async getOrFetch<T>(_type: keyof CacheConfig, _key: string, fetcher: () => Promise<T>, _options?: GetOrFetchOptions<T>): Promise<T> {
				// Without KV every lookup goes to Last.fm and nothing is stored, so the options have nothing to do
				countCacheMiss()
				return fetcher()
			},
			async invalidate(): Promise<void> {
				return
			},
			async invalidatePattern(): Promise<void> {
				return
			},
			getStats: async () => {
				return { totalEntries: 0, entriesByType: {}, pendingRequests: 0 }
			},
			cleanupPendingRequests() {
				return
			},
		} as unknown as SmartCache
	}

	return new SmartCache(kv, {
		// Tune cache TTLs based on data freshness requirements
		userRecentTracks: 5 * 60, // Recent tracks change frequently
		userTopArtists: 60 * 60, // Top artists change slower
		userTopAlbums: 60 * 60, // Top albums change slower
		userTopTracks: 60 * 60, // Top tracks change slower
		userLovedTracks: 30 * 60, // Loved tracks change occasionally
		userInfo: 6 * 60 * 60, // User profiles rarely change
		userListeningStats: 60 * 60, // Stats can be cached for an hour
		userRecommendations: 60 * 60, // Candidate lists follow the user's listening, so keep them an hour

		// Temporal data is historical and changes very rarely
		userWeeklyChartList: 24 * 60 * 60, // Chart list rarely changes
		userWeeklyArtistChart: 24 * 60 * 60, // Historical data is stable
		userWeeklyTrackChart: 24 * 60 * 60, // Historical data is stable

		// Static music data can be cached for a long time
		trackInfo: 24 * 60 * 60, // Track data is mostly static
		artistInfo: 24 * 60 * 60, // Artist data is mostly static
		albumInfo: 24 * 60 * 60, // Album data is mostly static
		artistTopTracks: 24 * 60 * 60, // Artist top tracks change slowly
		artistTopAlbums: 24 * 60 * 60, // Artist top albums change slowly
		similarArtists: 7 * 24 * 60 * 60, // Similar artists rarely change
		similarTracks: 7 * 24 * 60 * 60, // Similar tracks rarely change
		tagTopArtists: 7 * 24 * 60 * 60, // A tag's top artists shift slowly and are shared by all users
	})
}
