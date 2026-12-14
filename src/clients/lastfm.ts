// ABOUTME: Last.fm API client for fetching user listening data and public music information.
// ABOUTME: Wraps all Last.fm API endpoints with typed interfaces and retry-enabled HTTP calls.

import { countLastfmRequest } from '../utils/cacheTally'
import { withPolicy } from '../utils/lastfmRequestPolicy'
import { fetchWithRetry, type RetryOptions } from '../utils/retry'

// Last.fm API response interfaces
export interface LastfmTrack {
	name: string
	artist: {
		'#text': string
		mbid?: string
	}
	album?: {
		'#text': string
		mbid?: string
	}
	url: string
	streamable: string
	listeners?: string
	playcount?: string
	mbid?: string
	date?: {
		uts: string
		'#text': string
	}
	image?: Array<{
		'#text': string
		size: 'small' | 'medium' | 'large' | 'extralarge'
	}>
	/** user.getRecentTracks marks the track playing now with `nowplaying: 'true'`; that row has no `date`. */
	'@attr'?: {
		nowplaying?: string
	}
	loved?: string
}

export interface LastfmTag {
	name: string
	url: string
	count?: number
}

export interface LastfmAlbumTrack {
	name: string
	duration?: string
	'@attr': {
		rank: string
	}
	artist: {
		name: string
		mbid?: string
		url?: string
	}
}

export interface LastfmArtist {
	name: string
	playcount: string
	listeners?: string
	mbid?: string
	url: string
	streamable?: string
	image?: Array<{
		'#text': string
		size: 'small' | 'medium' | 'large' | 'extralarge' | 'mega'
	}>
	'@attr'?: {
		rank: string
	}
	stats?: {
		listeners: string
		playcount: string
		userplaycount?: string
	}
	bio?: {
		published: string
		summary: string
		content: string
	}
	similar?: {
		artist?: LastfmArtist | LastfmArtist[]
	}
	tags?: {
		tag?: LastfmTag | LastfmTag[]
	}
}

export interface LastfmAlbum {
	name: string
	artist:
		| string
		| {
				name: string
				mbid?: string
				url?: string
		  }
	playcount?: string
	mbid?: string
	url: string
	image?: Array<{
		'#text': string
		size: 'small' | 'medium' | 'large' | 'extralarge'
	}>
	'@attr'?: {
		rank: string
	}
	listeners?: string
	tags?: {
		tag: Array<{
			name: string
			url: string
			count?: number
		}>
	}
	tracks?: {
		track: Array<{
			name: string
			duration?: string
			'@attr'?: {
				rank: string
			}
			artist?: {
				name: string
				mbid?: string
				url?: string
			}
		}>
	}
	wiki?: {
		published: string
		summary: string
		content: string
	}
}

export interface LastfmUser {
	name: string
	realname?: string
	image?: Array<{
		'#text': string
		size: 'small' | 'medium' | 'large' | 'extralarge'
	}>
	url: string
	country?: string
	age?: string
	gender?: string
	subscriber: string
	playcount: string
	playlists: string
	bootstrap: string
	registered: {
		unixtime: string
		'#text': string
	}
	type: string
}

export interface LastfmRecentTracksResponse {
	recenttracks: {
		track: LastfmTrack[]
		'@attr': {
			user: string
			totalPages: string
			page: string
			perPage: string
			total: string
		}
	}
}

export interface LastfmTopArtistsResponse {
	topartists: {
		artist: LastfmArtist[]
		'@attr': {
			user: string
			totalPages: string
			page: string
			perPage: string
			total: string
		}
	}
}

export interface LastfmTopAlbumsResponse {
	topalbums: {
		album: LastfmAlbum[]
		'@attr': {
			user: string
			totalPages: string
			page: string
			perPage: string
			total: string
		}
	}
}

export interface LastfmTopTracksResponse {
	toptracks: {
		track: Array<
			LastfmTrack & {
				duration?: string
				playcount: string
				'@attr'?: {
					rank: string
				}
			}
		>
		'@attr': {
			user: string
			totalPages: string
			page: string
			perPage: string
			total: string
		}
	}
}

