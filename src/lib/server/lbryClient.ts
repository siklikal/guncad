import { LBRY_SERVER_URL } from '$env/static/private';

/** A full LBRY claim ID: 40 hex characters. */
export const CLAIM_ID_PATTERN = /^[0-9a-f]{40}$/i;

export function isClaimId(value: string): boolean {
	return CLAIM_ID_PATTERN.test(value);
}

/**
 * Call a method on the LBRY SDK JSON-RPC API at LBRY_SERVER_URL.
 * Throws on network errors, timeouts, non-2xx responses and SDK errors.
 */
export async function lbryRpc<T = unknown>(
	method: string,
	params: Record<string, unknown>,
	timeoutMs = 15000
): Promise<T> {
	const response = await fetch(LBRY_SERVER_URL, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({ method, params }),
		signal: AbortSignal.timeout(timeoutMs)
	});

	if (!response.ok) {
		throw new Error(`LBRY ${method} returned ${response.status}`);
	}

	const data = await response.json();
	if (data.error) {
		throw new Error(`LBRY ${method} failed: ${data.error.message || 'unknown error'}`);
	}

	return data.result as T;
}

interface ClaimSearchResult {
	items?: Array<{
		claim_id?: string;
		permanent_url?: string;
		value?: { title?: string };
	}>;
}

/**
 * Find the permanent lbry:// URL (lbry://name#claimid) for a full claim ID.
 * Returns null if LBRY has no such stream claim; throws if LBRY can't be reached.
 */
export async function findStreamByClaimId(
	claimId: string
): Promise<{ uri: string; title: string | null } | null> {
	const normalized = claimId.toLowerCase();
	const result = await lbryRpc<ClaimSearchResult>('claim_search', {
		claim_ids: [normalized],
		claim_type: 'stream',
		page_size: 1,
		no_totals: true
	});

	const claim = result.items?.find((item) => item.claim_id === normalized);
	if (!claim?.permanent_url?.startsWith('lbry://')) {
		return null;
	}

	return { uri: claim.permanent_url, title: claim.value?.title || null };
}
