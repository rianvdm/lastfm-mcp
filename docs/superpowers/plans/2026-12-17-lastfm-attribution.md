# Last.fm Attribution Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every successful result from the 19 Last.fm data tools ends with a "Data from Last.fm" line linking to the most relevant Last.fm page, with a test that fails if a tool leaves it out.

**Architecture:** A new helper module builds the credit line and Last.fm page URLs. Each data tool appends the line as the last line of its body, before the "Next steps" block. One table-driven test file covers every data tool and fails when a registered data tool has no case.

**Tech Stack:** TypeScript (strict), Cloudflare Workers, `@modelcontextprotocol/server`, vitest 4 with `@cloudflare/vitest-pool-workers` 0.22, Node 22.

**Spec:** `docs/superpowers/specs/2026-12-17-lastfm-attribution-design.md`

## Global Constraints

- Branch: `lastfm-attribution` (already created; the spec is committed on it). Never commit to `main`; a merge to `main` deploys to production.
- Every new file starts with exactly two `// ABOUTME:` lines (what it is; its purpose or scope).
- Prettier: tabs, no semicolons, single quotes, 140-char width. Run `npm run format` before each commit.
- Credit line, exact: `**Data from Last.fm** → <url>`
- Recommendation pick line, exact: `**Last.fm:** <artist url>`
- The credit is the last line of the result body: after any ListenToMore line and sign-in note, before the `---` / `**Next steps:**` block. It appears exactly once per result.
- No credit on errors (`toolError`), the sign-in message (`AUTH_REQUIRED`), `ping`, `server_info`, or `lastfm_auth_status`.
- Use the `url` from the Last.fm response when it's a non-empty string; otherwise build it. Test fixtures in this repo use `url: ''`, so the fallback path is the common one in tests.
- User-page links use the username the result is about (the `username` argument when given), not always the signed-in user.
- No per-row links in lists, no period or date parameters on library links.
- Commit messages: plain sentence-case subject, no `feat:` prefix (repo style), ending with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus

1. Names with URL-reserved or non-ASCII characters (`AC/DC`, `Sigur Rós`, `?uestlove`, `Simon & Garfunkel`, `Mumford + Sons`) must produce links that open the right Last.fm page. Pinned in Task 1's encoder tests and its live check.
2. A `username` argument naming someone other than the signed-in user must link to that user's pages. Pinned in Task 3 (`get_top_artists` with `username: 'other'`).
3. A Last.fm response whose `url` is empty or missing must still get a working link. Pinned in Task 2 (`get_artist_info` with `url: ''`) and Task 3 (`get_user_info` with `url: ''`).
4. The credit must not land after "Next steps" or appear twice (for example once from a shared formatter and once from the tool). Pinned by the shared `expectCredit` assertion in every Task 2–4 case.
5. A data tool registered in future without a credit case must fail the suite. Pinned by the coverage guard in Task 4.

---

### Task 1: Attribution helper

**Files:**
- Create: `src/utils/lastfm-attribution.ts`
- Test: `test/utils/lastfm-attribution.test.ts`

**Interfaces:**
- Produces:
  - `buildLastfmCredit(url: string): string` → `` `**Data from Last.fm** → ${url}` ``
  - `buildLastfmPickLine(url: string): string` → `` `**Last.fm:** ${url}` ``
  - `lastfmArtistUrl(artist: string): string` → `https://www.last.fm/music/<enc(artist)>`
  - `lastfmAlbumUrl(artist: string, album: string): string` → `https://www.last.fm/music/<enc(artist)>/<enc(album)>`
  - `lastfmTrackUrl(artist: string, track: string): string` → `https://www.last.fm/music/<enc(artist)>/_/<enc(track)>`
  - `type LastfmUserSection = 'library' | 'library/artists' | 'library/albums' | 'library/tracks' | 'loved'`
  - `lastfmUserUrl(username: string, section?: LastfmUserSection): string` → `https://www.last.fm/user/<enc(username)>` plus `/<section>` when given
  - `lastfmUserArtistUrl(username: string, artist: string): string` → `https://www.last.fm/user/<enc(username)>/library/music/<enc(artist)>`
  - `preferUrl(apiUrl: string | undefined, fallback: () => string): string` → `apiUrl` when it's a non-empty string, else `fallback()`
  - `enc` (not exported) = `encodeURIComponent(s).replace(/%20/g, '+')`

