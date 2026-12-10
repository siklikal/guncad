/**
 * GunCAD Index (GCI) release lookups, server-side only.
 */

import { findStreamByClaimId, isClaimId } from '$lib/server/lbryClient';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type GciRelease = any;

/**
 * Fetch a release from the GCI v2 API by its LBRY claim name (e.g. "Model-Name:1").
 * Pass SvelteKit's event.fetch where available.
 */
export async function fetchGciRelease(
	lbryId: string,
	serverFetch: typeof fetch = fetch
): Promise<GciRelease> {
	const apiUrl = `https://guncadindex.com/api/v2/releases/${encodeURIComponent(lbryId)}/`;
	const start = Date.now();
	const response = await serverFetch(apiUrl, {
		headers: {
			Accept: 'application/json',
			'User-Agent': 'guncad-vercel/1.0 (+https://guncad.vercel.app)',
			Referer: 'https://guncad.vercel.app'
		}
	});
	const elapsed = Date.now() - start;

	if (!response.ok) {
		const errorBody = await response.text();
		console.error(`[gci] Release API failed for ${lbryId}`, {
			status: response.status,
			statusText: response.statusText,
			elapsed: `${elapsed}ms`,
			body: errorBody.slice(0, 1000)
		});
		throw new Error(`GCI ${response.status} ${response.statusText} for ${lbryId} (${elapsed}ms)`);
	}

	console.log(`[gci] ${lbryId} OK ${elapsed}ms`);
	return await response.json();
}

/** The first lbry:// link listed for a release, or '' if there is none. */
export function getReleaseLbryUrl(release: GciRelease): string {
	return (
		release?.origin?.links?.find((link: { url?: string }) => link.url?.startsWith('lbry://'))
			?.url || ''
	);
}

/**
 * GCI lists lbry:// links URL-encoded (e.g. "lbry://Name%23b" for "lbry://Name#b").
 * LBRY needs the decoded form. Returns '' if the value is not valid percent-encoding.
 */
export function decodeLbryUri(uri: string): string {
	try {
		return decodeURIComponent(uri);
	} catch {
		return '';
	}
}

/** Raised when a model's LBRY address can't be determined; the message is safe to show users. */
export class ModelSourceError extends Error {
	constructor(message: string) {
		super(message);
		this.name = 'ModelSourceError';
	}
}

/**
 * Resolve the LBRY URI to download for a model ID, on the server.
 *
 * 1. The GCI release's lbry:// link (decoded).
 * 2. Fallback when GCI is unavailable or lists no link:
 *    - a full 40-character claim ID is looked up with LBRY claim_search to get its
 *      permanent URL (lbry://name#claimid), since "lbry://<claim id>" is not a valid address;
 *    - a claim name such as "Name:1" is used as lbry://Name:1, as before.
 *
 * Throws ModelSourceError if no valid address can be found.
 */
export async function resolveModelLbryUri(
	modelId: string,
	serverFetch: typeof fetch = fetch
): Promise<{ uri: string; releaseName: string | null }> {
	let releaseName: string | null = null;

	try {
		const release = await fetchGciRelease(modelId, serverFetch);
		releaseName = typeof release?.name === 'string' ? release.name : null;
		const lbryUrl = decodeLbryUri(getReleaseLbryUrl(release));
		if (lbryUrl.startsWith('lbry://')) {
			return { uri: lbryUrl, releaseName };
		}
		console.warn(`[gci] No usable lbry:// link for ${modelId}; using fallback`);
	} catch (error) {
		console.warn(`[gci] Lookup failed for ${modelId}; using fallback:`, error);
	}

	if (!isClaimId(modelId)) {
		return { uri: `lbry://${modelId}`, releaseName };
	}

	let stream: Awaited<ReturnType<typeof findStreamByClaimId>>;
	try {
		stream = await findStreamByClaimId(modelId);
	} catch (error) {
		console.error(`[lbry] claim_search failed for ${modelId}:`, error);
		throw new ModelSourceError(
			'The download source is unavailable right now. Please try again later.'
		);
	}

	if (!stream) {
		throw new ModelSourceError('This model could not be found on LBRY.');
	}

	return { uri: stream.uri, releaseName: releaseName || stream.title };
}
