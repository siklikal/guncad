// web-haptics 0.0.6 points its "./svelte" export at dist/svelte/index.d.ts, but that file is not
// shipped. Declare the Svelte entry here, reusing the types the package root does ship.
declare module 'web-haptics/svelte' {
	import type { HapticInput, TriggerOptions, WebHapticsOptions } from 'web-haptics';

	export function createWebHaptics(options?: WebHapticsOptions): {
		trigger: (input?: HapticInput, options?: TriggerOptions) => Promise<void>;
		cancel: () => void;
		destroy: () => void;
		setDebug: (debug: boolean) => void;
		isSupported: boolean;
	};
}