export interface LastfmArtistTopTracksResponse {
	toptracks: {
		track: Array<
			LastfmTrack & {
				listeners: string
				playcount: string
				'@attr'?: {
					rank: string
				}
			}
		>
		'@attr': {
			artist: string
		}
	}
}

export interface LastfmArtistTopAlbumsResponse {
	topalbums: {
		album: Array<
			LastfmAlbum & {
				playcount: string
				'@attr'?: {
					rank: string
				}
			}
		>
		'@attr': {
			artist: string
		}
	}
}

export interface LastfmLovedTracksResponse {
	lovedtracks: {
		track: LastfmTrack[]
		'@attr': {
			user: string
			totalPages: string
			page: string
			perPage: string
			total: string
		}
	}
}

export interface LastfmTrackInfoResponse {
	track: LastfmTrack & {
		duration?: string
		listeners: string
		playcount: string
		userplaycount?: string
		userloved?: string
		// Last.fm returns `tag` as an array for many tags, a bare object for one,
		// or omits it entirely. See toArray() in utils/toArray.ts.
		toptags?: {
			tag?: LastfmTag | LastfmTag[]
		}
		wiki?: {
			published: string
			summary: string
			content: string
		}
		similar?: {
			track?: LastfmTrack | LastfmTrack[]
		}
	}
}

export interface LastfmArtistInfoResponse {
	artist: LastfmArtist & {
		stats: {
			listeners: string
			playcount: string
			userplaycount?: string
		}
		similar?: {
			artist?: LastfmArtist | LastfmArtist[]
		}
		tags?: {
			tag?: LastfmTag | LastfmTag[]
		}
		bio: {
			published: string
			summary: string
			content: string
		}
	}
}

export interface LastfmAlbumInfoResponse {
	album: LastfmAlbum & {
		listeners: string
		playcount: string
		userplaycount?: string
		// Last.fm returns `track`/`tag` as an array for many, a bare object for
		// one, or omits it entirely. See toArray() in utils/toArray.ts.
		tracks?: {
			track?: LastfmAlbumTrack | LastfmAlbumTrack[]
		}
		tags?: {
			tag?: LastfmTag | LastfmTag[]
		}
		wiki?: {
			published: string
			summary: string
			content: string
		}
	}
}

export interface LastfmUserInfoResponse {
	user: LastfmUser
}

export interface LastfmSimilarArtistsResponse {
	similarartists: {
		artist: Array<
			LastfmArtist & {
				match: string
			}
		>
		'@attr': {
			artist: string
		}
	}
}

export interface LastfmTagTopArtistsResponse {
	topartists: {
		artist: Array<
			LastfmArtist & {
				'@attr'?: {
					rank: string
				}
			}
		>
	}
}

export interface LastfmSimilarTracksResponse {
	similartracks: {
		track: Array<
			LastfmTrack & {
				match: string
			}
		>
		'@attr': {
			artist: string
			track: string
		}
	}
}

export interface LastfmWeeklyChartListResponse {
	weeklychartlist: {
		chart: Array<{
			from: string
			to: string
		}>
	}
}

export interface LastfmWeeklyArtistChartResponse {
	weeklyartistchart: {
		artist: Array<
			LastfmArtist & {
				playcount: string
				'@attr': {
					rank: string
				}
			}
		>
		'@attr': {
			user: string
			from: string
			to: string
		}
	}
}

export interface LastfmWeeklyTrackChartResponse {
	weeklytrackchart: {
		track: Array<
			LastfmTrack & {
				playcount: string
				'@attr': {
					rank: string
				}
			}
		>
		'@attr': {
			user: string
			from: string
			to: string
		}
	}
}

export interface LastfmError {
	error: number
	message: string
}

type LastfmApiResponse<T> = T | LastfmError

export class LastfmClient {
	private apiKey: string
	private baseUrl = 'https://ws.audioscrobbler.com/2.0/'

	// Last.fm specific retry configuration
	private readonly lastfmRetryOptions: RetryOptions = {
		maxRetries: 3,
		initialDelayMs: 1000,
		maxDelayMs: 15000,
		backoffMultiplier: 2,
		jitterFactor: 0.1,
	}

	constructor(apiKey: string) {
		this.apiKey = apiKey
	}

