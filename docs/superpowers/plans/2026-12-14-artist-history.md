# get_artist_history Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** One `get_artist_history` call returns an artist's first play, last play, total plays, and plays per year for a user, or says exactly what it couldn't finish.

**Architecture:** A new algorithm module (`artistHistory.ts`) runs under its own request policy: spelling lookups, an undated-scrobble scan, yearly artist charts, splitting cut-off ranges only while plays are missing, then month scans at the two edges. It returns a plain result object. A formatter module turns that into text, and the tool in `authenticated.ts` wires session, timezone, and next steps around both. Tests drive the algorithm against an in-memory fake Last.fm history that caps charts at 1,000 rows the way Last.fm does, and charges each uncached request against the real request policy.

**Tech Stack:** TypeScript on Cloudflare Workers (workerd), Node 22, vitest 4 with `@cloudflare/vitest-pool-workers`, zod, MCP SDK v2.

**Spec:** `docs/superpowers/specs/2026-12-13-artist-history-design.md`

## Global Constraints

- Every new file, test files and helpers included, opens with exactly two `// ABOUTME:` lines (AGENTS.md).
- Tests use `describe`/`it`, live under `test/` mirroring `src/`.
- Undated floor: `UNDATED_FLOOR = 1009843200` (2002-01-01 00:00 UTC). Scrobbles at or before it count as undated.
- `ARTIST_HISTORY_POLICY`: 90 requests, 25 s deadline (`timeoutMs: 25000`), 4 concurrent, 1 retry, 2 s maximum retry delay.
- Cache TTLs stay as they are (24 h charts and artist info, 5 min recent tracks). Nothing new is stored.
- Existing chart and recent-tracks filters keep exact matching (`isSameArtist`). Close-spelling matching applies only to the new tool.
- A partial answer never shows an unfinished year as `0`: it's `≥N` or `?`.
- Dates use `formatTimestamp(uts, timezone)` from `src/utils/dateFormat.ts`.
- Tool annotation: `LASTFM_READ`. Signed out with no `username`: the existing `AUTH_REQUIRED` text.
- Use the Oxford comma in user-facing copy.

## Review Focus

1. **An artist the user is playing today.** Last.fm's total is cached for up to 24 hours while the current year's chart is fresh, so charts can count more plays than the total. Expected: a complete answer whose total is the larger count, not "partial". Pinned in Task 4.
2. **No dated plays at all** (every play is a 1970 scrobble, or the account is empty). Expected: total and undated count, no year line, first and last play reported as having no dated plays, no crash. Pinned in Task 4.
3. **First and last play in the same month of the current year** (a new discovery). Expected: both edges found from the one month, and the current month's scan runs up to `now`. Pinned in Task 5.
4. **One Last.fm request fails with a server error after its retry** (not budget, not error 6). Expected: a partial answer naming a Last.fm error, with that range unknown rather than zero, not a thrown tool error. Pinned in Task 6.
5. **An unrecognised timezone.** Expected: the same warning and UTC fallback as `get_recent_tracks`. Pinned in Task 7.

---

### Task 1: Spelling keys

**Files:**
- Modify: `src/mcp/tools/artistMatch.ts`
- Test: `test/mcp/tools/artistMatch.test.ts`

**Interfaces:**
- Produces: `artistKey(name: string): string` and `isSameArtistKey(a: string, b: string): boolean` in `src/mcp/tools/artistMatch.ts`.

- [ ] **Step 0: Start from main with #81 merged**

This work needs #81's `chartCut` and `CHART_ROW_LIMIT`. Once #81 is on `main`:

```bash
git checkout feat/artist-history && git fetch origin && git rebase origin/main
npx vitest run
```
Expected: the whole suite passes (710+ tests).

- [ ] **Step 1: Write the failing tests**

