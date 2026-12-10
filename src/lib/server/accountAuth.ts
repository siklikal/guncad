import { createHmac, createHash, randomBytes } from 'crypto';
import { env } from '$env/dynamic/private';
import { createClient } from '@supabase/supabase-js';
import { PUBLIC_SUPABASE_URL } from '$env/static/public';
import { SUPABASE_SERVICE_ROLE_KEY } from '$env/static/private';
import { isValidAccountNumber, normalizeAccountNumber } from '$lib/utils/accountNumber';

export const SESSION_COOKIE_NAME = 'guncad_session';
const SESSION_TTL_DAYS = 30;

function getPepper(): string {
	if (!env.ACCOUNT_NUMBER_PEPPER) {
		throw new Error('Missing ACCOUNT_NUMBER_PEPPER');
	}
	return env.ACCOUNT_NUMBER_PEPPER;
}

export function buildLookupToken(accountNumber: string): string {
	const normalized = normalizeAccountNumber(accountNumber);
	return createHmac('sha256', getPepper()).update(normalized).digest('hex');
}

export function generateOpaqueSessionToken(): string {
	return randomBytes(48).toString('base64url');
}

export function hashSessionToken(token: string): string {
	return createHash('sha256').update(token).digest('hex');
}

export function getSessionExpiryDate(): Date {
	const out = new Date();
	out.setDate(out.getDate() + SESSION_TTL_DAYS);
	return out;
}

export type AccountLookupResult =
	| { ok: true; userId: string }
	| { ok: false; reason: 'invalid_format' | 'not_found' | 'inactive'; status?: string };

/**
 * Resolve an account number to an active user ID, server-side.
 * Same lookup as login: HMAC lookup token → account_identities → active user_profiles row.
 */
export async function findActiveAccount(accountNumber: string): Promise<AccountLookupResult> {
	const normalized = normalizeAccountNumber(accountNumber || '');
	if (!isValidAccountNumber(normalized)) {
		return { ok: false, reason: 'invalid_format' };
	}

	const supabase = createClient(PUBLIC_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY);

	const { data: identity, error } = await supabase
		.from('account_identities')
		.select('user_id')
		.eq('lookup_token', buildLookupToken(normalized))
		.single();

	if (error || !identity) {
		return { ok: false, reason: 'not_found' };
	}

	const { data: profile } = await supabase
		.from('user_profiles')
		.select('status')
		.eq('id', identity.user_id)
		.single();

	if (!profile || profile.status !== 'active') {
		return { ok: false, reason: 'inactive', status: profile?.status || 'unknown' };
	}

	return { ok: true, userId: identity.user_id };
}