	/**
	 * Make a request to the Last.fm API
	 */
	private async makeRequest<T extends object>(params: Record<string, string>): Promise<T> {
		const searchParams = new URLSearchParams({
			api_key: this.apiKey,
			format: 'json',
			...params,
		})

		// Under a request policy the whole exchange, body included, holds a concurrency slot, the policy's retry limits
		// replace the client's, and the policy's signal aborts the fetch at the deadline. Outside one, withPolicy passes
		// no overrides and no signal. Last.fm's own errors are thrown inside the exchange, so the policy sees error 29.
		return withPolicy(async (policyRetry, signal) => {
			const retryOptions: RetryOptions = { ...this.lastfmRetryOptions, ...policyRetry }
			const response = await fetchWithRetry(
				`${this.baseUrl}?${searchParams.toString()}`,
				{
					method: 'GET',
					headers: {
						'User-Agent': 'lastfm-mcp/1.0.0',
					},
					...(signal && { signal }),
				},
				{
					...retryOptions,
					// Counts every HTTP attempt, retries included. An onAttempt already in the options (the policy's budget
					// charge) runs first, so an attempt it refuses by throwing never reaches Last.fm and isn't counted.
					onAttempt: (attempt) => {
						retryOptions.onAttempt?.(attempt)
						countLastfmRequest()
					},
				},
			)
			const data = (await response.json()) as LastfmApiResponse<T>
			if ('error' in data) {
				throw new Error(`Last.fm API error ${data.error}: ${data.message}`)
			}
			return data as T
		})
	}

	/**
	 * Get user's recent tracks
	 */
	async getRecentTracks(username: string, limit = 50, from?: number, to?: number, page?: number): Promise<LastfmRecentTracksResponse> {
		const params: Record<string, string> = {
			method: 'user.getRecentTracks',
			user: username,
			limit: limit.toString(),
		}

		if (from) params.from = from.toString()
		if (to) params.to = to.toString()
		if (page) params.page = page.toString()

		return this.makeRequest<LastfmRecentTracksResponse>(params)
	}

	/**
	 * Get user's top artists
	 */
	async getTopArtists(
		username: string,
		period: '7day' | '1month' | '3month' | '6month' | '12month' | 'overall' = 'overall',
		limit = 50,
	): Promise<LastfmTopArtistsResponse> {
		return this.makeRequest<LastfmTopArtistsResponse>({
			method: 'user.getTopArtists',
			user: username,
			period,
			limit: limit.toString(),
		})
	}

	/**
	 * Get user's top albums
	 */
	async getTopAlbums(
		username: string,
		period: '7day' | '1month' | '3month' | '6month' | '12month' | 'overall' = 'overall',
		limit = 50,
	): Promise<LastfmTopAlbumsResponse> {
		return this.makeRequest<LastfmTopAlbumsResponse>({
			method: 'user.getTopAlbums',
			user: username,
			period,
			limit: limit.toString(),
		})
	}

	/**
	 * Get user's top tracks
	 */
	async getTopTracks(
		username: string,
		period: '7day' | '1month' | '3month' | '6month' | '12month' | 'overall' = 'overall',
		limit = 50,
	): Promise<LastfmTopTracksResponse> {
		return this.makeRequest<LastfmTopTracksResponse>({
			method: 'user.getTopTracks',
			user: username,
			period,
			limit: limit.toString(),
		})
	}

	/**
	 * Get an artist's most-played tracks (global, not user-specific)
	 */
	async getArtistTopTracks(artist: string, limit = 10, mbid?: string): Promise<LastfmArtistTopTracksResponse> {
		const params: Record<string, string> = {
			method: 'artist.getTopTracks',
			artist,
			limit: limit.toString(),
		}
		if (mbid) params.mbid = mbid
		return this.makeRequest<LastfmArtistTopTracksResponse>(params)
	}

	/**
	 * Get an artist's most-played albums (global, not user-specific)
	 */
	async getArtistTopAlbums(artist: string, limit = 10, mbid?: string): Promise<LastfmArtistTopAlbumsResponse> {
		const params: Record<string, string> = {
			method: 'artist.getTopAlbums',
			artist,
			limit: limit.toString(),
		}
		if (mbid) params.mbid = mbid
		return this.makeRequest<LastfmArtistTopAlbumsResponse>(params)
	}

