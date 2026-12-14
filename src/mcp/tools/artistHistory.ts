// ABOUTME: Traces one artist through a user's whole Last.fm history: total, plays per year, undated plays, first and last play.
// ABOUTME: Works around the 1,000-row chart cap by splitting cut-off ranges only while plays are missing, under one request policy.
import type { CachedLastfmClient } from '../../clients/cachedLastfm'
import type { LastfmArtistInfoResponse, LastfmTrack } from '../../clients/lastfm'
import { localYearMonth, periodStartUTC } from '../../utils/dateFormat'
import {
	ARTIST_HISTORY_POLICY,
	RequestBudgetExceeded,
	runWithRequestPolicy,
	withinDeadline,
	type RequestPolicy,
} from '../../utils/lastfmRequestPolicy'
import { artistKey, normalizeArtistName, suggestArtistNames } from './artistMatch'
import { SCAN_PAGE_SIZE, isNowPlaying, scanArtistScrobbles } from './artistScan'
import { chartCut } from './chartLimit'
import { toArray } from './formatters'

/** 2002-01-01T00:00Z. Scrobbles at or before it count as undated: Last.fm reports bad timestamps as 1 Jan 1970. */
export const UNDATED_FLOOR = 1009843200

/** A range this short that's still cut off is reported as unresolved rather than split again. */
const MIN_SPLIT_SECONDS = 7 * 86400

export interface HistoryPlay {
	uts: number
	track: string
	artist: string
}

export interface YearCount {
	year: number
	plays: number
	/** False when some of the year couldn't be counted: `plays` is then a lower bound. */
	exact: boolean
}

export type HistoryStop = 'budget' | 'deadline' | 'rate_limited' | 'lastfm_error'

export interface ArtistHistory {
	username: string
	query: string
	/** Record names counted, most plays first. */
	spellings: string[]
	/** The larger of Last.fm's total and the plays counted (charts can be fresher than a cached total). */
	total: number
	/** null when the undated scan didn't finish. */
	undated: number | null
	/** Ascending; exact zero-play years left out. */
	years: YearCount[]
	first: HistoryPlay | null
	last: HistoryPlay | null
	/** Earliest and latest years with counted plays; used when first or last is null. */
	firstYear?: number
	lastYear?: number
	/** True when the user has no dated scrobbles at all. */
	noDatedPlays: boolean
	complete: boolean
	stoppedBy?: HistoryStop
	/** Week-long ranges still cut off without a record that has plays missing. */
	unresolvedWeeks: number
	/** Near-miss names from the yearly charts, only when nothing was found. */
	suggestions: string[]
}

export interface TraceOptions {
	timezone: string
	/** Unix seconds; defaults to the time of the call. */
	now?: number
	policy?: RequestPolicy
}

/** One Last.fm record (a distinct artist page): its total for the user and every spelling seen for it. */
interface ArtistRecord {
	url: string
	name: string
	total: number
	/** Normalised spellings that belong to this record. */
	names: Set<string>
}

/** One chart range. Children split it in two once a record it doesn't list still has plays missing. */
interface ChartNode {
	from: number
	/** The range's calendar end; splits halve from..end, so they fall on the same dates however late the call is. */
	end: number
	/** What the chart covers: `end`, or now for a range that hasn't ended yet. */
	to: number
	/** Normalised name → plays; null when the chart couldn't be fetched. */
	rows: Map<string, number> | null
	/** Row names as Last.fm spelled them, for spelling discovery and suggestions. */
	names: string[]
	cut: boolean
	children?: [ChartNode, ChartNode]
}

interface Count {
	plays: number
	exact: boolean
}

const policyFor = (options: TraceOptions): RequestPolicy => {
	if (options.policy) return options.policy
	const { timeoutMs, ...limits } = ARTIST_HISTORY_POLICY
	return { ...limits, deadlineMs: timeoutMs }
}

/** True for Last.fm's error 6: an unknown artist from artist.getInfo, an unknown user from user.* methods. */
const isNotFound = (error: unknown) => error instanceof Error && /^Last\.fm API error 6\b/.test(error.message)

/** The query with a leading "The " removed, or added if it has none; undefined if that leaves nothing. */
function theVariant(query: string): string | undefined {
	const trimmed = query.trim()
	if (/^the\s+/i.test(trimmed)) return trimmed.replace(/^the\s+/i, '') || undefined
	return `The ${trimmed}`
}

/**
 * Traces `artist` through `username`'s history. Every Last.fm request runs under one policy (ARTIST_HISTORY_POLICY by
 * default). When the policy, or a failed request, stops the trace, it returns what it has with `complete` false.
 * Rejects only for an unknown user.
 */
