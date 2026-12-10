import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { checkDownloadGeo } from '$lib/server/geoCheck';

export const GET: RequestHandler = async ({ request }) => {
	return json(await checkDownloadGeo(request));
};