```ts
describe('artistKey', () => {
	it('merges case, a leading "The", and punctuation', () => {
		expect(artistKey('The Paper Kites')).toBe(artistKey('paper kites'))
		expect(artistKey('Paper-Kites')).toBe(artistKey('The Paper Kites'))
	})
	it('drops accents', () => expect(artistKey('Sigur Rós')).toBe(artistKey('Sigur Ros')))
	it('treats & as and', () => expect(artistKey('Simon & Garfunkel')).toBe(artistKey('Simon and Garfunkel')))
	it('keeps "The The" and "The" non-empty', () => {
		expect(artistKey('The The')).toBe('the')
		expect(artistKey('The')).toBe('the')
	})
	it('falls back to the normalised name when nothing alphanumeric is left', () => {
		expect(artistKey('!!!')).toBe('!!!')
		expect(isSameArtistKey('!!!', '!!')).toBe(false)
	})
	it('keeps non-Latin letters', () => expect(artistKey('坂本 龍一')).toBe('坂本龍一'))
})
```

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run test/mcp/tools/artistMatch.test.ts`
Expected: FAIL, `artistKey` is not exported.

- [ ] **Step 3: Implement `artistKey` and `isSameArtistKey`**

Order matters: lower-case, NFKD, strip `\p{M}`, trim, replace `&` with ` and `, drop a leading `the ` (with its space, so "The" alone stays), then remove everything that isn't `[\p{L}\p{N}]`. An empty result returns `normalizeArtistName(name)`. That can't collide with a real key, because it still contains punctuation.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npx vitest run test/mcp/tools/artistMatch.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/mcp/tools/artistMatch.ts test/mcp/tools/artistMatch.test.ts
git commit -m "feat(tools): add a spelling key that merges close artist names (#75)"
```

### Task 2: Plumbing: scan matcher, autocorrect lookup, policy, and period bounds

**Files:**
- Modify: `src/mcp/tools/artistScan.ts`, `src/clients/lastfm.ts:605-615`, `src/clients/cachedLastfm.ts` (`getArtistInfo`), `src/utils/cache.ts` (`CacheKeys.artistInfo`), `src/utils/lastfmRequestPolicy.ts`, `src/utils/dateFormat.ts`
- Test: `test/mcp/tools/artistScan.test.ts`, `test/utils/cache.test.ts`, `test/utils/lastfmRequestPolicy.test.ts`, `test/utils/dateFormat.test.ts`

**Interfaces:**
- Produces:
  - `scanArtistScrobbles(client, username, artist, opts: { from?: number; to?: number; page: number; match?: (name: string) => boolean })`. Without `match`, it behaves exactly as today (`isSameArtist(name, artist)`).
  - `LastfmClient.getArtistInfo(artist: string, username?: string, autocorrect = false)` sends `autocorrect=1` only when true. `CachedLastfmClient.getArtistInfo` takes the same parameters.
  - `CacheKeys.artistInfo(artist, username?, autocorrect = false)` appends `:autocorrect` only when true, so existing keys don't change. A live check on 2026-12-14 showed Last.fm's default is no autocorrect: "Paper Kites" returns its own record with 0 plays, and `autocorrect=1` returns "The Paper Kites" with 477.
  - `ARTIST_HISTORY_POLICY`, with the same shape as `RECOMMENDATION_POLICY` and the Global Constraints values.
  - `periodStartUTC(year: number, month: number, timezone: string): number` gives local midnight on day 1 of `month` (1–12; 13 means January of the next year) as Unix seconds. `localYearMonth(uts: number, timezone: string): { year: number; month: number }`.

- [ ] **Step 1: Write the failing tests**

```ts
// artistScan.test.ts
it('uses a custom matcher when given one', async () => {
	// stub page: rows by "The Paper Kites" and "Paper Kites"
	const scan = await scanArtistScrobbles(client, 'rj', 'paper kites', { page: 1, match: (n) => artistKey(n) === artistKey('paper kites') })
	expect(scan.matches).toHaveLength(2)
})
// cache.test.ts
it('keeps the plain artistInfo key and separates autocorrect', () => {
	expect(CacheKeys.artistInfo('Paper Kites', 'rj')).toBe('Paper%20Kites:rj')
	expect(CacheKeys.artistInfo('Paper Kites', 'rj', true)).toBe('Paper%20Kites:rj:autocorrect')
})
// lastfmRequestPolicy.test.ts
it('sets the artist history limits', () =>
	expect(ARTIST_HISTORY_POLICY).toEqual({ maxRequests: 90, timeoutMs: 25000, maxConcurrent: 4, maxRetries: 1, maxRetryDelayMs: 2000 }))
// dateFormat.test.ts
it('finds local period starts', () => {
	expect(periodStartUTC(2016, 1, 'UTC')).toBe(1451606400)
	expect(periodStartUTC(2016, 1, 'Pacific/Auckland')).toBe(1451559600) // 2015-12-31T11:00Z
	expect(periodStartUTC(2015, 13, 'UTC')).toBe(1451606400)
})
it('reads the local year and month', () =>
	expect(localYearMonth(1451566800, 'Pacific/Auckland')).toEqual({ year: 2016, month: 1 })) // 2015-12-31T13:00Z
```