export function traceArtistHistory(
	client: CachedLastfmClient,
	username: string,
	artist: string,
	options: TraceOptions,
): Promise<ArtistHistory> {
	const tracer = new Tracer(client, username, artist.trim(), options.timezone, options.now ?? Math.floor(Date.now() / 1000))
	return runWithRequestPolicy(policyFor(options), () => tracer.run())
}

class Tracer {
	private readonly key: string
	private readonly records = new Map<string, ArtistRecord>()
	/** Normalised spelling → record url. */
	private readonly recordByName = new Map<string, string>()
	/** Normalised spellings already looked up (or being looked up). */
	private readonly lookedUp = new Set<string>()
	private stoppedBy: HistoryStop | undefined
	/** False once a spelling lookup failed: totals may then be missing a record. */
	private totalsKnown = true
	private undatedRows: LastfmTrack[] | null = null
	private noDatedPlays = false
	private firstDatedYear: number | undefined
	private readonly years = new Map<number, ChartNode>()
	/** Close spellings the edge search saw in month charts and scans. */
	private readonly edgeNames = new Set<string>()

	constructor(
		private readonly client: CachedLastfmClient,
		private readonly username: string,
		private readonly query: string,
		private readonly timezone: string,
		private readonly now: number,
	) {
		this.key = artistKey(query)
	}

	async run(): Promise<ArtistHistory> {
		const variant = theVariant(this.query)
		await Promise.all([
			this.addSpelling(this.query),
			variant ? this.addSpelling(variant) : undefined,
			this.addAutocorrected(),
			this.scanUndated(),
			this.findFirstDatedYear(),
		])

		await this.chartYears()
		await this.discoverSpellings()
		// The edge search can turn up spellings the yearly charts hid; each new record means counting again
		for (;;) {
			await this.splitWhileMissing()
			const { years, nothingMissing } = this.yearCounts()
			const [first, last] = await Promise.all([this.findEdge(years, 'first'), this.findEdge(years, 'last')])
			const recordsBefore = this.records.size
			await this.discoverSpellings()
			if (this.records.size === recordsBefore) return this.result(years, nothingMissing, first, last)
		}
	}

	private matches = (name: string) => artistKey(name) === this.key

	private stop(reason: HistoryStop): void {
		this.stoppedBy ??= reason
	}

	/** Awaits one piece of work; a refusal or failure records why the trace stopped and gives undefined. Error 6 rethrows. */
	private async attempt<T>(work: Promise<T>): Promise<T | undefined> {
		try {
			return await withinDeadline(work)
		} catch (error) {
			if (isNotFound(error)) throw error
			this.stop(error instanceof RequestBudgetExceeded ? error.reason : 'lastfm_error')
			return undefined
		}
	}

	/** An artist.getInfo lookup: null for an unknown artist (error 6), undefined when it failed. */
	private async lookup(name: string, autocorrect: boolean): Promise<LastfmArtistInfoResponse | null | undefined> {
		try {
			// Fresh, not cached: the current year's chart is always fresh, and a total from before today's plays would let
			// those plays stand in for older ones hidden in cut-off charts
			return await this.attempt(this.client.getArtistInfo(name, this.username, autocorrect, { forceRefresh: true }))
		} catch (error) {
			if (isNotFound(error)) return null
			throw error
		}
	}

	private register(info: LastfmArtistInfoResponse, spelling: string): void {
		const { url, name } = info.artist
		let record = this.records.get(url)
		if (!record) {
			record = { url, name, total: parseInt(info.artist.stats.userplaycount ?? '0', 10) || 0, names: new Set() }
			this.records.set(url, record)
		}
		for (const n of [spelling, name]) {
			const normalised = normalizeArtistName(n)
			record.names.add(normalised)
			this.recordByName.set(normalised, url)
		}
	}

	private async addSpelling(name: string): Promise<void> {
		const normalised = normalizeArtistName(name)
		if (this.lookedUp.has(normalised) || this.recordByName.has(normalised)) return
		this.lookedUp.add(normalised)
		const info = await this.lookup(name, false)
		if (info === undefined) this.totalsKnown = false
		else if (info) this.register(info, name)
	}

	/** Last.fm's autocorrected record for the query counts when its name is a close spelling of the query. */
	private async addAutocorrected(): Promise<void> {
		const info = await this.lookup(this.query, true)
		if (info === undefined) this.totalsKnown = false
		else if (info && this.matches(info.artist.name)) this.register(info, info.artist.name)
	}

