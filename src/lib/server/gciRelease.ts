/**
 * GunCAD Index (GCI) release lookups, server-side only.
 */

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

/**
 * Resolve the LBRY URI to download for a model ID, on the server.
 * Uses the GCI release's lbry:// link; falls back to lbry://{modelId} if GCI
 * is unavailable or lists no lbry link (same fallback the pages used before).
 */
export async function resolveModelLbryUri(
	modelId: string,
	serverFetch: typeof fetch = fetch
): Promise<{ uri: string; releaseName: string | null }> {
	try {
		const release = await fetchGciRelease(modelId, serverFetch);
		const lbryUrl = decodeLbryUri(getReleaseLbryUrl(release));
		const releaseName = typeof release?.name === 'string' ? release.name : null;
		return { uri: lbryUrl || `lbry://${modelId}`, releaseName };
	} catch (error) {
		console.warn(`[gci] Falling back to lbry://${modelId}:`, error);
		return { uri: `lbry://${modelId}`, releaseName: null };
	}
}
