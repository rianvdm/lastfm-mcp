// ABOUTME: Builds the "Data from Last.fm" credit line and the Last.fm page URLs that tool results link back to.
// ABOUTME: Keeps the attribution Last.fm agreed to on 2026-12-17 in one place, so every data tool words it the same way.

const LASTFM = 'https://www.last.fm'

/** The Last.fm pages under a user's profile that results link to. */
export type LastfmUserSection = 'library' | 'library/artists' | 'library/albums' | 'library/tracks' | 'loved'

/**
 * Wraps a URL as a Markdown autolink. A bare URL ending in "." or an unmatched ")" (T.N.T., Sunn O))))
 * loses that character when a Markdown renderer auto-links it; inside <...> the whole URL is the link.
 */
function autolink(url: string): string {
	return `<${url}>`
}

/** The last line of every data tool's result body, above any Next steps block. */
export function buildLastfmCredit(url: string): string {
	return `**Data from Last.fm** → ${autolink(url)}`
}

/** The link under each recommended artist, next to its ListenToMore line. */
export function buildLastfmPickLine(url: string): string {
	return `**Last.fm:** ${autolink(url)}`
}

/**
 * Encodes one path segment the way Last.fm's own links do: percent-encoding, with spaces as `+`.
 * `&` and `+` are encoded too (Last.fm prints them literally), so a `+` in a name can't read as a space.
 */
function enc(segment: string): string {
	return encodeURIComponent(segment).replace(/%20/g, '+')
}

export function lastfmArtistUrl(artist: string): string {
	return `${LASTFM}/music/${enc(artist)}`
}

export function lastfmAlbumUrl(artist: string, album: string): string {
	return `${lastfmArtistUrl(artist)}/${enc(album)}`
}

export function lastfmTrackUrl(artist: string, track: string): string {
	return `${lastfmArtistUrl(artist)}/_/${enc(track)}`
}

export function lastfmUserUrl(username: string, section?: LastfmUserSection): string {
	const profile = `${LASTFM}/user/${enc(username)}`
	return section ? `${profile}/${section}` : profile
}

/** One artist's page in a user's library: their scrobbles of that artist. */
export function lastfmUserArtistUrl(username: string, artist: string): string {
	return `${lastfmUserUrl(username, 'library')}/music/${enc(artist)}`
}

/**
 * The URL Last.fm returned when it's a non-empty string; otherwise the built one.
 * Last.fm sometimes returns `/music/+noredirect/<artist>`, which only switches off its name autocorrect;
 * the credit links the plain page instead.
 */
export function preferUrl(apiUrl: string | undefined, fallback: () => string): string {
	return apiUrl ? apiUrl.replace(`${LASTFM}/music/+noredirect/`, `${LASTFM}/music/`) : fallback()
}