	/**
	 * Reads every undated scrobble (at or before UNDATED_FLOOR) and keeps the close spellings of the artist. Page 1 gives
	 * the page count; the rest are read in parallel under the policy's concurrency cap. Every page must report the same
	 * total, or the count is left unknown.
	 */
	private async scanUndated(): Promise<void> {
		const pageOf = (page: number) =>
			this.attempt(this.client.getRecentTracks(this.username, SCAN_PAGE_SIZE, undefined, UNDATED_FLOOR, page))
		const first = await pageOf(1)
		if (!first) return
		const { total, totalPages } = first.recenttracks['@attr']
		const rest = await Promise.all(Array.from({ length: Math.max(0, parseInt(totalPages, 10) - 1) }, (_, i) => pageOf(i + 2)))
		const pages = [first, ...rest]
		if (pages.some((page) => !page)) return
		if (pages.some((page) => page!.recenttracks['@attr'].total !== total)) return this.stop('lastfm_error')
		this.undatedRows = pages.flatMap((page) =>
			toArray(page!.recenttracks.track).filter((track) => !isNowPlaying(track) && this.matches(track.artist['#text'])),
		)
	}

	/**
	 * The oldest dated scrobble's local year: one request for the page count at one row per page, one for the last page.
	 * Both end at `now`, so new scrobbles can't shift the oldest one off the page the first request pointed at.
	 */
	private async findFirstDatedYear(): Promise<void> {
		const first = await this.attempt(this.client.getRecentTracks(this.username, 1, UNDATED_FLOOR + 1, this.now, 1))
		if (!first) return
		const attr = first.recenttracks['@attr']
		if (parseInt(attr.total, 10) === 0) {
			this.noDatedPlays = true
			return
		}
		const lastPage = await this.attempt(
			this.client.getRecentTracks(this.username, 1, UNDATED_FLOOR + 1, this.now, parseInt(attr.totalPages, 10)),
		)
		const oldest =
			lastPage &&
			toArray(lastPage.recenttracks.track)
				.filter((t) => !isNowPlaying(t) && t.date)
				.at(-1)
		if (oldest?.date) this.firstDatedYear = localYearMonth(parseInt(oldest.date.uts, 10), this.timezone).year
	}

	/** The chart for from..end, ending at now if `end` is later; a range that starts after now is empty. */
	private async fetchChart(from: number, end: number): Promise<ChartNode> {
		const to = Math.min(end, this.now)
		if (from > to) return { from, end, to, rows: new Map(), names: [], cut: false }
		const node: ChartNode = { from, end, to, rows: null, names: [], cut: false }
		// A scrobble at the floor is undated; keep it out of dated charts so it isn't counted twice
		const data = await this.attempt(this.client.getWeeklyArtistChart(this.username, Math.max(from, UNDATED_FLOOR + 1), to))
		if (!data) return node
		const rows = toArray(data.weeklyartistchart.artist)
		node.rows = new Map()
		for (const row of rows) {
			const normalised = normalizeArtistName(row.name)
			node.rows.set(normalised, (node.rows.get(normalised) ?? 0) + (parseInt(row.playcount, 10) || 0))
			node.names.push(row.name)
		}
		node.cut = chartCut(rows.map((row) => row.playcount)).cutOff
		return node
	}

	private async chartYears(): Promise<void> {
		if (this.firstDatedYear === undefined) return
		const currentYear = localYearMonth(this.now, this.timezone).year
		const years = Array.from({ length: currentYear - this.firstDatedYear + 1 }, (_, i) => this.firstDatedYear! + i)
		await Promise.all(
			years.map(async (year) => {
				// The current year's chart ends at now; fetchChart clamps it
				this.years.set(year, await this.fetchChart(periodStartUTC(year, 1, this.timezone), periodStartUTC(year + 1, 1, this.timezone) - 1))
			}),
		)
	}

	/** Looks up close spellings seen in charts, undated rows, or the edge search that no record covers yet. */
	private async discoverSpellings(): Promise<void> {
		const seen = new Map<string, string>()
		const note = (name: string) => {
			const normalised = normalizeArtistName(name)
			if (this.matches(name) && !this.recordByName.has(normalised) && !this.lookedUp.has(normalised)) seen.set(normalised, name)
		}
		for (const node of this.allNodes()) node.names.forEach(note)
		for (const row of this.undatedRows ?? []) note(row.artist['#text'])
		this.edgeNames.forEach(note)
		await Promise.all([...seen.values()].map((name) => this.addSpelling(name)))
	}

	private *allNodes(): Generator<ChartNode> {
		const stack = [...this.years.values()]
		while (stack.length > 0) {
			const node = stack.pop()!
			yield node
			if (node.children) stack.push(...node.children)
		}
	}