Add a client test that `getArtistInfo('x', 'rj', true)` puts `autocorrect=1` in the URL and that the default call has no `autocorrect` parameter. Use the pattern already used for client URL assertions in `test/clients/`.

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run test/mcp/tools/artistScan.test.ts test/utils/cache.test.ts test/utils/lastfmRequestPolicy.test.ts test/utils/dateFormat.test.ts test/clients/`
Expected: FAIL on the new tests only.

- [ ] **Step 3: Implement the five changes listed under Produces**

`periodStartUTC` builds the `YYYY-MM-01` string (rolling month 13 into the next year) and returns `getDayBoundsUTC(date, timezone).from`. `localYearMonth` reads year and month from `Intl.DateTimeFormat('en-US', { timeZone, year: 'numeric', month: 'numeric' }).formatToParts`.

- [ ] **Step 4: Run the tests to verify they pass, then the whole suite**

Run: `npx vitest run`
Expected: PASS, with no change to existing tests.

- [ ] **Step 5: Commit**

```bash
git add src test
git commit -m "feat: scan matcher, autocorrect lookup, history policy, and period bounds (#75)"
```

### Task 3: Fake Last.fm history for tests

**Files:**
- Create: `test/helpers/fakeLastfmHistory.ts`
- Test: `test/helpers/fakeLastfmHistory.test.ts`

**Interfaces:**
- Consumes: `withPolicy` from `src/utils/lastfmRequestPolicy.ts`, `normalizeArtistName`.
- Produces:

```ts
export interface FakeScrobble { artist: string; track: string; uts: number } // uts 0 = a 1970 scrobble
export interface FakeHistoryOptions {
	scrobbles: FakeScrobble[]
	/** Spellings Last.fm treats as one record, or autocorrects: lower-cased name → record. Unlisted names get their own record. */
	records?: Record<string, { url: string; name: string; corrected?: boolean }>
	/** Replaces the user play count Last.fm reports for a record url (a stale cached total). */
	totals?: Record<string, number>
	/** Makes a request fail with this error message instead of answering. */
	failWhen?: (method: string, args: unknown[]) => string | undefined
}
export function fakeLastfmHistory(options: FakeHistoryOptions): {
	client: CachedLastfmClient
	/** Uncached requests, in order, as `method(args…)` strings. */
	requests: string[]
}
export function fillerWeek(startUts: number, artists?: number, playsEach?: number): FakeScrobble[] // default 1000 × 2
```

- [ ] **Step 1: Write the failing tests**

- `getWeeklyArtistChart` groups dated scrobbles in `[from, to]` by name, sorts by plays (then name), and returns at most 1,000 rows. With `fillerWeek` plus one single-play artist in the range, that artist is missing.
- `getRecentTracks(user, 1000, undefined, UNDATED_FLOOR, 1)` includes `uts: 0` rows. With `from` set it excludes them. Rows come newest first, and `@attr` carries `page`, `perPage`, `total`, and `totalPages` as strings.
- `getArtistInfo` returns `userplaycount` summed over the record's spellings and throws `Last.fm API error 6: The artist you supplied could not be found` for a name with no scrobbles and no record. With `autocorrect` true it answers for the record marked `corrected`.
- A repeated identical call adds nothing to `requests`.
- Under `runWithRequestPolicy({ maxRequests: 2, … })`, the third uncached request rejects with `RequestBudgetExceeded('budget')`.

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run test/helpers/fakeLastfmHistory.test.ts`
Expected: FAIL, the module doesn't exist.

