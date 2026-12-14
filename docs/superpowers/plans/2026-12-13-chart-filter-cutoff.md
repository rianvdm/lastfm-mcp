# Chart Filters on Cut-Off Charts Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make `get_weekly_artist_chart` and `get_weekly_track_chart` say when Last.fm cut a chart off at 1,000 rows, so absence reads as "at most N plays" and partial track lists say they're partial.

**Architecture:** One exported helper in `src/mcp/tools/authenticated.ts` describes a chart's cut (row count and lowest play count); both handlers use it for the no-match message, the track-chart note and the summary line. Descriptions change in the shared `ARTIST_FILTER_SCHEMA` and the two tool descriptions.

**Tech Stack:** TypeScript, Cloudflare Workers, vitest 4 with `@cloudflare/vitest-pool-workers`, Node 22.

**Spec:** `docs/superpowers/specs/2026-12-13-chart-filter-cutoff-design.md`

## Global Constraints

- `CHART_ROW_LIMIT = 1000`; a chart is cut off when it has `>= CHART_ROW_LIMIT` rows.
- The cut point is the last row's `playcount`.
- Copy, verbatim apart from the substituted values:
  - Artist chart no match, cut off: `"<query>" isn't in the top 1,000 artists for this period, so it has at most <N> plays. Last.fm stops charts at 1,000 rows; narrow from/to (a month is usually complete) to check.`
  - Track chart no match, cut off: `No tracks by "<query>" are in the top 1,000 for this period; each missing track has at most <N> plays.` plus the same narrowing sentence (changed after the final review: N bounds each track, not the artist).
  - Track chart matches, cut off: `Other tracks by <query> with <N> or fewer plays may be missing (Last.fm stops charts at 1,000 rows).` (changed after the final review: ties at N can appear).
  - Summary count on a cut-off chart: `1,000 (Last.fm's limit, so this chart is cut off)`.
  - `artist` description: `Only show this artist (case-insensitive). Searches every row Last.fm returns, which is at most 1,000; long ranges get cut off, so a month is safer for rare artists.`
- Charts under the limit keep today's output exactly, including `doesn't appear in this period`.
- Repo style: tabs, no semicolons, single quotes, two `// ABOUTME:` lines already present in touched files.

## Review Focus

- Exactly 1,000 rows is cut off; 999 rows is not (boundary).
- A cut point of 1 reads "at most 1 play", using the existing `formatPlays`.
- A cut-off chart where the artist matches: the artist chart shows the match with no cut note; the track chart shows matches plus the note.
- Unfiltered calls on a cut-off chart get the cut-off summary too.
- Suggestions still appear after the cut-off no-match message.

---

### Task 1: Cut-off detection and messages on both chart tools

**Files:**
- Modify: `src/mcp/tools/authenticated.ts` (constants near `ARTIST_FILTER_SCHEMA` and `formatArtistNotFound`, the two chart handlers at about lines 813–1011)
- Test: `test/mcp/tools/weekly-chart-filters.test.ts`
- Snapshot: `test/mcp/__snapshots__/server.test.ts.snap`

