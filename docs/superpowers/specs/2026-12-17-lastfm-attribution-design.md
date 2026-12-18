# Last.fm attribution in tool results

*Short design, 2026-12-17. Size: a small change.*

## Intent

On 2026-12-17 Last.fm (Sam, Team Last.fm, via partners@last.fm) gave written consent for Last.fm MCP to run under the non-commercial API terms and be listed in AI app directories. The terms Rian proposed and Last.fm accepted:

- keep the name "Last.fm MCP" at lastfm-mcp.com;
- always describe it as an independent, unofficial integration that isn't affiliated with or endorsed by Last.fm;
- results show "Data from Last.fm" with links back to the relevant Last.fm artist, album, and track pages;
- every directory listing carries the same line.

Today no tool result credits Last.fm, and the only Last.fm link is the profile URL in `get_user_info`. This change makes the server keep that promise, so the consent stays in good standing and the Claude directory submission can point to it.

## Goals

- Every successful result from the 19 tools that return Last.fm data ends with a "Data from Last.fm" line that links to the most relevant Last.fm page.
- A tool added later can't ship without the line: a test fails if one leaves it out.
- Assistants are asked, through the server instructions, to keep the credit and link when they present results.
- The landing page and README use the agreed non-affiliation wording.

## Non-goals

- A link on every row of a list. Lists can run to 1,000 rows; one link per result is enough.
- Links filtered to a period or date range (`date_preset`, `from`/`to` on Last.fm library pages). Link to the unfiltered page.
- MCP `resource_link` content blocks. Worth trying later; client support is unverified.
- Directory listing text (Claude, Glama, MCP Market). Rian edits those in each portal.
- `server.json` and the MCP Registry listing, which stays at 2.8.0.
- A release. Whether this ships as its own version is decided at release time.

## Anti-goals

- No credit line on errors, the sign-in message, or `ping`, `server_info`, and `lastfm_auth_status`. `classifyResult` in `src/mcp/instrumentation.ts` reads the start of the text, so the credit goes at the end and must not change how a result is classified.
- The credit must not push the "Next steps" block out of last place; models copy from it.
- No noticeable growth in result size: one short line per result, plus one per recommendation pick.

## Approaches

1. **A shared helper that each tool calls (picked).** `src/utils/lastfm-attribution.ts` builds the line, the way `buildListenToMoreLine` does today; each data tool passes the URL it has. A guard test covers all 19 tools. Touches 19 handlers, one line each.
2. Add the line centrally in the `tools/call` wrapper. Nothing could forget it, but the credit would land after "Next steps" unless the wrapper splits the text, and that wrapper's contract is that it never changes a result.
3. MCP `resource_link` blocks for the URLs. Client display is unverified, and the model still decides what to credit.

Rian picked 1 on 2026-12-17. Scope (option A, also picked by Rian): links on single-item results, one link per list, no per-row links.

## Design

**Helper.** `src/utils/lastfm-attribution.ts`, with the two `// ABOUTME:` header lines, exports:

- `buildLastfmCredit(url: string): string` returns `**Data from Last.fm** → <url>`, matching the ListenToMore line's shape.
- URL builders for pages the API response doesn't hand us: `lastfmArtistUrl(name)`, `lastfmTrackUrl(artist, track)`, `lastfmUserUrl(username, section?)` where `section` is `library`, `library/artists`, `library/albums`, `library/tracks`, `loved`, or `library/music/<artist>`. Prefer the `url` the API returned whenever the response has one.

**Placement.** The credit is the last line of the result body: after the ListenToMore line and any sign-in note, before the `---` / "Next steps" block.

**Links per tool** (my call; correct any you'd point elsewhere):

| Tool | Last.fm page |
|------|--------------|
| `get_track_info` | the track (API `url`) |
| `get_artist_info` | the artist (API `url`) |
| `get_album_info` | the album (API `url`) |
| `get_artist_top_tracks`, `get_artist_top_albums`, `get_similar_artists` | the artist |
| `get_similar_tracks` | the track asked about |
| `get_recent_tracks` | the user's library; with `artist` set, `library/music/<artist>` |
| `get_top_artists` / `get_top_albums` / `get_top_tracks` | `library/artists` / `library/albums` / `library/tracks` |
| `get_weekly_artist_chart` / `get_weekly_track_chart` | `library/artists` / `library/tracks` |
| `get_weekly_chart_list`, `get_listening_stats` | the user's library |
| `get_loved_tracks` | `loved` |
| `get_user_info` | the profile (API `url`) |
| `get_artist_history` | `library/music/<artist>` |
| `get_music_recommendations` | each pick gets a `**Last.fm:** <artist url>` line next to its ListenToMore line; the result ends with the credit line, linking to the user's library |

User-page links use the username the result is about (the `username` argument when given), not always the signed-in user.

**Server instructions.** Add one line to the instructions in `src/mcp/server.ts`: results come from Last.fm, and when presenting them, credit "Data from Last.fm" and keep the Last.fm link. Update the server snapshot.

**Copy.** Landing page footer and README licence line read "an independent, unofficial integration that isn't affiliated with or endorsed by Last.fm" (or a phrasing that keeps every part of it). Keep "Built on the Last.fm API".

**Tests.**

- Unit tests for the helper, including URL encoding for names with spaces, `+`, `/`, `&`, `?`, `#`, and non-ASCII characters, and usernames.
- A guard test that runs each of the 19 data tools against fixtures and checks the credit line appears once, before "Next steps"; and that errors, the sign-in message, `ping`, `server_info`, and `lastfm_auth_status` don't carry it.

## Left to the builder

- How Last.fm encodes names in URLs. Spaces become `+`; check a handful of awkward names (AC/DC, Sigur Rós, "Weird Al" Yankovic, a name with `+`) against live last.fm pages before settling the encoder. Last.fm's `url` fields show the canonical form.
- How the guard test reaches all 19 tools: extend the existing tool-test helpers or build a small harness.
- Exact wording of the server instruction line.