- [ ] **Step 3: Implement `fakeLastfmHistory` and `fillerWeek`**

Memoise each method on `JSON.stringify([method, ...args])`. On a miss, push to `requests` and answer inside `withPolicy(async (retry) => { retry.onAttempt?.(1); … })`, so every miss is charged against the active policy exactly as a real request would be.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npx vitest run test/helpers/fakeLastfmHistory.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add test/helpers/fakeLastfmHistory.ts test/helpers/fakeLastfmHistory.test.ts
git commit -m "test: in-memory Last.fm history with the 1,000-row chart cap (#75)"
```

### Task 4: Totals, spellings, undated plays, yearly charts, and splitting

**Files:**
- Create: `src/mcp/tools/artistHistory.ts`
- Test: `test/mcp/tools/artistHistory.test.ts`

**Interfaces:**
- Consumes: `artistKey`, `isSameArtistKey`, `normalizeArtistName`, `suggestArtistNames` (Task 1); `scanArtistScrobbles` with `match`, `getArtistInfo(…, autocorrect)`, `ARTIST_HISTORY_POLICY`, `periodStartUTC`, `localYearMonth` (Task 2); `chartCut` (#81).
- Produces:

```ts
export const UNDATED_FLOOR = 1009843200
export interface HistoryPlay { uts: number; track: string; artist: string }
export interface YearCount { year: number; plays: number; exact: boolean }
export type HistoryStop = 'budget' | 'deadline' | 'rate_limited' | 'lastfm_error'
export interface ArtistHistory {
	username: string
	query: string
	/** Record names counted, most plays first. */
	spellings: string[]
	/** max(Last.fm's total, plays counted); see Step 3. */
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
	/** True when no dated scrobbles exist at all. */
	noDatedPlays: boolean
	complete: boolean
	stoppedBy?: HistoryStop
	/** Week-long ranges still cut off without a record that has plays missing. */
	unresolvedWeeks: number
	/** Near-miss names from the yearly charts, only when nothing was found. */
	suggestions: string[]
}
export interface TraceOptions { timezone: string; now?: number; policy?: RequestPolicy }
export async function traceArtistHistory(client: CachedLastfmClient, username: string, artist: string, options: TraceOptions): Promise<ArtistHistory>
```

`first`/`last` stay `null` in this task; Task 5 fills them.

- [ ] **Step 1: Write the failing tests**

All against `fakeLastfmHistory`, with `now` fixed at 2017-06-01 00:00 UTC (`1496275200`) unless a test says otherwise, and `timezone: 'UTC'`.

```ts
it('counts per year without splitting when the yearly charts reconcile', async () => {
	// 3 plays in 2015, 2 in 2016, no filler
	const h = await trace()
	expect(h.years).toEqual([{ year: 2015, plays: 3, exact: true }, { year: 2016, plays: 2, exact: true }])
	expect(h.complete).toBe(false) // edges come in Task 5; switch to true there
	expect(fake.requests.filter((r) => r.startsWith('getWeeklyArtistChart')).every(isYearOrMonthRange)).toBe(true)
})
it('finds plays hidden in a cut-off year by splitting, and stops once nothing is missing', async () => {
	// fillerWeek in March 2016; 1 play in September 2016
	expect(h.years).toContainEqual({ year: 2016, plays: 1, exact: true })
	// no chart request for a range inside the filler week's half after the play is found
})
it('reports a week that stays cut off as unresolved, never as 0', async () => {
	// 1 play inside the filler week itself
	expect(h.unresolvedWeeks).toBe(1)
	expect(h.years.find((y) => y.year === 2016)).toEqual({ year: 2016, plays: 0, exact: false })
})
it('counts undated plays and keeps them out of the years', async () => {
	// 2 plays at uts 0, 1 in 2015
	expect(h.undated).toBe(2)
	expect(h.years).toEqual([{ year: 2015, plays: 1, exact: true }])
})
it('counts a "The" variant whose plays sit only below the cut', async () => {
	// query "Paper Kites"; 1 play as "The Paper Kites" inside a cut year; separate records
	expect(h.spellings).toContain('The Paper Kites')
	expect(h.total).toBe(1)
})
it('counts two spellings that share a record url once', async () => {
	expect(h.total).toBe(fakeTotalForRecord)
})
it('keeps splitting a range that shows spelling A while spelling B has plays missing', async () => {})
it('adds the Last.fm total for a spelling first seen in a chart row', async () => {})
it('suggests near misses when nothing is found', async () => {
	// query "Slowdiv"; "Slowdive" in the charts; error 6 for the query
	expect(h.total).toBe(0)
	expect(h.suggestions).toContain('Slowdive')
})
it('reads complete when the total is stale-low because plays happened today', async () => {
	// Review Focus 1: totals override one play lower than the scrobbles
	expect(h.total).toBe(countedPlays)
	expect(h.unresolvedWeeks).toBe(0)
})
it('handles an account with only undated plays', async () => {
	// Review Focus 2
	expect(h.noDatedPlays).toBe(true)
	expect(h.years).toEqual([])
	expect(h.undated).toBe(3)
})
```

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run test/mcp/tools/artistHistory.test.ts`
Expected: FAIL, the module doesn't exist.

