import { createClient } from '@supabase/supabase-js';
import { PUBLIC_SUPABASE_URL } from '$env/static/public';
import { SUPABASE_SERVICE_ROLE_KEY } from '$env/static/private';
import type { checkDownloadGeo } from '$lib/server/geoCheck';

const supabaseAdmin = createClient(PUBLIC_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
	auth: {
		autoRefreshToken: false,
		persistSession: false
	}
});

type DownloadGeo = Awaited<ReturnType<typeof checkDownloadGeo>>;

/**
 * started = file source responded and streaming is about to begin (the only status counted)
 * failed  = fetching the file failed after access was granted
 * blocked = a logged-in user was refused by the geo check
 */
export type DownloadStatus = 'started' | 'failed' | 'blocked';

export type DownloadFailureReason =
	| 'geo_blocked'
	| 'source_unavailable'
	| 'lbry_error'
	| 'stream_error'
	| 'file_missing';

export interface DownloadRecord {
	userId: string;
	modelId: string;
	modelTitle?: string | null;
	paymentId: string | null;
	status: DownloadStatus;
	failureReason?: DownloadFailureReason;
	isMock?: boolean;
	geo: DownloadGeo;
}

/** Geo columns from a geo check result. The IP address and provider debug data are never stored. */
function geoColumns(geo: DownloadGeo) {
	if ('debug' in geo && geo.debug && 'bypassed' in geo.debug && geo.debug.bypassed) {
		return {
			geo_check: 'bypassed',
			country: null,
			region: null,
			is_vpn: null,
			is_proxy: null,
			is_tor: null,
			is_relay: null
		};
	}

	const checked = geo as { country?: string; state?: string; security?: Record<string, boolean> };
	return {
		geo_check: 'checked',
		country: checked.country ?? null,
		region: checked.state ?? null,
		is_vpn: checked.security?.isVpn ?? null,
		is_proxy: checked.security?.isProxy ?? null,
		is_tor: checked.security?.isTor ?? null,
		is_relay: checked.security?.isRelay ?? null
	};
}

/**
 * Insert a row into public.downloads. Never throws: returns false if the insert
 * failed (already logged), and the caller decides whether that blocks the download.
 */
export async function recordDownload(record: DownloadRecord): Promise<boolean> {
	try {
		const { error } = await supabaseAdmin.from('downloads').insert({
			user_id: record.userId,
			model_id: record.modelId,
			model_title: record.modelTitle ?? null,
			download_type: 'purchased',
			payment_id: record.paymentId,
			status: record.status,
			failure_reason: record.failureReason ?? null,
			is_mock: record.isMock ?? false,
			...geoColumns(record.geo)
		});

		if (error) throw new Error(error.message);
		return true;
	} catch (error) {
		console.error('[download-log] Failed to record download:', {
			userId: record.userId,
			modelId: record.modelId,
			paymentId: record.paymentId,
			status: record.status,
			failureReason: record.failureReason ?? null,
			isMock: record.isMock ?? false,
			error: error instanceof Error ? error.message : String(error)
		});
		return false;
	}
}
