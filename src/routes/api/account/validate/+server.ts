import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { findActiveAccount } from '$lib/server/accountAuth';

export const POST: RequestHandler = async ({ request }) => {
	try {
		const { accountNumber } = await request.json();
		const account = await findActiveAccount(accountNumber || '');

		if (!account.ok) {
			if (account.reason === 'invalid_format') {
				return json({ valid: false, error: 'Account number must be 16 digits' }, { status: 400 });
			}
			if (account.reason === 'not_found') {
				return json({ valid: false, error: 'Account not found' }, { status: 404 });
			}
			return json({ valid: false, error: `Account status: ${account.status}` }, { status: 403 });
		}

		return json({ valid: true, userId: account.userId });
	} catch (error) {
		console.error('[account/validate] Error:', error);
		return json({ valid: false, error: 'Internal server error' }, { status: 500 });
	}
};
