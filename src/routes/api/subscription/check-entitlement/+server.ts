import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { hasCompletedModelPurchase } from '$lib/server/entitlement';

export const POST: RequestHandler = async ({ request, locals }) => {
	try {
		const { modelId } = await request.json();

		if (!modelId) {
			return json({ error: 'Model ID is required' }, { status: 400 });
		}

		const session = locals.session;

		if (!session?.user) {
			return json(
				{
					canDownload: false,
					reason: 'not_authenticated'
				},
				{ status: 401 }
			);
		}

		let purchased: boolean;
		try {
			purchased = await hasCompletedModelPurchase(session.user.id, modelId);
		} catch (purchaseError) {
			console.error('Error checking model purchase:', purchaseError);
			return json({ error: 'Failed to check purchase status' }, { status: 500 });
		}

		if (purchased) {
			return json({
				canDownload: true,
				reason: 'purchased'
			});
		}

		// No entitlement found
		return json({
			canDownload: false,
			reason: 'no_purchase'
		});
	} catch (error) {
		console.error('Error in check-entitlement:', error);
		return json({ error: 'Internal server error' }, { status: 500 });
	}
};