**Interfaces:**
- Produces (exported for #75 to reuse):
  - `export const CHART_ROW_LIMIT = 1000`
  - `export function chartCut(playcounts: string[]): { cutOff: boolean; atMost: string }` — `atMost` is the last row's playcount, `''` when empty.
  - `formatArtistNotFound(query: string, suggestions: string[], cut?: { atMost: string; rows: 'artists' | 'tracks' }): string`

- [ ] **Step 1: Write the failing tests**

Add a `describe('cut-off charts')` block. Build a 1,000-row artist chart (`Artist 1`…`Artist 1000`, play counts descending to `'2'` on the last row) and a 1,000-row track chart where `Slowdive - Alison` (`'9'`) is a row and the last row's playcount is `'4'`. Let the stub client return them by setting `artists` / a new `tracks` variable (make `getWeeklyTrackChart` read `tracks`, default `trackChart`).

```typescript
it('says an absent artist has at most N plays on a cut-off artist chart', async () => {
	const text = await textOf('get_weekly_artist_chart', { artist: 'Paper Kites' })
	expect(text).toContain(`"Paper Kites" isn't in the top 1,000 artists for this period, so it has at most 2 plays.`)
	expect(text).toContain('narrow from/to (a month is usually complete)')
	expect(text).not.toContain("doesn't appear in this period")
})
it('reports the cut in the summary, filtered or not', async () => {
	expect(await textOf('get_weekly_artist_chart')).toContain("1,000 (Last.fm's limit, so this chart is cut off)")
	expect(await textOf('get_weekly_artist_chart', { artist: 'Artist 3' })).toContain("1,000 (Last.fm's limit, so this chart is cut off)")
})
it('shows a match on a cut-off artist chart without the absence message', async () => {
	const text = await textOf('get_weekly_artist_chart', { artist: 'artist 999' })
	expect(text).toContain('Artist 999')
	expect(text).not.toContain("isn't in the top 1,000")
})
it('notes hidden tracks after matches on a cut-off track chart', async () => {
	const text = await textOf('get_weekly_track_chart', { artist: 'slowdive' })
	expect(text).toContain('Alison')
	expect(text).toContain("Tracks by slowdive with 4 or fewer plays aren't shown (Last.fm stops charts at 1,000 rows).")
})
it('says an absent artist has at most N plays on a cut-off track chart', async () => {
	const text = await textOf('get_weekly_track_chart', { artist: 'Bon Iver' })
	expect(text).toContain(`"Bon Iver" isn't in the top 1,000 tracks for this period, so it has at most 4 plays.`)
})
it('uses the singular for a cut point of 1', async () => {
	// last row playcount '1'
	expect(text).toContain('at most 1 play.')
})
it('treats a 999-row chart as complete', async () => {
	// 999 rows, no match
	expect(text).toContain("doesn't appear in this period")
	expect(text).not.toContain('cut off')
})
it('describes the artist filter as limited to 1,000 rows', () => {
	// read meta.inputSchema shape's artist description for both tools
	expect(description).toBe("Only show this artist (case-insensitive). Searches every row Last.fm returns, which is at most 1,000; long ranges get cut off, so a month is safer for rare artists.")
})
```

The suggestion test from the Review Focus: on the cut-off artist chart, `artist: 'Artist 99'`-style near misses are hard to build without a real match; instead assert that a query `'tist 100'` on the cut-off chart yields both the at-most message and `Did you mean:`.

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npx vitest run test/mcp/tools/weekly-chart-filters.test.ts`
Expected: the new cases FAIL (old messages); existing cases PASS.

- [ ] **Step 3: Implement**

- Add `CHART_ROW_LIMIT` and `chartCut` next to `formatArtistNotFound`; extend `formatArtistNotFound` with the optional `cut` argument producing the Global Constraints copy (use `formatPlays(atMost)` for "N plays"/"1 play"; keep `Did you mean:` after it).
- In both handlers compute `const cut = chartCut(rows.map((r) => r.playcount))` once.
- Summary count: `cut.cutOff ? "1,000 (Last.fm's limit, so this chart is cut off)" : String(length)` in both the filtered and unfiltered summaries.
- Track chart with matches and `cut.cutOff`: append the hidden-tracks line after the match list.
- Replace the `ARTIST_FILTER_SCHEMA` description; in both tool descriptions replace "anywhere in the chart, not just the top rows" with "in the chart (Last.fm returns at most 1,000 rows, so long ranges get cut off)".

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npx vitest run test/mcp/tools/weekly-chart-filters.test.ts`
Expected: PASS.

- [ ] **Step 5: Update the tool snapshot and run the whole suite, lint and format**

Run: `npx vitest run -u test/mcp/server.test.ts && npm test -- --run && npm run lint && npm run format:check`
Expected: snapshot diff limited to the changed descriptions; all tests pass; no lint or format errors.

- [ ] **Step 6: Commit**

```bash
git add src/mcp/tools/authenticated.ts test/mcp/tools/weekly-chart-filters.test.ts test/mcp/__snapshots__/server.test.ts.snap docs/superpowers/specs/2026-12-13-chart-filter-cutoff-design.md docs/superpowers/plans/2026-12-13-chart-filter-cutoff.md
git commit -m "fix(tools): say when Last.fm cut a chart off at 1,000 rows"
```
