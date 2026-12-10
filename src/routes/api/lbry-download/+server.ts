import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { LBRY_SERVER_URL } from '$env/static/private';
import { env } from '$env/dynamic/private';
import { dev } from '$app/environment';
import { createReadStream } from 'fs';
import { stat } from 'fs/promises';
import { access } from 'fs/promises';
import { checkDownloadGeo } from '$lib/server/geoCheck';
import { getCompletedModelPurchase } from '$lib/server/entitlement';
import { recordDownload, type DownloadFailureReason } from '$lib/server/downloadLog';
import { ModelSourceError, resolveModelLbryUri } from '$lib/server/gciRelease';

interface LBRYDownloadParams {
	modelId?: unknown;
}

/**
 * Model IDs are LBRY claim names with an optional claim-id prefix, e.g. "AFG_Decker380:c".
 * Rejects anything that could change the URI's meaning: schemes, paths, '#', query
 * characters, whitespace and LBRY-reserved characters.
 */
const MODEL_ID_PATTERN = /^[^\s/\\:#?&=@$%;"'<>{}|^~[\]`,*]{1,255}(?::[0-9a-fA-F]{1,40})?$/;

function isValidModelId(value: unknown): value is string {
	return typeof value === 'string' && MODEL_ID_PATTERN.test(value);
}

/** Make a value safe to put inside Content-Disposition's quoted filename. */
function sanitizeFileName(name: string): string {
	const cleaned = name
		.replace(/[\r\n"\\/]/g, '')
		// Header values must be ASCII; drop control chars and replace non-ASCII
		// eslint-disable-next-line no-control-regex
		.replace(/[\x00-\x1f\x7f]/g, '')
		.replace(/[^\x20-\x7e]/g, '_')
		.trim()
		.slice(0, 200);
	return cleaned || 'download';
}

/** Returned instead of the file when the started row could not be recorded. */
function recordFailedResponse(): Response {
	return json(
		{ error: 'Your download could not be started. Please try again.', reason: 'record_failed' },
		{ status: 503 }
	);
}

// Helper function to wait for file to be fully downloaded
async function waitForFile(filePath: string, maxWaitTime = 60000): Promise<void> {
	const startTime = Date.now();
	const checkInterval = 500; // Check every 500ms

	while (Date.now() - startTime < maxWaitTime) {
		try {
			await access(filePath);
			// File exists, now check if it's still being written to by comparing size
			const stats1 = await stat(filePath);
			await new Promise((resolve) => setTimeout(resolve, 1000));
			const stats2 = await stat(filePath);

			// If size hasn't changed, file is complete
			if (stats1.size === stats2.size && stats2.size > 0) {
				return;
			}
		} catch {
			// File doesn't exist yet, wait and try again
			await new Promise((resolve) => setTimeout(resolve, checkInterval));
		}
	}

	throw new Error('Download timeout - file took too long to download');
}

/**
 * LBRY File Download Endpoint
 *
 * This endpoint handles downloading files from LBRY by acting as a proxy between
 * the browser and LBRY's streaming server.
 *
 * Access checks, all enforced here (the browser prechecks are only for UX):
 * 1. Logged-in session required (401)
 * 2. Geo/VPN check, honoring BYPASS_GEO_CHECK (403, reason: geo_blocked)
 * 3. Completed purchase of this model in payments (403, reason: no_purchase)
 * 4. The LBRY URI is resolved on the server from the model ID; the browser
 *    never supplies a URI or filename.
 *
 * Download records (public.downloads), the only source of public download counts:
 * - blocked: logged-in user refused by the geo check (best-effort)
 * - failed: fetching the file failed after access was granted (best-effort)
 * - started: the file source responded and streaming is about to begin. Fails
 *   closed: if this row cannot be written, the file is not served (503).
 *
 * Flow:
 * 1. Browser calls this endpoint with { modelId }
 * 2. This endpoint calls LBRY daemon's `get` method with save_file: false
 * 3. LBRY returns a streaming URL (http://localhost:5280/stream/{hash})
 * 4. We convert it to use our nginx proxy (https://lbry.wild1.net/lbry-stream/{hash})
 * 5. We fetch from the proxied URL and stream the response back to the browser
 * 6. Browser receives the file as a blob and triggers download
 *
 * Why this approach:
 * - save_file: false tells LBRY to stream content instead of downloading to disk
 * - Port 5280 is not publicly accessible, so we use nginx reverse proxy
 * - SvelteKit server maintains persistent connection to LBRY, preventing "inactive" errors
 * - Browser gets file as a proper download without opening new tabs
 *
 * Nginx config required on LBRY server:
 * location /lbry-stream/ {
 *   proxy_pass http://127.0.0.1:5280/stream/;
 *   proxy_buffering off;
 *   ...
 * }
 */
export const POST: RequestHandler = async ({ request, locals, fetch: serverFetch }) => {
	// 1. Require a logged-in session
	const userId = locals.session?.user?.id;
	if (!userId) {
		return json(
			{ error: 'Please log in to download this model.', reason: 'not_authenticated' },
			{ status: 401 }
		);
	}

	// Validate input before the (paid) geo lookup
	let body: LBRYDownloadParams;
	try {
		body = await request.json();
	} catch {
		return json({ error: 'Invalid request body' }, { status: 400 });
	}

	const modelId = body?.modelId;
	if (!isValidModelId(modelId)) {
		return json({ error: 'Invalid request: a valid modelId is required' }, { status: 400 });
	}

	// 2. Geo/VPN check on the server
	const geo = await checkDownloadGeo(request);
	if (!geo.allowed) {
		await recordDownload({
			userId,
			modelId,
			paymentId: null,
			status: 'blocked',
			failureReason: 'geo_blocked',
			geo
		});
		return json(
			{
				error:
					('reason' in geo && geo.reason) ||
					'Download is not available from your current network or location.',
				reason: 'geo_blocked'
			},
			{ status: 403 }
		);
	}

	// 3. Require a completed purchase of this model
	let paymentId: string;
	try {
		const purchase = await getCompletedModelPurchase(userId, modelId);
		if (!purchase) {
			return json(
				{ error: 'You have not purchased this model.', reason: 'no_purchase' },
				{ status: 403 }
			);
		}
		paymentId = purchase.id;
	} catch (error) {
		console.error('[lbry-download] Purchase check failed:', error);
		return json({ error: 'Failed to check purchase status' }, { status: 500 });
	}

	const recordStarted = (modelTitle: string | null, isMock = false) =>
		recordDownload({ userId, modelId, modelTitle, paymentId, status: 'started', isMock, geo });
	const recordFailed = (reason: DownloadFailureReason) =>
		recordDownload({ userId, modelId, paymentId, status: 'failed', failureReason: reason, geo });

	// DEV ONLY: serve a generated sample file instead of contacting LBRY.
	// All access checks above still apply. `dev` is the constant `false` in production
	// builds, so this branch and the dynamically imported module are removed from the
	// build output entirely (enforced by `npm run verify:build`).
	if (dev && env.MOCK_LBRY_DOWNLOADS === 'true') {
		const { createMockDownloadResponse } = await import('$lib/server/dev/mockDownload');
		if (!(await recordStarted(null, true))) return recordFailedResponse();
		return createMockDownloadResponse(modelId, `${sanitizeFileName(modelId)}-MOCK.zip`);
	}

	// 4. Resolve the LBRY URI on the server from the model ID
	let lbryUri: string;
	let releaseName: string | null;
	try {
		({ uri: lbryUri, releaseName } = await resolveModelLbryUri(modelId, serverFetch));
	} catch (error) {
		await recordFailed('source_unavailable');
		if (error instanceof ModelSourceError) {
			return json({ error: error.message, reason: 'source_unavailable' }, { status: 502 });
		}
		throw error;
	}
	if (!lbryUri.startsWith('lbry://')) {
		console.error('[lbry-download] Resolved URI is not an lbry:// URI:', lbryUri);
		await recordFailed('source_unavailable');
		return json({ error: 'Could not resolve download for this model' }, { status: 502 });
	}

	const fileName = `${sanitizeFileName(releaseName || modelId)}.zip`;

	// Which step failed, for the failed row written in the catch below
	let failureReason: DownloadFailureReason = 'lbry_error';

	try {
		console.log('[lbry-download] Downloading', { userId, modelId, lbryUri });

		// Call LBRY's get method to download the file
		// CRITICAL: Use save_file: false to enable streaming mode
		// save_file: true would download to disk on LBRY server (not accessible remotely)
		// save_file: false returns a streaming URL we can fetch from
		const response = await fetch(LBRY_SERVER_URL, {
			method: 'POST',
			headers: {
				'Content-Type': 'application/json'
			},
			body: JSON.stringify({
				method: 'get',
				params: {
					uri: lbryUri,
					save_file: false
				}
			})
		});

		if (!response.ok) {
			throw new Error(`LBRY server returned ${response.status}`);
		}

		const data = await response.json();

		if (data.error) {
			throw new Error(data.error.message || 'LBRY download failed');
		}

		const result = data.result;

		// If there's a streaming URL, use it - this is the primary method
		if (result.streaming_url) {
			console.log('Original streaming URL:', result.streaming_url);

			// Convert the LBRY streaming URL to use our nginx proxy
			// LBRY returns: http://localhost:5280/stream/{hash}
			// We need: https://lbry.wild1.net/lbry-stream/{hash}
			//
			// Why? Port 5280 is not publicly accessible and only works on localhost
			// The nginx proxy on the LBRY server forwards /lbry-stream/ to localhost:5280/stream/
			const streamUrl = new URL(result.streaming_url);
			const streamHash = streamUrl.pathname.replace('/stream/', '');

			const lbryUrl = new URL(LBRY_SERVER_URL);
			const streamingUrl = `${lbryUrl.protocol}//${lbryUrl.hostname}/lbry-stream/${streamHash}`;

			console.log('Proxied streaming URL:', streamingUrl);

			failureReason = 'stream_error';
			try {
				// Fetch the file from the proxied streaming URL
				// This SvelteKit server maintains the connection to LBRY, preventing
				// the "inactive download" issue that occurs when browsers try direct access
				console.log('Fetching from streaming URL...');
				const fileResponse = await fetch(streamingUrl, {
					method: 'GET',
					signal: AbortSignal.timeout(60000) // 60 second timeout for large files
				});

				console.log('Streaming URL response status:', fileResponse.status);

				if (!fileResponse.ok) {
					throw new Error(
						`Streaming URL returned ${fileResponse.status}: ${fileResponse.statusText}`
					);
				}

				console.log('Successfully fetched from streaming URL, streaming to client...');

				// Fail closed: no started row, no file
				if (!(await recordStarted(releaseName))) {
					await fileResponse.body?.cancel().catch(() => {});
					return recordFailedResponse();
				}

				// Stream the file directly to the browser
				// The browser will receive this as a download
				return new Response(fileResponse.body, {
					headers: {
						'Content-Type': 'application/octet-stream',
						'Content-Disposition': `attachment; filename="${fileName}"`
					}
				});
			} catch (streamError) {
				console.error('Streaming URL failed with error:', streamError);
				throw new Error(
					`Failed to download via streaming URL: ${streamError instanceof Error ? streamError.message : 'Unknown error'}`
				);
			}
		}

		// Fallback to file path method
		// Try multiple possible path fields
		failureReason = 'file_missing';
		const filePath =
			result.download_path ||
			result.file_name ||
			result.output_file ||
			(result.blobs_in_stream && result.blobs_in_stream[0]?.download_path);

		if (!filePath) {
			console.error('[lbry-download] No file path found in LBRY result');
			throw new Error('Could not determine file path from LBRY response');
		}

		console.log('File path:', filePath);

		// Check if the file is already downloaded
		if (!result.completed) {
			// The file is still downloading, we need to wait
			console.log('File is downloading, waiting for completion...');
			await waitForFile(filePath);
		}

		// Check if file exists and get its size
		try {
			const fileStats = await stat(filePath);
			console.log('File size:', fileStats.size);

			// Fail closed: no started row, no file (checked before any stream is opened)
			if (!(await recordStarted(releaseName))) {
				return recordFailedResponse();
			}

			// Stream the file to the user
			const fileStream = createReadStream(filePath);

			return new Response(fileStream as any, {
				headers: {
					'Content-Type': 'application/octet-stream',
					'Content-Disposition': `attachment; filename="${fileName}"`,
					'Content-Length': fileStats.size.toString()
				}
			});
		} catch {
			console.error('File not found at path:', filePath);
			throw new Error(`File not found at expected path: ${filePath}`);
		}
	} catch (error) {
		console.error('Error downloading from LBRY:', error);
		await recordFailed(failureReason);
		return json(
			{ error: error instanceof Error ? error.message : 'Failed to download from LBRY server' },
			{ status: 500 }
		);
	}
};
