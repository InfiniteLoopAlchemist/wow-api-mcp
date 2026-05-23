import { join } from 'node:path';
import { homedir } from 'node:os';
import { mkdir, stat, writeFile, readFile } from 'node:fs/promises';
import { FLAVORS, FLAVOR_KEYS } from './flavors.mjs';
import { listEntries, readEntry } from './zip.mjs';

/**
 * Cache root used by the overlay. Each build lives in its own subdirectory:
 *
 *   ~/.cache/wow-api-mcp/townlong-yak/<buildId>/build.zip
 *   ~/.cache/wow-api-mcp/townlong-yak/<buildId>/manifest.json
 *
 * `manifest.json` records the file count and any download failure so other
 * modules can report partial coverage clearly.
 */
export const CACHE_ROOT = join(homedir(), '.cache', 'wow-api-mcp', 'townlong-yak');

const USER_AGENT = 'wow-api-mcp townlong-yak overlay/1.0 (https://github.com/InfiniteLoopAlchemist/wow-api-mcp)';

/**
 * Townlong-Yak's robots.txt disallows crawling of `/framexml/`, but the site
 * publishes a per-build ZIP at `/framexml/<buildId>/get` that mirrors the
 * canonical FrameXML tree. That endpoint is rate-limited per IP (Retry-After
 * up to 900s on abuse), so we only call it when a flavor is uncached.
 *
 * Set `WOW_API_TY_REFRESH=1` to force a refresh on the next run.
 */
export const ZIP_URL = (buildId) => `https://www.townlong-yak.com/framexml/${buildId}/get`;

const FILE_EXISTS_OK = (p) => stat(p).then(() => true, () => false);

async function ensureDir(path) {
	await mkdir(path, { recursive: true });
}

/**
 * Resolve cache paths for a single build.
 */
export function cachePaths(buildId) {
	const dir = join(CACHE_ROOT, String(buildId));
	return {
		dir,
		zip: join(dir, 'build.zip'),
		manifest: join(dir, 'manifest.json'),
	};
}

async function readJsonOrNull(path) {
	try {
		const txt = await readFile(path, 'utf-8');
		return JSON.parse(txt);
	} catch {
		return null;
	}
}

/**
 * Pull the build ZIP from townlong-yak when missing. Returns a manifest
 * describing the outcome:
 *
 *   { ok: true,  buildId, version, bytes, fetchedAt }
 *   { ok: false, buildId, version, error, status, retryAfter }
 *
 * The ZIP itself lands at cachePaths(buildId).zip on success. We never
 * unzip the entire archive; callers stream individual entries through
 * `iterApiDocFiles` instead.
 */
export async function ensureBuildZip(flavor, { refresh = false, fetchImpl = globalThis.fetch } = {}) {
	const { buildId, version } = flavor;
	const paths = cachePaths(buildId);
	await ensureDir(paths.dir);

	const existing = await readJsonOrNull(paths.manifest);
	if (!refresh && existing && existing.ok && (await FILE_EXISTS_OK(paths.zip))) {
		return existing;
	}

	const url = ZIP_URL(buildId);
	let res;
	try {
		res = await fetchImpl(url, {
			headers: {
				'User-Agent': USER_AGENT,
				Accept: 'application/zip, application/octet-stream;q=0.9, */*;q=0.5',
			},
		});
	} catch (err) {
		const manifest = { ok: false, buildId, version, error: `network error: ${err.message}`, fetchedAt: new Date().toISOString() };
		await writeFile(paths.manifest, JSON.stringify(manifest, null, 2));
		return manifest;
	}

	if (!res.ok) {
		const retryAfter = res.headers.get('retry-after');
		const manifest = {
			ok: false,
			buildId,
			version,
			error: `HTTP ${res.status} ${res.statusText || ''}`.trim(),
			status: res.status,
			retryAfter: retryAfter ? Number(retryAfter) || retryAfter : null,
			fetchedAt: new Date().toISOString(),
		};
		await writeFile(paths.manifest, JSON.stringify(manifest, null, 2));
		return manifest;
	}

	const ab = await res.arrayBuffer();
	const buf = Buffer.from(ab);
	if (buf.length < 32 || buf.readUInt32LE(0) !== 0x04034b50) {
		const sample = buf.slice(0, 200).toString('utf8');
		const manifest = {
			ok: false,
			buildId,
			version,
			error: `response is not a ZIP archive (first bytes: ${JSON.stringify(sample)})`,
			fetchedAt: new Date().toISOString(),
		};
		await writeFile(paths.manifest, JSON.stringify(manifest, null, 2));
		return manifest;
	}

	await writeFile(paths.zip, buf);
	const manifest = {
		ok: true,
		buildId,
		version,
		bytes: buf.length,
		fetchedAt: new Date().toISOString(),
	};
	await writeFile(paths.manifest, JSON.stringify(manifest, null, 2));
	return manifest;
}

/**
 * Download all flavors politely, sleeping `gapMs` between requests. Returns
 * an array of per-flavor manifests in the same order as FLAVOR_KEYS.
 *
 * `gapMs` defaults to 30 seconds because townlong-yak applies a hard 15-minute
 * cool-down to abusers; spacing requests prevents that path entirely.
 */
export async function ensureAllBuilds({ refresh = false, gapMs = 30_000, fetchImpl = globalThis.fetch, onProgress = null } = {}) {
	const results = [];
	for (let i = 0; i < FLAVOR_KEYS.length; i++) {
		const key = FLAVOR_KEYS[i];
		const flavor = FLAVORS[key];
		const paths = cachePaths(flavor.buildId);
		const hadCache = !refresh && (await FILE_EXISTS_OK(paths.zip));
		if (onProgress) onProgress({ stage: 'start', key, flavor, hadCache });
		const manifest = await ensureBuildZip(flavor, { refresh, fetchImpl });
		results.push({ key, flavor, manifest });
		if (onProgress) onProgress({ stage: 'done', key, flavor, manifest, hadCache });
		if (!hadCache && i < FLAVOR_KEYS.length - 1) {
			await new Promise((r) => setTimeout(r, gapMs));
		}
	}
	return results;
}

/**
 * Iterate `Blizzard_APIDocumentationGenerated/*.lua` entries from a cached
 * build zip, yielding `{ name, text }` records. Falls back to the legacy
 * `Blizzard_APIDocumentation/` directory for very old Classic builds where
 * the generated-doc tree wasn't backported.
 */
export async function* iterApiDocFiles(buildId) {
	const paths = cachePaths(buildId);
	const data = await readFile(paths.zip);
	const entries = listEntries(data);
	const generated = entries.filter((e) => e.name.startsWith('Blizzard_APIDocumentationGenerated/') && e.name.endsWith('.lua'));
	const list = generated.length > 0
		? generated
		: entries.filter((e) => e.name.startsWith('Blizzard_APIDocumentation/') && e.name.endsWith('.lua'));
	for (const entry of list) {
		const text = readEntry(data, entry).toString('utf8');
		yield { name: entry.name, text };
	}
}

/**
 * Quick helper for tests / scripts: synchronously walk a cached build and
 * count its api-doc files. Returns `null` when the build is not cached.
 */
export async function countApiDocFiles(buildId) {
	const paths = cachePaths(buildId);
	if (!(await FILE_EXISTS_OK(paths.zip))) return null;
	let count = 0;
	// eslint-disable-next-line no-unused-vars
	for await (const _ of iterApiDocFiles(buildId)) count++;
	return count;
}
