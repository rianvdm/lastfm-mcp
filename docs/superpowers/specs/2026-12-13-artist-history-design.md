# get_artist_history: First Play, Last Play, and Plays per Year

**Date:** 2026-12-13
**Status:** In review
**Issue:** [#75](https://github.com/rianvdm/lastfm-mcp/issues/75)
**Depends on:** [#81](https://github.com/rianvdm/lastfm-mcp/pull/81) (`chartCut`, `CHART_ROW_LIMIT`)

## Why

People ask their assistant "when did I first listen to X?", "when was I most into X?" and "did I stop listening to X?". Last.fm has no endpoint for any of these, so today an agent pages through raw scrobbles or narrows chart ranges by hand. The issue records one Claude session that took about 40 calls, read about 1,560 scrobbles, and still couldn't rule out 2010–2011. Tool events point the same way: `get_recent_tracks` is the second most-called tool (9,695 calls in the 30 days to 2026-12-13), its p95 is 8.1 s, and on 2026-12-09 one ChatGPT session made 3,097 calls to it in about three hours. Tool events don't record arguments, so that last link is inference.

Success: one `get_artist_history` call answers these questions, and long `get_recent_tracks` runs get rarer. Tool events will show both.

## What the tool returns

For one artist and one user (the signed-in user by default):

- First play: date, time, and track.
- Last play: date, time, and track.
- Total plays, from Last.fm's own count.
- Plays per year.
- Plays with a bad timestamp ("undated"), when there are any.
- Every spelling it merged into the answer.
- Whether the answer is complete, and if not, what's missing and how to finish it.

Sketch, for an account with merged spellings and undated plays:

```
🎤 Artist history for bordesak: The Paper Kites

First play: 11 Nov 2013, 13:58 UTC · "Young"
Last play: 3 Dec 2026, 08:42 UTC · "Give Me Your Fire, Give Me Your Rain"
Total plays: 477
Plays per year: 2013: 8 · 2014: 1 · 2015: 10 · 2016: 19 · 2017: 30 · 2018: 75 · 2019: 36 · 2022: 55 · 2023: 57 · 2024: 38 · 2025: 56 · 2026: 92
Spellings counted: The Paper Kites, Paper Kites
Undated plays: 0

✅ Complete: per-year plays plus undated plays add up to the total.
```

## Goals

- One call answers first play, last play, total plays, and plays per year for an artist, on accounts of any size, or says exactly what it couldn't finish.
- The answer is exact. The test on Rian's account (below) found first plays that match the raw scrobbles.
- A partial answer never reads as complete. An unfinished year is never reported as zero plays.

## Non-goals

- Track- or album-level history ("first time I played this song").
- Storing anyone's listening history beyond the existing response cache.
- Fixing the chart tools' 1,000-row limit for other tools. #81 makes them say when it bites.
- Changing the matching in the existing chart and recent-tracks filters. They keep exact matching.

## Anti-goals

- A wrong first play reported as fact. That's worse than "couldn't finish".
- Treating a chart that Last.fm cut off at 1,000 rows as complete. A cut-off chart that doesn't list the artist only shows the artist had few plays there, not none.
- Treating 1970-dated scrobbles as the first play. Rian's account has 11,156 of them.
- One call sending an unbounded number of Last.fm requests.

## What we learned before designing

All of this was measured on 2026-12-13 against the live Last.fm API on Rian's account (`bordesak`, 166,565 scrobbles, registered 11 Dec 2008).

1. **Charts stop at 1,000 rows.** `user.getWeeklyArtistChart` and `user.getWeeklyTrackChart` return at most the 1,000 most-played rows, whatever `limit` or `page` say. Yearly artist charts for 2016–2019 and 2022–2026 all came back with exactly 1,000 rows. The 2024 one adds up to 24,595 of the year's 25,885 scrobbles. A monthly chart (March 2024: 439 artists, 1,954 plays) matched the scrobble count exactly.
2. **Charts under the limit are complete.** For 2012, the yearly chart's 211 plays equal `user.getRecentTracks`' total for the year.
3. **Bad timestamps.** 11,156 scrobbles are dated 1 Jan 1970. No chart counts them: a chart for 1970 is empty. The oldest real scrobble is from 11 Dec 2008.
4. **`artist.getInfo`'s user play count includes undated plays.** For Dave Matthews & Tim Reynolds it reports 143: 18 in dated charts plus 125 undated.
5. **The method below works.** A throwaway script tried it on five artists, from a cold cache:

| Artist | Total | Dated + undated | First play found | Requests |
|---|---|---|---|---|
| Nils Frahm | 4,140 | 4,140 + 0 | 2016-06-02 | 37 |
| The Paper Kites | 477 | 477 + 0 | 2013-11-11, "Young" | 36 |
| Darkside | 104 | 104 + 0 | 2016-10-19 | 65 |
| Dave Matthews & Tim Reynolds | 143 | 18 + 125 | 2009-01-27 | 48 |
| Alicia Enstrom | 3 | 3 + 0 | 2023-07-31 | 73 |

The undated scan (13 requests) isn't included; it's shared by all of one user's questions. The Paper Kites result matches what a staging test found by hand on 2026-11-14.

## Approaches

1. **Yearly charts, split a year only when plays are missing (picked).** Fetch one chart per year. Compare what the charts found with Last.fm's total. Split only the cut-off years where the artist is missing, and only while plays are missing. Then find the exact first and last play inside the edge years. 36–73 requests cold on Rian's account.
2. **Binary search over the whole account (the issue's original plan).** Cumulative ranges from the start of the account grow past 1,000 rows quickly, so the search hits cut-off charts on any active account. Even without the cut, it needs about 20 more requests than approach 1 for the same answer.
3. **Monthly charts for every cut-off year.** It avoids the totals check, but it costs about 108 extra requests per call on Rian's account. That's several calls per answer, the problem the tool exists to fix.
4. **Read every scrobble.** One request per 1,000 scrobbles, so 167 for Rian. Too slow, and it burns the shared Last.fm rate limit.

Rian picked approach 1, with close spelling variants merged.

## Design

### Tool surface

`get_artist_history`, registered with the authenticated tools in `src/mcp/tools/authenticated.ts` (or a new module beside it), annotated `LASTFM_READ`.

```typescript
artist: z.string().min(1).describe('The artist to trace. Close spellings ("Paper Kites", "The Paper Kites") are counted together.')
username: z.string().optional().describe('Last.fm username (defaults to the signed-in user)')
timezone: z.string().optional().describe('IANA timezone for year boundaries and dates (e.g. "America/New_York"). Defaults to UTC.')
```

Signed out with no `username`: the usual `AUTH_REQUIRED` message. The description says when to use it ("first/last time I listened to X", "when was I most into X", "how many times have I played X") and that it replaces chains of chart and recent-tracks calls. Add it to the server instructions in `src/mcp/server.ts` and to the tool catalogue.

### Matching close spellings

A name's **key** is: Unicode NFKD with combining marks removed, lower case, a leading `the ` removed, `&` replaced by `and`, every character that isn't a letter or digit removed. Two names match when their keys are equal. "The Paper Kites", "paper kites" and "Paper-Kites" share a key; "Sigur Rós" and "Sigur Ros" share one.

A key that comes out empty (an artist named only punctuation) falls back to the existing `normalizeArtistName`. Put the key function in `src/mcp/tools/artistMatch.ts` beside the existing helpers.

**Finding spellings** (my call, after the builder check). Charts only show spellings that make some chart's top 1,000, so a rare spelling could hide below the cut everywhere and cause a false "No plays". Before the yearly pass, look up these spellings with `artist.getInfo`:

- the queried name, with `autocorrect=0`
- the queried name with a leading "The " added, or removed if it has one
- the queried name with `autocorrect=1`, whose corrected name counts if its key matches

Each spelling found later in a chart row is looked up too. Last.fm treats some spellings as the same artist record (case, for one), so de-duplicate the lookups by the `url` they return before adding totals; otherwise the same plays count twice.

**What "complete" means.** Complete means complete for the spellings listed in the output. A spelling that never reaches a chart's top 1,000 and isn't one of the variants above isn't counted. Its plays are by definition few, and the output lists the spellings it counted, so a reader can see what was covered.

### Algorithm

All requests go through one request policy (see Budget), concurrency 4.

1. **Totals.** Look up each spelling from "Finding spellings" with `artist.getInfo` and `username`. Error 6 (unknown artist) counts as 0. Keep a total per distinct record (by `url`); the artist's total is their sum. A spelling first seen in a chart row gets its lookup then.
2. **Undated plays.** Ask `user.getRecentTracks` with `to` set to the date floor, 2002-01-01 00:00 UTC (`1009843200`). If its total is more than zero, read those pages with the artist scan, matching by key, and count them. This is the same for every artist, so its responses are shared through the cache.
3. **First dated year.** `user.getRecentTracks` with `from` at the floor and `limit=1` gives the page count. The last page holds the oldest dated scrobble. That's 2 requests.
4. **Yearly charts.** One artist chart per calendar year in `timezone`, from the first dated year to the current year. From each chart, record the artist's plays (summing rows whose key matches) and whether it's cut off (`chartCut`).
5. **Fill in missing plays.** Track missing plays per record: its total minus the plays charts have found for it, minus its undated plays. While any record has plays missing, split each cut-off range that has no row for that record: two halves, then halves again, until a chart isn't cut off, lists the record, or the range is a week or shorter. A range that shows one spelling but not another with plays missing still gets split (my call, after the builder check). Stop as soon as nothing is missing. A week that's still cut off without the record is reported as unresolved. That's a limit we accept, not something to scan.
6. **Edges.** In the first year with plays, check month charts in order until one lists the artist or is cut off, then scan that month's scrobbles with the artist key. The oldest match is the first play. Do the same from December backwards in the last year with plays to find the last play. A cut-off month that turns out to have no match moves on to the next month.
7. **Result.** It's complete when per-year plays plus undated plays equal the total and both edges were found. Otherwise it's partial (see below).

The existing `scanArtistScrobbles` matches with `isSameArtist`. Give it a matcher parameter rather than copying it.

### Budget, deadline, and partial answers

Add `ARTIST_HISTORY_POLICY` beside `RECOMMENDATION_POLICY` in `src/utils/lastfmRequestPolicy.ts`: 90 requests, a 25 s deadline, 4 concurrent, 1 retry, 2 s maximum retry delay. My call: 90 covers every cold case the test measured (73 plus the 13-request undated scan) with a little room, and 25 s stays inside common MCP client timeouts. These are starting values for the builder to adjust from staging measurements.

When the budget, the deadline, or a Last.fm rate limit stops the call, it returns what it has:

- Years it couldn't finish read "at least N" or "unknown", never 0.
- A first or last play it couldn't pin down reads "not found yet", plus the earliest or latest year it's known to be in.
- The status line says partial, why, and: "Call again with the same arguments to continue: finished work is cached for 24 hours."

Repeating the call is the continuation, and it's best-effort (my call, after the builder check). Charts and artist lookups, which are most of the requests, stay cached for 24 hours, so a repeat call skips them. Recent-tracks pages stay cached for 5 minutes, so a repeat after that re-reads the undated scan and the edge-month scans: about 15–20 requests on Rian's account. That's a fraction of the budget, so each repeat still gets further, and no page argument or saved progress is needed. Every past-month scan uses fixed `from`/`to` bounds, so its pages stay stable between calls. The current month's scan pins `to` to the time of the call, as `get_recent_tracks` already does.

### Caching

Use the existing `CachedLastfmClient` paths and TTLs: 24 hours for weekly charts, 5 minutes for recent tracks, 24 hours for artist info. The privacy page promises that cached data tied to an account expires within 24 hours ([privacy.md line 70](https://github.com/rianvdm/elezea.com/blob/808e4952c43955dac2d698f8463f9b996ddfd5bb/src/content/pages/privacy.md?plain=1#L70)), and longer TTLs for past years would break that promise. Under 24 hours, a repeat or continuation call the same day costs only what it didn't finish. That leaves the last-play search on the current day's data up to a day stale through cached charts. That's acceptable for this question.

The month scans in step 6 go through the artist scan's per-page cache (5 minutes).

**Consistency (accepted limit).** The totals, charts, and scrobble pages can come from cache reads up to a day apart. If someone deletes or edits scrobbles that day, a breakdown can be stale even when the totals reconcile. The answer is as current as Last.fm's cached data, as with every other tool. A stronger consistency check isn't worth the requests for this tool.

### Output rules

- Dates use the same format as `get_recent_tracks`, in `timezone`.
- Years with zero plays are left out of the per-year line. Unresolved years appear as `2017: ≥3` or `2017: ?`.
- Undated plays appear only when there are any.
- Spellings appear only when more than one was counted.
- No plays at all, complete: "No plays of X found." With suggestions from the yearly charts' near misses (`suggestArtistNames`), as the chart tools do.
- Next steps: `get_weekly_track_chart` for the peak year with `artist` set, and `get_recent_tracks` with `artist` and the first-play month.

## Tests

- Key function: "The Paper Kites" = "paper kites" = "Paper-Kites"; "Sigur Rós" = "Sigur Ros"; "Simon & Garfunkel" = "Simon and Garfunkel"; "The The" ≠ "" (punctuation-only and "The"-only names fall back).
- Spelling discovery: a "The" variant with plays only below the cut is counted; two spellings that return the same `url` count once.
- Per-record splitting: a cut-off range that shows spelling A is still split while spelling B has plays missing.
- Algorithm, against a stubbed client:
  - The totals reconcile without splitting, so no split requests are made.
  - Plays hidden in a cut-off year are found by splitting, and splitting stops once nothing is missing.
  - Undated plays are counted and kept out of the year line.
  - A spelling found in a chart adds its `artist.getInfo` total.
  - The first and last play come from the edge-month scans; the first play is never a 1970 row.
  - A budget refusal mid-run gives a partial answer whose unfinished years aren't 0, and a second call with a warm stub cache completes it.
  - An unknown artist (error 6) with no plays gives "No plays" plus suggestions.
- Tool: signed out, the auth message; with `username`, that user's history; `timezone` moves year boundaries.
- Update the tool catalogue snapshot.

## Verification before merge

On staging, with Rian's account, run the five artists from the table plus one artist with merged spellings. Record each call's Last.fm request count (tool events `double2`) and duration, cold and repeated. Compare first plays with the test-script results above.

## Release

It ships in 2.10.0 with the other held changes. The release notes describe the tool, and the landing page's `LATEST_RELEASE` blurb names it. Nothing new is stored, so the privacy page doesn't change.

## Left to the builder

- Module layout: a new `src/mcp/tools/artistHistory.ts` for the algorithm is my suggestion.
- The exact output wording, matching the existing tools' style.
- Request ordering inside the concurrency limit. Start the yearly charts and the undated scan together.
- Whether the yearly chart pass can reuse `getWeeklyArtistChart`'s cache key as is (it should: same user, same from/to).
