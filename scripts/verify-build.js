#!/usr/bin/env node
/**
 * Fails if development-only code made it into the production build output.
 *
 * The dev mock download source (src/lib/server/dev/mockDownload.ts) must be
 * removed from production builds; see that file for how. Run after `npm run build`.
 */
import { readdirSync, readFileSync, statSync, existsSync } from 'fs';
import { join } from 'path';

const BUILD_DIR = 'build';
// Strings that survive tree-shaking and minification (property names and string
// literals), plus the mock module's own chunk name.
const FORBIDDEN = [
	'MOCK_LBRY_DOWNLOADS', // the env flag that enables the mock
	'Mock LBRY downloads are only available in development', // the mock's guard message
	'createMockDownloadResponse'
];
const FORBIDDEN_FILE = /mockDownload/i;

if (!existsSync(BUILD_DIR)) {
	console.error(`verify-build: ${BUILD_DIR}/ not found. Run npm run build first.`);
	process.exit(1);
}

function* walk(dir) {
	for (const entry of readdirSync(dir)) {
		const path = join(dir, entry);
		if (statSync(path).isDirectory()) yield* walk(path);
		else if (/\.(m?js|cjs|json|map)$/.test(entry)) yield path;
	}
}

const hits = [];
let scanned = 0;
for (const file of walk(BUILD_DIR)) {
	scanned++;
	if (FORBIDDEN_FILE.test(file)) hits.push(`${file}: dev mock module emitted`);
	const text = readFileSync(file, 'utf8');
	for (const needle of FORBIDDEN) {
		if (text.includes(needle)) hits.push(`${file}: contains "${needle}"`);
	}
}

if (hits.length) {
	console.error('verify-build: development-only code found in production build:');
	for (const hit of hits) console.error(`  ${hit}`);
	process.exit(1);
}

console.log(`verify-build: OK, no dev-only code in ${scanned} files under ${BUILD_DIR}/`);
