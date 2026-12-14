# Chart Filters on Cut-Off Charts

**Date:** 2026-12-13
**Status:** Approved
**Related:** [#75](https://github.com/rianvdm/lastfm-mcp/issues/75) needs the same cut-off detection.

## Problem

Last.fm returns at most 1,000 rows from `user.getWeeklyArtistChart` and `user.getWeeklyTrackChart`, keeping the most-played rows; `limit` and `page` change nothing. Long ranges hit that limit for active listeners. On Rian's account every yearly artist chart from 2016 to 2019 and from 2022 to 2026 has exactly 1,000 rows, and the 2024 one adds up to 24,595 of the year's 25,885 scrobbles. The 2024 track chart covers 8,550 of them and stops at 4 plays.

The artist filter shipped on 2026-11-14 assumes the whole chart arrives, so:

- With no match, both chart tools say "X doesn't appear in this period" even when X was played and fell below the cut.
- The track chart lists an artist's tracks above the cut without saying that others may be missing.
- The `artist` description promises it "searches the whole chart", and the summary reports "1000" artists or tracks as if that were the total.

## Goal

An agent never reads a cut-off chart as complete: absence on a cut-off chart reads as "at most N plays", and partial track lists say they're partial.

## Non-goals

- Splitting the range automatically to get past the cut. That's what #75 does; these tools stay one Last.fm request per call.
- Fuzzier artist matching. The existing exact match and suggestions stay.

## Approaches

The approach is fixed by the bug: detect the cut and say so. The alternative of splitting ranges inside these tools was ruled out because it turns a one-request tool into a variable-cost one, which #75 handles with its own budget.

## Design

A chart is **cut off** when it has 1,000 or more rows (`CHART_ROW_LIMIT = 1000`). Its **cut point** is the play count of its last row. Anything not on the chart had at most that many plays.

1. **Artist chart, filter, no match, cut off:** `"X" isn't in the top 1,000 artists for this period, so it has at most N plays. Last.fm stops charts at 1,000 rows; narrow from/to (a month is usually complete) to check.` Suggestions still follow. Without a cut, the existing "doesn't appear in this period" message stays.
2. **Track chart, filter, cut off:** after any matches, add `Other tracks by X with N or fewer plays may be missing (Last.fm stops charts at 1,000 rows).` ("may be", because tracks tied at N can still appear). With no match on a cut-off track chart: `No tracks by "X" are in the top 1,000 for this period; each missing track has at most N plays.` followed by message 1's narrowing sentence. A track chart cuts off per track, so N bounds each missing track, not the artist's total.
3. **Summary line on a cut-off chart:** `1,000 (Last.fm's limit, so this chart is cut off)` in place of the bare count, with and without a filter.
4. **Descriptions:** the shared `artist` schema says it searches every row Last.fm returns, at most 1,000, that long ranges get cut off, and that a month is safer for rare artists. Each tool description drops "anywhere in the chart" for the same wording.

## Tests

In `test/mcp/tools/weekly-chart-filters.test.ts`, with a 1,000-row stub chart:

- Artist chart: no match on a cut-off chart gives the "at most N plays" message and not "doesn't appear"; a match is still shown; the summary says the chart is cut off.
- Track chart: matches on a cut-off chart carry the "N or fewer plays aren't shown" note; no match gives the cut-off message.
- A 999-row chart behaves as today.

Update the tool catalogue snapshot for the new descriptions.

## Left to the builder

- Exact placement of the notes within the existing output, matching its style.