- [ ] **Step 1: Write the failing tests**

`describe('lastfm-attribution')` with these cases (values checked against Last.fm's own `url` fields on 2026-12-17, except where noted):

```typescript
expect(buildLastfmCredit('https://www.last.fm/music/Radiohead')).toBe('**Data from Last.fm** → https://www.last.fm/music/Radiohead')
expect(buildLastfmPickLine('https://www.last.fm/music/Slowdive')).toBe('**Last.fm:** https://www.last.fm/music/Slowdive')

expect(lastfmArtistUrl('AC/DC')).toBe('https://www.last.fm/music/AC%2FDC')
expect(lastfmArtistUrl('Sigur Rós')).toBe('https://www.last.fm/music/Sigur+R%C3%B3s')
expect(lastfmArtistUrl('"Weird Al" Yankovic')).toBe('https://www.last.fm/music/%22Weird+Al%22+Yankovic')
expect(lastfmArtistUrl('?uestlove')).toBe('https://www.last.fm/music/%3Fuestlove')
// Last.fm itself prints & and + literally; encoding them keeps the URL unambiguous. Live-checked in Step 5.
expect(lastfmArtistUrl('Simon & Garfunkel')).toBe('https://www.last.fm/music/Simon+%26+Garfunkel')
expect(lastfmArtistUrl('Mumford + Sons')).toBe('https://www.last.fm/music/Mumford+%2B+Sons')

expect(lastfmTrackUrl('AC/DC', 'T.N.T.')).toBe('https://www.last.fm/music/AC%2FDC/_/T.N.T.')
expect(lastfmAlbumUrl('Radiohead', 'OK Computer')).toBe('https://www.last.fm/music/Radiohead/OK+Computer')

expect(lastfmUserUrl('rj')).toBe('https://www.last.fm/user/rj')
expect(lastfmUserUrl('rj', 'library/artists')).toBe('https://www.last.fm/user/rj/library/artists')
expect(lastfmUserUrl('rj', 'loved')).toBe('https://www.last.fm/user/rj/loved')
expect(lastfmUserArtistUrl('rj', 'The Paper Kites')).toBe('https://www.last.fm/user/rj/library/music/The+Paper+Kites')

expect(preferUrl('https://www.last.fm/music/X', () => 'fallback')).toBe('https://www.last.fm/music/X')
expect(preferUrl('', () => 'fallback')).toBe('fallback')
expect(preferUrl(undefined, () => 'fallback')).toBe('fallback')
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npx vitest run test/utils/lastfm-attribution.test.ts`
Expected: FAIL (module not found)

- [ ] **Step 3: Implement the module per the Interfaces block**

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npx vitest run test/utils/lastfm-attribution.test.ts`
Expected: PASS

- [ ] **Step 5: Live-check the encoded URLs**

For each artist URL in Step 1, plus `lastfmTrackUrl('AC/DC', 'T.N.T.')`, run `curl -s -o /dev/null -w '%{http_code} %{redirect_url}\n' '<url>'`. Expected: `200`, or a `301`/`302` to the same artist's canonical page. If Last.fm answers bots with `403`, open the six URLs in a browser instead and confirm each shows the right artist. If `%26` or `%2B` doesn't resolve, switch `enc` to leave `&` and `+` literal (Last.fm's own form), update those two expectations, and note it in the commit message.

- [ ] **Step 6: Commit**

```bash
npm run format
git add src/utils/lastfm-attribution.ts test/utils/lastfm-attribution.test.ts
git commit -m "Add Last.fm credit line and page URL helpers"
```

### Task 2: Credit the public lookup tools

**Files:**
- Modify: `src/mcp/tools/public.ts` (handlers for `get_track_info`, `get_artist_info`, `get_album_info`, `get_artist_top_tracks`, `get_artist_top_albums`, `get_similar_artists`, `get_similar_tracks`)
- Create: `test/mcp/tools/lastfm-attribution.test.ts`

**Interfaces:**
- Consumes: Task 1's `buildLastfmCredit`, `lastfmArtistUrl`, `lastfmAlbumUrl`, `lastfmTrackUrl`, `preferUrl`.
- Produces (test file, used by Tasks 3 and 4):
  - `expectCredit(text: string, url: string): void`. Asserts `text` contains `` `**Data from Last.fm** → ${url}` `` exactly once, contains `**Data from Last.fm**` exactly once, and, when `**Next steps:**` is present, the credit's index is lower.
  - A `CASES` array of `{ tool: string; args: Record<string, unknown>; url: string; setup?: (client: StubClient) => void }`, run through `it.each(CASES)`. One stub server registers both `registerPublicTools` and `registerAuthenticatedTools` against one `StubClient` (a `vi.fn()` per client method), with a signed-in session `{ username: 'rj', sessionKey: 'key' }`. Arguments go through each tool's own `inputSchema.parse`, as in `test/mcp/tools/recent-tracks.test.ts`.

- [ ] **Step 1: Write the failing cases**

Build the harness and these `CASES`, with fixtures shaped by the types in `src/clients/lastfm.ts` (copy the patterns in `test/mcp/tools/public-listentomore-link.test.ts`):

| tool | args | fixture note | expected url |
|------|------|--------------|--------------|
| `get_artist_info` | `{ artist: 'radiohead' }` | `artist.url: 'https://www.last.fm/music/Radiohead'` | `https://www.last.fm/music/Radiohead` |
| `get_artist_info` (empty url) | `{ artist: 'radiohead' }` | `artist.name: 'Radiohead', url: ''` | `https://www.last.fm/music/Radiohead` |
| `get_album_info` | `{ artist: 'radiohead', album: 'ok computer' }` | names `Radiohead` / `OK Computer`, no `url` | `https://www.last.fm/music/Radiohead/OK+Computer` |
| `get_track_info` | `{ artist: 'AC/DC', track: 'T.N.T.' }` | `track.url: ''` | `https://www.last.fm/music/AC%2FDC/_/T.N.T.` |
| `get_artist_top_tracks` | `{ artist: 'Sigur Rós' }` | | `https://www.last.fm/music/Sigur+R%C3%B3s` |
| `get_artist_top_albums` | `{ artist: 'Sigur Rós' }` | | `https://www.last.fm/music/Sigur+R%C3%B3s` |
| `get_similar_artists` | `{ artist: 'Slowdive' }` | | `https://www.last.fm/music/Slowdive` |
| `get_similar_tracks` | `{ artist: 'Slowdive', track: 'Alison' }` | | `https://www.last.fm/music/Slowdive/_/Alison` |

Each case: `expectCredit(text, url)`. Where the tool shows a name Last.fm corrected (as `get_album_info` and `get_artist_info` do), build the URL from the name in the response, not the argument.

- [ ] **Step 2: Run to verify they fail**

Run: `npx vitest run test/mcp/tools/lastfm-attribution.test.ts`
Expected: 8 failures, each "expected … to contain '**Data from Last.fm** → …'"

- [ ] **Step 3: Add the credit to the seven handlers**

In each handler's text template, insert `\n\n${buildLastfmCredit(url)}` immediately before `${nextSteps}` (after the ListenToMore line and sign-in note). Compute `url` with `preferUrl(<response url>, () => <builder>)` where the response has a `url` field, else the builder alone.

- [ ] **Step 4: Run to verify they pass, plus the existing public tool tests**

Run: `npx vitest run test/mcp/tools/`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
npm run format
git add src/mcp/tools/public.ts test/mcp/tools/lastfm-attribution.test.ts
git commit -m "Credit Last.fm in artist, album, and track lookups"
```

### Task 3: Credit the listening-history tools

**Files:**
- Modify: `src/mcp/tools/authenticated.ts` (handlers for `get_recent_tracks`, `get_top_artists`, `get_top_albums`, `get_top_tracks`, `get_loved_tracks`, `get_user_info`, `get_listening_stats`, `get_weekly_chart_list`, `get_weekly_artist_chart`, `get_weekly_track_chart`, `get_artist_history`)
- Test: `test/mcp/tools/lastfm-attribution.test.ts`

**Interfaces:**
- Consumes: Task 1's `buildLastfmCredit`, `lastfmUserUrl`, `lastfmUserArtistUrl`, `preferUrl`; Task 2's `expectCredit` and `CASES`.

- [ ] **Step 1: Add the failing cases**

| tool | args | expected url |
|------|------|--------------|
| `get_recent_tracks` | `{}` | `https://www.last.fm/user/rj/library` |
| `get_recent_tracks` (artist filter) | `{ artist: 'The Paper Kites', from: FROM, to: TO }` (the constants in `recent-tracks.test.ts`) | `https://www.last.fm/user/rj/library/music/The+Paper+Kites` |
| `get_top_artists` | `{}` | `https://www.last.fm/user/rj/library/artists` |
| `get_top_artists` (other user) | `{ username: 'other' }` | `https://www.last.fm/user/other/library/artists` |
| `get_top_albums` | `{}` | `https://www.last.fm/user/rj/library/albums` |
| `get_top_tracks` | `{}` | `https://www.last.fm/user/rj/library/tracks` |
| `get_loved_tracks` | `{}` | `https://www.last.fm/user/rj/loved` |
| `get_user_info` | `{}`, fixture `user.url: ''` | `https://www.last.fm/user/rj` |
| `get_listening_stats` | `{}` | `https://www.last.fm/user/rj/library` |
| `get_weekly_chart_list` | `{}` | `https://www.last.fm/user/rj/library` |
| `get_weekly_artist_chart` | `{}` | `https://www.last.fm/user/rj/library/artists` |
| `get_weekly_track_chart` | `{}` | `https://www.last.fm/user/rj/library/tracks` |
| `get_artist_history` | `{ artist: 'The Paper Kites' }` | `https://www.last.fm/user/rj/library/music/The+Paper+Kites` |

For the `get_recent_tracks` artist filter, reuse `rangeStub` from `test/mcp/tools/recent-tracks.test.ts` (move it to `test/helpers/` if importing a test file is awkward). For `get_artist_history`, use `test/helpers/fakeLastfmHistory.ts` as `test/mcp/tools/artist-history-tool.test.ts` does. For `get_artist_history`, link to the artist name the history result resolved (the canonical spelling it prints), falling back to the `artist` argument.

Also add one negative case: `get_top_artists` with no session returns the sign-in text and `text` does not contain `**Data from Last.fm**`.

- [ ] **Step 2: Run to verify the new cases fail**

Run: `npx vitest run test/mcp/tools/lastfm-attribution.test.ts`
Expected: the 13 new positive cases FAIL; the negative case and Task 2's cases PASS.

- [ ] **Step 3: Add the credit to the eleven handlers**

Same placement as Task 2: `\n\n${buildLastfmCredit(url)}` immediately before the Next steps string. The user is `effectiveUsername` (the `username` argument or the session's). For `get_user_info`, use `preferUrl(user.url, () => lastfmUserUrl(effectiveUsername))`. For `get_artist_history`, insert between `formatArtistHistory(...)` and `buildNextSteps(steps)`.

- [ ] **Step 4: Run to verify they pass, plus the existing tool tests**

Run: `npx vitest run test/mcp/tools/`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
npm run format
git add src/mcp/tools/authenticated.ts test/
git commit -m "Credit Last.fm in listening-history results"
```

### Task 4: Credit recommendations and guard coverage

**Files:**
- Modify: `src/recommendations/format.ts` (`formatPick`, `formatRecommendations`)
- Test: `test/mcp/tools/lastfm-attribution.test.ts`, existing `test/recommendations/` format tests if they assert exact output

**Interfaces:**
- Consumes: Task 1's `buildLastfmCredit`, `buildLastfmPickLine`, `lastfmArtistUrl`, `lastfmUserUrl`; Task 2's harness.

- [ ] **Step 1: Write the failing tests**

- `CASES` entry: `get_music_recommendations`, `{}`, with stubs as in `test/mcp/tools/recommendations-tool.test.ts` `stubClient()`; expected credit url `https://www.last.fm/user/rj/library`.
- A separate test on the same result: each pick block contains `**Last.fm:** https://www.last.fm/music/<enc(pick)>` on the line after its ListenToMore line (with that stub, `Mojave 3` → `https://www.last.fm/music/Mojave+3`).
- Coverage guard, `it('covers every data tool')`: collect every registered tool name from the stub server, remove `ping`, `server_info`, `lastfm_auth_status`, and assert the remainder equals the set of `tool` values in `CASES` (19 names). Failure message names the missing tool.
- Exempt guard, `it.each(['ping', 'server_info', 'lastfm_auth_status'])`: result text does not contain `**Data from Last.fm**`.
- Error guard: `get_artist_info` with `getArtistInfo` rejecting `new Error('boom')` returns the `toolError` text without `**Data from Last.fm**`.

- [ ] **Step 2: Run to verify they fail**

Run: `npx vitest run test/mcp/tools/lastfm-attribution.test.ts`
Expected: the recommendations case and the pick-line test FAIL. The coverage, exempt, and error guards PASS (the coverage guard checks only that every data tool has a case, and the new recommendations case supplies the last one).

- [ ] **Step 3: Implement**

In `formatPick`, push `buildLastfmPickLine(lastfmArtistUrl(pick.name))` after the ListenToMore line. In `formatRecommendations`, every string it returns (the early returns included) ends its body with `\n\n${buildLastfmCredit(lastfmUserUrl(result.username, 'library'))}` before `nextSteps(...)`.

- [ ] **Step 4: Run the full suite**

Run: `npm test`
Expected: PASS. If a recommendations format test asserts exact output, update its expectation to include the new lines and say so in the commit message.

- [ ] **Step 5: Commit**

```bash
npm run format
git add src/recommendations/format.ts test/
git commit -m "Credit Last.fm in recommendations and guard every data tool"
```

### Task 5: Server instructions and non-affiliation copy

**Files:**
- Modify: `src/mcp/server.ts` (instructions array, about line 56)
- Modify: `test/mcp/server.test.ts` (new instructions test), `test/mcp/__snapshots__/server.test.ts.snap` (regenerated if it captures instructions)
- Modify: `src/pages/landing.html` (footer, about line 914)
- Modify: `README.md` (licence line, about line 218)

- [ ] **Step 1: Write the failing test**

In `test/mcp/server.test.ts`, next to `'names get_music_recommendations in the server instructions'`:

```typescript
it('asks assistants to credit Last.fm in the server instructions', () => {
	expect(instructions).toContain('Results come from Last.fm. When you present them, credit "Data from Last.fm" and keep the Last.fm link from the result.')
})
```

(Read `instructions` the way the neighbouring test does.)

- [ ] **Step 2: Run to verify it fails**

Run: `npx vitest run test/mcp/server.test.ts`
Expected: FAIL on the new test only.

- [ ] **Step 3: Implement**

- `src/mcp/server.ts`: add the exact sentence above as its own line after the "Most tool responses end with a \"Next steps\" block…" line, separated by `''`.
- `src/pages/landing.html` footer `<p>`: `Made by <a href="https://elezea.com">Rian van der Merwe</a> · Built on the <a href="https://www.last.fm/api">Last.fm API</a> · An independent, unofficial integration, not affiliated with or endorsed by Last.fm`. Bump `LANDING_PAGE_UPDATED` in `src/pages/landing.ts` to `2026-12-17` if that constant tracks copy changes (read its comment).
- `README.md` line 218: `MIT. Built on the [Last.fm API](https://www.last.fm/api). Last.fm MCP is an independent, unofficial integration that isn't affiliated with or endorsed by Last.fm.`

- [ ] **Step 4: Run the full checks**

Run: `npx vitest run -u test/mcp/server.test.ts && npm test && npm run lint && npm run format:check && npm run build`
Expected: all PASS. Inspect the snapshot diff: only the instructions text may change.

- [ ] **Step 5: Commit**

```bash
git add src/mcp/server.ts src/pages/landing.html src/pages/landing.ts README.md test/mcp/
git commit -m "Ask assistants to credit Last.fm and use the agreed non-affiliation wording"
```

## Closing checks

- `npm test`, `npm run lint`, `npm run format:check`, and `npm run build` all pass on the branch head.
- `grep -c 'buildLastfmCredit(' src/mcp/tools/public.ts src/mcp/tools/authenticated.ts src/recommendations/format.ts` accounts for 7, 11, and at least 1 calls.
- Run `npm run dev` and call `get_artist_info` for `AC/DC` through MCP Inspector or `curl` against `http://localhost:8787/mcp` if a local session is practical; otherwise rely on the handler tests and say so in the PR.
- Nothing is deployed and nothing is merged without Rian's go-ahead.