	/**
	 * Get user's loved tracks
	 */
	async getLovedTracks(username: string, limit = 50): Promise<LastfmLovedTracksResponse> {
		return this.makeRequest<LastfmLovedTracksResponse>({
			method: 'user.getLovedTracks',
			user: username,
			limit: limit.toString(),
		})
	}

	/**
	 * Get track information
	 */
	async getTrackInfo(artist: string, track: string, username?: string): Promise<LastfmTrackInfoResponse> {
		const params: Record<string, string> = {
			method: 'track.getInfo',
			artist,
			track,
		}

		if (username) params.username = username

		return this.makeRequest<LastfmTrackInfoResponse>(params)
	}

	/**
	 * Get artist information. Last.fm doesn't autocorrect by default: "Paper Kites" returns its own record. With
	 * `autocorrect` it returns the record Last.fm maps the name to ("The Paper Kites").
	 */
	async getArtistInfo(artist: string, username?: string, autocorrect = false): Promise<LastfmArtistInfoResponse> {
		const params: Record<string, string> = {
			method: 'artist.getInfo',
			artist,
		}

		if (username) params.username = username
		if (autocorrect) params.autocorrect = '1'

		return this.makeRequest<LastfmArtistInfoResponse>(params)
	}

	/**
	 * Get album information
	 */
	async getAlbumInfo(artist: string, album: string, username?: string): Promise<LastfmAlbumInfoResponse> {
		const params: Record<string, string> = {
			method: 'album.getInfo',
			artist,
			album,
		}

		if (username) params.username = username

		return this.makeRequest<LastfmAlbumInfoResponse>(params)
	}

	/**
	 * Get user information
	 */
	async getUserInfo(username: string): Promise<LastfmUserInfoResponse> {
		return this.makeRequest<LastfmUserInfoResponse>({
			method: 'user.getInfo',
			user: username,
		})
	}

	/**
	 * Get similar artists
	 */
	async getSimilarArtists(artist: string, limit = 30): Promise<LastfmSimilarArtistsResponse> {
		return this.makeRequest<LastfmSimilarArtistsResponse>({
			method: 'artist.getSimilar',
			artist,
			limit: limit.toString(),
		})
	}

	/**
	 * Get a tag's top artists, most-tagged first; an unknown tag returns an empty list, not an error
	 */
	async getTagTopArtists(tag: string, limit = 500): Promise<LastfmTagTopArtistsResponse> {
		return this.makeRequest<LastfmTagTopArtistsResponse>({
			method: 'tag.getTopArtists',
			tag,
			limit: limit.toString(),
		})
	}

	/**
	 * Get similar tracks
	 */
	async getSimilarTracks(artist: string, track: string, limit = 30): Promise<LastfmSimilarTracksResponse> {
		return this.makeRequest<LastfmSimilarTracksResponse>({
			method: 'track.getSimilar',
			artist,
			track,
			limit: limit.toString(),
		})
	}

	/**
	 * Get user's weekly chart list (available date ranges)
	 */
	async getWeeklyChartList(username: string): Promise<LastfmWeeklyChartListResponse> {
		return this.makeRequest<LastfmWeeklyChartListResponse>({
			method: 'user.getWeeklyChartList',
			user: username,
		})
	}

	/**
	 * Get user's weekly artist chart for a specific date range
	 */
	async getWeeklyArtistChart(username: string, from?: number, to?: number): Promise<LastfmWeeklyArtistChartResponse> {
		const params: Record<string, string> = {
			method: 'user.getWeeklyArtistChart',
			user: username,
		}

		if (from) params.from = from.toString()
		if (to) params.to = to.toString()

		return this.makeRequest<LastfmWeeklyArtistChartResponse>(params)
	}

	/**
	 * Get user's weekly track chart for a specific date range
	 */
	async getWeeklyTrackChart(username: string, from?: number, to?: number): Promise<LastfmWeeklyTrackChartResponse> {
		const params: Record<string, string> = {
			method: 'user.getWeeklyTrackChart',
			user: username,
		}

		if (from) params.from = from.toString()
		if (to) params.to = to.toString()

		return this.makeRequest<LastfmWeeklyTrackChartResponse>(params)
	}
}
