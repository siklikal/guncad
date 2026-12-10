import { createClient } from '@supabase/supabase-js';
import { PUBLIC_SUPABASE_URL } from '$env/static/public';
import { SUPABASE_SERVICE_ROLE_KEY } from '$env/static/private';

const supabaseAdmin = createClient(PUBLIC_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
	auth: {
		autoRefreshToken: false,
		persistSession: false
	}
});

/**
 * The user's most recent completed purchase of this specific model, or null.
 * Throws if the database query fails, so callers can fail closed.
 */
export async function getCompletedModelPurchase(
	userId: string,
	modelId: string
): Promise<{ id: string } | null> {
	const { data: purchase, error } = await supabaseAdmin
		.from('payments')
		.select('id')
		.eq('user_id', userId)
		.eq('model_id', modelId)
		.eq('payment_type', 'model')
		.eq('status', 'completed')
		.order('created_at', { ascending: false })
		.limit(1)
		.single();

	// PGRST116 = no rows returned by .single()
	if (error && error.code !== 'PGRST116') {
		throw new Error(`Failed to check purchase status: ${error.message}`);
	}

	return purchase ? { id: purchase.id } : null;
}

/**
 * Whether the user has a completed purchase of this specific model.
 * Throws if the database query fails, so callers can fail closed.
 */
export async function hasCompletedModelPurchase(userId: string, modelId: string): Promise<boolean> {
	return (await getCompletedModelPurchase(userId, modelId)) !== null;
}