	private listed(node: ChartNode, record: ArtistRecord): number | undefined {
		let plays: number | undefined
		for (const name of record.names) {
			const p = node.rows?.get(name)
			if (p !== undefined) plays = (plays ?? 0) + p
		}
		return plays
	}

	/** A record's plays in a node: exact where a chart lists it or isn't cut off; otherwise what its children found. */
	private countAt(node: ChartNode, record: ArtistRecord): Count {
		if (node.rows === null) return { plays: 0, exact: false }
		const plays = this.listed(node, record)
		if (plays !== undefined) return { plays, exact: true }
		if (!node.cut) return { plays: 0, exact: true }
		if (!node.children) return { plays: 0, exact: false }
		const [a, b] = node.children.map((child) => this.countAt(child, record))
		return { plays: a.plays + b.plays, exact: a.exact && b.exact }
	}

	/** Cut-off leaves under `node` that don't list the record. */
	private unknownLeaves(node: ChartNode, record: ArtistRecord): ChartNode[] {
		if (node.rows === null || !node.cut || this.listed(node, record) !== undefined) return []
		if (!node.children) return [node]
		return node.children.flatMap((child) => this.unknownLeaves(child, record))
	}

	private undatedFor(record: ArtistRecord): number {
		return (this.undatedRows ?? []).filter((row) => record.names.has(normalizeArtistName(row.artist['#text']))).length
	}

	private datedFor(record: ArtistRecord): number {
		let plays = 0
		for (const node of this.years.values()) plays += this.countAt(node, record).plays
		return plays
	}

	private missing(record: ArtistRecord): number {
		return record.total - this.undatedFor(record) - this.datedFor(record)
	}

	/** Cut-off leaves that hide plays a record is still missing, deduplicated. */
	private hidingLeaves(): ChartNode[] {
		const leaves = new Set<ChartNode>()
		for (const record of this.records.values()) {
			if (this.missing(record) <= 0) continue
			for (const node of this.years.values()) for (const leaf of this.unknownLeaves(node, record)) leaves.add(leaf)
		}
		return [...leaves]
	}

	/**
	 * Splits cut-off ranges in breadth-first rounds while some record has plays missing. Without the undated count the
	 * missing plays can't be told apart from undated ones, so nothing is split.
	 */
	private async splitWhileMissing(): Promise<void> {
		while (this.stoppedBy === undefined && this.undatedRows !== null) {
			const splittable = this.hidingLeaves().filter((leaf) => leaf.to - leaf.from + 1 > MIN_SPLIT_SECONDS)
			if (splittable.length === 0) return
			await Promise.all(
				splittable.map(async (leaf) => {
					const mid = leaf.from + Math.floor((leaf.end - leaf.from + 1) / 2)
					leaf.children = await Promise.all([this.fetchChart(leaf.from, mid - 1), this.fetchChart(mid, leaf.end)])
				}),
			)
			await this.discoverSpellings()
		}
	}

	/**
	 * Plays per year, ascending, with exact zero-play years left out. Once no record has plays missing, every unknown
	 * range holds none, so every year is exact.
	 */
	private yearCounts(): { years: YearCount[]; nothingMissing: boolean } {
		const records = [...this.records.values()]
		const unresolved = this.unresolvedRecords()
		// A spelling with no record has no total to check against, so nothing can be closed by subtraction
		const nothingMissing =
			this.totalsKnown && unresolved.length === 0 && this.undatedRows !== null && records.every((record) => this.missing(record) <= 0)

		const years: YearCount[] = []
		for (const [year, node] of [...this.years.entries()].sort(([a], [b]) => a - b)) {
			const counts = records.map((record) => this.countAt(node, record))
			const unresolvedPlays = unresolved.reduce((sum, record) => sum + this.countAt(node, record).plays, 0)
			const plays = counts.reduce((sum, c) => sum + c.plays, 0) + unresolvedPlays
			const exact = nothingMissing || (node.rows !== null && unresolvedPlays === 0 && counts.every((c) => c.exact))
			if (plays > 0 || !exact) years.push({ year, plays, exact })
		}
		return { years, nothingMissing }
	}

	/**
	 * Close spellings seen in charts or undated rows that no Last.fm record covers, because their lookup failed or Last.fm
	 * didn't know them. Their plays still count, as records with no total, so a failed lookup can't erase them.
	 */
	private unresolvedRecords(): ArtistRecord[] {
		const unresolved = new Map<string, ArtistRecord>()
		const note = (name: string) => {
			const normalised = normalizeArtistName(name)
			if (!this.matches(name) || this.recordByName.has(normalised) || unresolved.has(normalised)) return
			unresolved.set(normalised, { url: `unresolved:${normalised}`, name, total: 0, names: new Set([normalised]) })
		}
		for (const node of this.allNodes()) node.names.forEach(note)
		for (const row of this.undatedRows ?? []) note(row.artist['#text'])
		this.edgeNames.forEach(note)
		return [...unresolved.values()]
	}

