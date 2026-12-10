import type { PageLoad } from './$types';

export const load: PageLoad = async () => {
	// Return immediately - all data fetching happens in onMount
	return {};
};