- [ ] **Step 3: Implement `traceArtistHistory` up to the splitting**

Run everything inside `runWithRequestPolicy(options.policy ?? { …ARTIST_HISTORY_POLICY minus timeoutMs, deadlineMs: timeoutMs }, …)`. Each request goes through one local `attempt(promise)` that wraps it in `withinDeadline`. It returns `undefined` and records `stoppedBy` on `RequestBudgetExceeded` (its reason) or any other error (`'lastfm_error'`). Two exceptions: error 6 from `getArtistInfo` counts as 0, and error 6 from a `user.*` method (unknown user) rethrows. Keep the first `stoppedBy`.

Order:
1. In parallel:
   - Spelling lookups: the query, the query with a leading "The " added or removed, and the query with autocorrect, which counts only if its returned name's key equals the query's.
   - The undated scan: `scanArtistScrobbles` blocks over `to: UNDATED_FLOOR` until `complete`, matching by key.
   - The first dated scrobble: `getRecentTracks(user, 1, UNDATED_FLOOR + 1, undefined, 1)` for `totalPages`, then that page.
2. Yearly charts in parallel, one per local year from the first dated year to the current year. A range is `[periodStartUTC(y, 1), periodStartUTC(y + 1, 1) - 1]`. The current year ends at `now` instead, uncached by design (see the note below).
3. Look up any chart-row or undated-row spelling whose key matches and isn't known yet.
4. Split in breadth-first rounds (each round's charts in parallel) until no record has plays missing, nothing is left to split, or the policy stops the call.

Records are keyed by the `url` `getArtistInfo` returns. A name maps to its record through `normalizeArtistName`.

Counting is a tree per year. Each node keeps its chart rows (name → plays) and whether `chartCut` says it's cut. A record's count at a node is exact if one of its names is in the rows, or if the node isn't cut. Otherwise the count is the sum of the node's children, and inexact if a leaf is still unknown. Exact counts at a node stand; children only refine records that are unknown there.

Missing plays per record = Last.fm total − undated plays − counted dated plays. Split a cut leaf, into `[from, mid − 1]` and `[mid, to]` with `mid = from + ⌊(to − from + 1) / 2⌋`, only while some record unknown at that leaf has missing plays above 0, and the leaf spans more than 7 days. A cut leaf of 7 days or less that's still unknown for a record with missing plays counts toward `unresolvedWeeks`. Once no record has missing plays, unknown leaves are 0 by subtraction, so every year becomes exact.

`total` is `max(sum of Last.fm totals, counted dated + undated)`. **Why:** the current-year chart is fetched fresh each call (`to = now`), while Last.fm's total may be cached up to 24 hours. Fresh charts can only count more, so taking the larger number turns that skew into a complete answer instead of a false "partial". Undated rows whose key matches but whose spelling has no record yet count toward the record found for them in step 3.

`suggestions` comes from `suggestArtistNames` over every yearly chart row name, only when `total` is 0.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npx vitest run test/mcp/tools/artistHistory.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/mcp/tools/artistHistory.ts test/mcp/tools/artistHistory.test.ts
git commit -m "feat(tools): trace an artist's plays per year through cut-off charts (#75)"
```

### Task 5: First and last play

**Files:**
- Modify: `src/mcp/tools/artistHistory.ts`
- Test: `test/mcp/tools/artistHistory.test.ts`

**Interfaces:**
- Produces: `first`, `last`, `firstYear`, `lastYear` filled. `complete` becomes true only when no record has plays missing, `unresolvedWeeks` is 0, `stoppedBy` is unset, the undated scan finished, and both edges were found (or `noDatedPlays`, or `total` is 0).

- [ ] **Step 1: Write the failing tests**

```ts
it('finds the first and last play from the edge months', async () => {
	// plays 2015-03-10 "Young", 2015-11-02, 2016-08-20 "Bloom"
	expect(h.first).toEqual({ uts: MAR_10_2015, track: 'Young', artist: 'The Paper Kites' })
	expect(h.last?.track).toBe('Bloom')
	expect(h.complete).toBe(true)
})
it('never takes a 1970 scrobble as the first play', async () => {
	expect(h.first?.uts).toBeGreaterThan(UNDATED_FLOOR)
})
it('moves past a cut-off month with no match', async () => {
	// fillerWeek in Jan 2015 (artist absent), first play in Feb 2015
})
it('finds both edges in the current month, scanning up to now', async () => {
	// Review Focus 3: now = 2017-06-20; plays 2017-06-03 and 2017-06-19
	expect(h.first?.uts).toBe(JUN_3)
	expect(h.last?.uts).toBe(JUN_19)
	expect(fake.requests.some((r) => r.includes(String(NOW)))).toBe(true)
})
it('uses the local timezone for the edge months', async () => {
	// play at 2015-12-31T13:00Z with timezone Pacific/Auckland is the first play of 2016
})
```

Then update Task 4's reconciling test to expect `complete: true`.

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run test/mcp/tools/artistHistory.test.ts`
Expected: FAIL on the new tests.

- [ ] **Step 3: Implement the edge search**

Run the first and last searches in parallel.

- **First play:** in the earliest year with counted plays, walk the months from January. Fetch the month's artist chart (`[periodStartUTC(y, m), periodStartUTC(y, m + 1) − 1]`, ending at `now` for the current month). Skip the month if the chart isn't cut and lists no key match. Otherwise scan the month's scrobbles (blocks until `complete`, matching by key). The oldest match is the scan's last match. No match moves on to the next month.
- **Last play:** the same, from December, or the current month, backwards, in the latest year with counted plays. The newest match is the scan's first match.

A search the policy stops leaves its edge `null`, with `firstYear`/`lastYear` set.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npx vitest run test/mcp/tools/artistHistory.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/mcp/tools/artistHistory.ts test/mcp/tools/artistHistory.test.ts
git commit -m "feat(tools): find an artist's first and last play from the edge months (#75)"
```

### Task 6: Partial answers

**Files:**
- Modify: `src/mcp/tools/artistHistory.ts` (only if the tests expose gaps)
- Test: `test/mcp/tools/artistHistory.test.ts`

**Interfaces:**
- Consumes: `TraceOptions.policy` to force small budgets.

- [ ] **Step 1: Write the failing tests**

```ts
it('stops at the budget with unfinished years unknown, not 0, and a repeat call completes', async () => {
	const fake = fakeLastfmHistory(cutYearFixture)
	const first = await traceArtistHistory(fake.client, 'rj', 'Nils Frahm', { timezone: 'UTC', now: NOW, policy: tinyPolicy(8) })
	expect(first.complete).toBe(false)
	expect(first.stoppedBy).toBe('budget')
	// unfinished years stay in the list as inexact; an exact year always matches the fixture
	expect(first.years.some((y) => !y.exact)).toBe(true)
	for (const y of first.years) if (y.exact) expect(y.plays).toBe(fixturePlaysIn(y.year))
	const second = await traceArtistHistory(fake.client, 'rj', 'Nils Frahm', { timezone: 'UTC', now: NOW, policy: tinyPolicy(90) })
	expect(second.complete).toBe(true)
})
it('reports a Last.fm failure on one chart as partial, not a thrown error', async () => {
	// Review Focus 4: failWhen returns 'HTTP 500' for the 2016 yearly chart
	expect(h.stoppedBy).toBe('lastfm_error')
	expect(h.years.find((y) => y.year === 2016)?.exact).toBe(false)
})
it('rethrows an unknown user', async () => {
	// failWhen returns 'Last.fm API error 6: User not found' for getRecentTracks
	await expect(trace()).rejects.toThrow(/error 6/)
})
it('reports the deadline', async () => {
	// tinyPolicy with deadlineMs 1 and a fake that delays each answer by 5 ms
	expect(h.stoppedBy).toBe('deadline')
})
```

The second call shares the fake's memo, which plays the role of the 24-hour cache. With `now` held fixed, the current-year chart key repeats too.

- [ ] **Step 2: Run them**

Run: `npx vitest run test/mcp/tools/artistHistory.test.ts`
Expected: any that fail point at a gap in Task 4's `attempt` handling. Fix it there.

- [ ] **Step 3: Make them pass, then run the suite**

Run: `npx vitest run`
Expected: PASS.

- [ ] **Step 4: Commit**

```bash
git add src/mcp/tools/artistHistory.ts test/mcp/tools/artistHistory.test.ts
git commit -m "test(tools): partial artist histories stay honest under budget, deadline, and errors (#75)"
```

### Task 7: Output, tool registration, and docs

**Files:**
- Create: `src/mcp/tools/artistHistoryFormat.ts`
- Modify: `src/mcp/tools/authenticated.ts`, `src/mcp/tools/catalog.ts`, `src/mcp/server.ts` (instructions), `README.md` (tool table near line 90), `test/mcp/__snapshots__/server.test.ts.snap`
- Test: `test/mcp/tools/artistHistoryFormat.test.ts`, `test/mcp/tools/artist-history-tool.test.ts`

**Interfaces:**
- Consumes: `traceArtistHistory`, `ArtistHistory` (Tasks 4–6).
- Produces: `formatArtistHistory(history: ArtistHistory, timezone: string): string`.

- [ ] **Step 1: Write the failing formatter tests**

```ts
it('formats a complete history', () => {
	const text = formatArtistHistory(complete, 'UTC')
	expect(text).toContain('🎤 Artist history for rj: The Paper Kites')
	expect(text).toContain(`First play: ${formatTimestamp(FIRST, 'UTC')} · "Young"`)
	expect(text).toContain('Plays per year: 2013: 8 · 2014: 1')
	expect(text).toContain('✅ Complete: per-year plays plus undated plays add up to the total.')
	expect(text).not.toContain('Undated plays') // 0 undated
	expect(text).not.toContain('Spellings counted') // one spelling
})
it('marks unfinished years and never prints them as 0', () => {
	expect(text).toContain('2016: ≥3')
	expect(text).toContain('2017: ?')
	expect(text).not.toMatch(/2017: 0/)
})
it('explains a partial stop and how to continue', () => {
	expect(text).toContain('⚠️ Partial: this call used its 90 Last.fm requests.')
	expect(text).toContain('Call again with the same arguments to continue: finished work is cached for 24 hours.')
})
it('names an unresolved week without suggesting a repeat call', () => {
	expect(text).toContain("1 week is still cut off by Last.fm's 1,000-row limit")
	expect(text).not.toContain('Call again')
})
it('shows an unfound edge with the year it is known to be in', () => {
	expect(text).toContain('First play: not found yet (2014 at the latest)')
	expect(text).toContain('Last play: not found yet (2025 or later)')
})
it('says no plays, with suggestions', () => {
	expect(text).toContain('No plays of "Slowdiv" found.')
	expect(text).toContain('Did you mean: Slowdive?')
})
it('reports no dated plays', () => expect(text).toContain('First play: none dated'))
```

Partial reasons, one copy each: budget "this call used its 90 Last.fm requests", deadline "this call ran out of time", rate_limited "Last.fm asked this server to slow down", lastfm_error "a Last.fm request failed". Other wording follows the spec's sketch and the existing tools' style.

- [ ] **Step 2: Write the failing tool tests**

Using the stub-server pattern in `test/mcp/tools/weekly-chart-filters.test.ts` with a `fakeLastfmHistory` client:

- Signed out with no `username`: the text starts with `AUTH_REQUIRED_HEADING`.
- With `username: 'other'`: the header names `other`, and the fake's requests use `other`.
- `timezone: 'Pacific/Auckland'` moves a 2015-12-31T13:00Z play into 2016.
- `timezone: 'Mars/Olympus'` (Review Focus 5): the text starts with `⚠️ Unrecognized timezone "Mars/Olympus" — falling back to UTC.`
- Next steps name `get_weekly_track_chart` with the peak year's `from`/`to` and `artist`, and `get_recent_tracks` with `artist` and the first-play month's `from`/`to`.

- [ ] **Step 3: Run them to verify they fail**

Run: `npx vitest run test/mcp/tools/artistHistoryFormat.test.ts test/mcp/tools/artist-history-tool.test.ts`
Expected: FAIL.

- [ ] **Step 4: Implement the formatter and register the tool**

Register `get_artist_history` after `get_weekly_track_chart` with `title: 'Artist history'`, `annotations: LASTFM_READ`, the spec's three-field `inputSchema` (`timezone` defaulting to `'UTC'`), and this description:

```
"First play, last play, total plays, and plays per year for one artist in a user's history - REQUIRES AUTHENTICATION. Use for "when did I first listen to X", "when was I most into X", "did I stop listening to X", and "how many times have I played X". One call replaces chains of get_weekly_artist_chart and get_recent_tracks calls. Close spellings ("Paper Kites", "The Paper Kites") are counted together."
```

Validate the timezone the way `get_recent_tracks` does, catch errors with `toolError('get_artist_history', error)`, and build next steps with `buildNextSteps(…, { lookupUsername: lookupUsername(username, session.username) })`.

Add the catalogue entry `{ name: 'get_artist_history', summary: "Trace an artist's first play, last play, and plays per year" }`, after `get_weekly_track_chart`. Add this line to the server instructions after the "Historical week-by-week" line:

```
'- One artist across the whole history (auth required): `get_artist_history` for first play, last play, total, and plays per year in one call; use it instead of chaining chart and recent-tracks calls.',
```

Add a README tool-table row to match.

- [ ] **Step 5: Update the catalogue snapshot and run everything**

```bash
npx vitest run test/mcp/server.test.ts -u
npx vitest run && npm run lint && npx prettier --check src test docs README.md && npm run build
```
Expected: all pass. Review the snapshot diff: only the new tool's entry and the instructions line change.

- [ ] **Step 6: Commit**

```bash
git add src test README.md
git commit -m "feat(tools): add get_artist_history (#75)"
```

### Task 8: Staging check

**Files:** none (results go in the PR body).

- [ ] **Step 1: Deploy to staging**

Run: `npm run deploy`
Expected: the `lastfm-mcp` (staging) Worker deploys. Confirm the new version through deployments before probing.

- [ ] **Step 2: Run the six artists, cold and repeated**

Call `get_artist_history` on staging as `bordesak` for Nils Frahm, The Paper Kites, Darkside, Dave Matthews & Tim Reynolds, Alicia Enstrom, and one artist with merged spellings. Then repeat each call. Expected:

- Totals: 4,140, 477, 104, 143 (125 undated), and 3.
- First plays: 2016-06-02, 2013-11-11 "Young", 2016-10-19, 2009-01-27, and 2023-07-31, matching the spike.
- Each call reads complete.

- [ ] **Step 3: Record request counts and durations**

Query `lastfm_mcp_tool_events_staging` for `blob1 = 'get_artist_history'`: `double2` (Last.fm requests) and `double1` (ms) per call. Expected: cold calls under 90 requests and 25 s, and repeat calls far lower. If any cold call is partial, adjust `ARTIST_HISTORY_POLICY` and record why in the PR.