	/**
	 * The first or last dated play. It's searched for only in the earliest (or latest) year with plays, and only when no
	 * year before (or after) it is unknown, so a play hidden in an unfinished year can't be passed off as the edge. Months
	 * are walked from that end of the year: a month whose chart lists a close spelling, or is cut off, is scanned; a month
	 * with no match moves on. null when not found or when a request failed.
	 */
	private async findEdge(years: YearCount[], edge: 'first' | 'last'): Promise<HistoryPlay | null> {
		const ordered = edge === 'first' ? years : [...years].reverse()
		const target = ordered.find((y) => y.plays > 0)
		if (!target || ordered.slice(0, ordered.indexOf(target)).some((y) => !y.exact)) return null

		const current = localYearMonth(this.now, this.timezone)
		const lastMonth = target.year === current.year ? current.month : 12
		const months = Array.from({ length: lastMonth }, (_, i) => i + 1)
		if (edge === 'last') months.reverse()

		for (const month of months) {
			const from = periodStartUTC(target.year, month, this.timezone)
			const isCurrent = target.year === current.year && month === current.month
			const to = isCurrent ? this.now : periodStartUTC(target.year, month + 1, this.timezone) - 1
			const chart = await this.fetchChart(from, to)
			if (chart.rows === null) return null
			chart.names.filter(this.matches).forEach((name) => this.edgeNames.add(name))
			if (!chart.cut && !chart.names.some(this.matches)) continue

			const matches: LastfmTrack[] = []
			for (let page = 1; ; ) {
				const scan = await this.attempt(
					scanArtistScrobbles(this.client, this.username, this.query, {
						from: Math.max(from, UNDATED_FLOOR + 1),
						to,
						page,
						match: this.matches,
					}),
				)
				if (!scan) return null
				if (scan.historyChanged) {
					this.stop('lastfm_error')
					return null
				}
				matches.push(...scan.matches)
				for (const track of scan.matches) this.edgeNames.add(track.artist['#text'])
				if (scan.complete || scan.nextPage === null) break
				page = scan.nextPage
			}
			// Scans list newest first
			const play = edge === 'first' ? matches.at(-1) : matches[0]
			if (play?.date) return { uts: parseInt(play.date.uts, 10), track: play.name, artist: play.artist['#text'] }
		}
		return null
	}

	private result(years: YearCount[], nothingMissing: boolean, first: HistoryPlay | null, last: HistoryPlay | null): ArtistHistory {
		const records = [...this.records.values(), ...this.unresolvedRecords()]
		const undated = this.undatedRows === null ? null : records.reduce((sum, record) => sum + this.undatedFor(record), 0)
		const counted = years.reduce((sum, y) => sum + y.plays, 0) + (undated ?? 0)
		const total = Math.max(
			records.reduce((sum, record) => sum + record.total, 0),
			counted,
		)
		const unresolvedWeeks = this.hidingLeaves().filter((leaf) => leaf.to - leaf.from + 1 <= MIN_SPLIT_SECONDS).length
		const withPlays = years.filter((y) => y.plays > 0).map((y) => y.year)

		const spellings = records
			.map((record) => ({ name: record.name, plays: Math.max(record.total, this.datedFor(record) + this.undatedFor(record)) }))
			.filter((s) => s.plays > 0)
			.sort((a, b) => b.plays - a.plays)
			.map((s) => s.name)

		const suggestions =
			total === 0
				? suggestArtistNames(
						[...this.years.values()].flatMap((node) => node.names),
						this.query,
					)
				: []

		// The years are known once the oldest dated scrobble is, or once there are none
		const datedKnown = this.noDatedPlays || this.firstDatedYear !== undefined
		const edgesFound = withPlays.length === 0 || (first !== null && last !== null)

		return {
			username: this.username,
			query: this.query,
			spellings,
			total,
			undated,
			years,
			first,
			last,
			...(withPlays.length > 0 && { firstYear: withPlays[0], lastYear: withPlays.at(-1) }),
			noDatedPlays: this.noDatedPlays,
			complete: nothingMissing && unresolvedWeeks === 0 && this.stoppedBy === undefined && datedKnown && edgesFound,
			...(this.stoppedBy && { stoppedBy: this.stoppedBy }),
			unresolvedWeeks,
			suggestions,
		}
	}
}
