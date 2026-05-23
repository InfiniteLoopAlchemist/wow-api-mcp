import { FLAVORS, FLAVOR_KEYS } from './flavors.mjs';
import { cachePaths, iterApiDocFiles, ensureBuildZip } from './fetcher.mjs';
import { parseApiDocSource, normaliseApiDoc } from './parser.mjs';
import { readFile, stat } from 'node:fs/promises';

/**
 * In-memory shape produced by `buildOverlay`:
 *
 *   {
 *     flavors: {
 *       <key>: {
 *         meta: { ...descriptor, ok: bool, error?: string, fileCount: number, fetchedAt },
 *         functions: Map<fullName, FunctionRecord>,
 *         functionsByName: Map<shortName, FunctionRecord[]>,
 *         events: Map<EVENT_NAME, EventRecord>,
 *         tables: Map<TableName, TableRecord>,
 *       }
 *     },
 *     allFunctionNames: Set<string>,
 *     allEventNames:    Set<string>,
 *     allTableNames:    Set<string>,
 *   }
 */

async function loadFlavor(flavor) {
	const paths = cachePaths(flavor.buildId);
	let manifest = null;
	try {
		manifest = JSON.parse(await readFile(paths.manifest, 'utf-8'));
	} catch {
		manifest = null;
	}

	let zipExists = false;
	try {
		await stat(paths.zip);
		zipExists = true;
	} catch {
		zipExists = false;
	}

	const meta = {
		...flavor,
		ok: !!(manifest && manifest.ok && zipExists),
		fetchedAt: manifest?.fetchedAt || null,
		bytes: manifest?.bytes || null,
		error: manifest && !manifest.ok ? manifest.error : null,
		status: manifest?.status || null,
		retryAfter: manifest?.retryAfter || null,
		fileCount: 0,
	};

	const functions = new Map();
	const functionsByName = new Map();
	const events = new Map();
	const tables = new Map();

	if (!meta.ok) {
		return { meta, functions, functionsByName, events, tables };
	}

	for await (const { name, text } of iterApiDocFiles(flavor.buildId)) {
		const parsed = parseApiDocSource(text);
		if (!parsed || parsed.__parseError) continue;
		const doc = normaliseApiDoc(parsed, name);
		meta.fileCount++;

		for (const fn of doc.functions) {
			const record = {
				name: fn.name,
				fullName: fn.fullName,
				namespace: fn.namespace,
				params: fn.params,
				returns: fn.returns,
				mayReturnNothing: fn.mayReturnNothing,
				hasRestrictions: fn.hasRestrictions,
				description: fn.description,
				sourceFile: doc.sourceFile,
				flavorKey: flavor.key,
				flavorVersion: flavor.version,
				system: doc.systemName,
				systemType: doc.systemType,
			};
			functions.set(record.fullName, record);
			const bucket = functionsByName.get(record.name) || [];
			bucket.push(record);
			functionsByName.set(record.name, bucket);
		}

		for (const ev of doc.events) {
			const record = {
				name: ev.name,
				literalName: ev.literalName,
				displayName: ev.displayName,
				type: ev.type,
				payload: ev.payload,
				description: ev.description,
				sourceFile: doc.sourceFile,
				flavorKey: flavor.key,
				flavorVersion: flavor.version,
			};
			events.set(record.name, record);
		}

		for (const tb of doc.tables) {
			const record = {
				name: tb.name,
				type: tb.type,
				fields: tb.fields,
				values: tb.values,
				description: tb.description,
				sourceFile: doc.sourceFile,
				flavorKey: flavor.key,
				flavorVersion: flavor.version,
			};
			tables.set(record.name, record);
		}
	}

	return { meta, functions, functionsByName, events, tables };
}

/**
 * Build the in-memory overlay across every flavor. Missing flavors are
 * preserved with `meta.ok = false` so the MCP can surface partial coverage
 * to callers.
 */
export async function buildOverlay() {
	const overlay = {
		flavors: {},
		allFunctionNames: new Set(),
		allEventNames: new Set(),
		allTableNames: new Set(),
	};

	for (const key of FLAVOR_KEYS) {
		const flavor = FLAVORS[key];
		const loaded = await loadFlavor(flavor);
		overlay.flavors[key] = loaded;
		for (const fullName of loaded.functions.keys()) overlay.allFunctionNames.add(fullName);
		for (const eventName of loaded.events.keys()) overlay.allEventNames.add(eventName);
		for (const tableName of loaded.tables.keys()) overlay.allTableNames.add(tableName);
	}

	return overlay;
}

/**
 * Build the overlay AND attempt to fetch any missing flavor zips first.
 * The `fetch` callback is exposed so callers can supply a polite throttled
 * downloader (e.g. with progress reporting).
 */
export async function buildOverlayWithFetch({ refresh = false, gapMs = 30_000, onProgress = null } = {}) {
	for (let i = 0; i < FLAVOR_KEYS.length; i++) {
		const flavor = FLAVORS[FLAVOR_KEYS[i]];
		const paths = cachePaths(flavor.buildId);
		let hadCache = false;
		try { await stat(paths.zip); hadCache = !refresh; } catch { hadCache = false; }
		if (onProgress) onProgress({ stage: 'start', flavor, hadCache });
		const manifest = await ensureBuildZip(flavor, { refresh });
		if (onProgress) onProgress({ stage: 'done', flavor, manifest });
		if (!hadCache && i < FLAVOR_KEYS.length - 1) {
			await new Promise((r) => setTimeout(r, gapMs));
		}
	}
	return buildOverlay();
}

/**
 * Format a flavor function record for display in MCP tool output.
 */
export function formatOverlayFunction(record) {
	const lines = [];
	lines.push(`${record.fullName}  (townlong-yak: ${record.flavorVersion})`);
	if (record.description) lines.push(`  Description: ${record.description}`);
	if (record.system) lines.push(`  System: ${record.system}`);
	if (record.mayReturnNothing) lines.push('  May return nothing.');
	if (record.hasRestrictions) lines.push('  Has restrictions (taint sensitive).');
	if (record.params.length > 0) {
		lines.push('  Parameters:');
		for (const p of record.params) {
			const opt = p.optional ? '?' : '';
			const def = p.default !== null ? ` = ${JSON.stringify(p.default)}` : '';
			const desc = p.description ? ` -- ${p.description}` : '';
			lines.push(`    ${p.name}${opt}: ${p.type}${def}${desc}`);
		}
	}
	if (record.returns.length > 0) {
		lines.push('  Returns:');
		for (const r of record.returns) {
			const opt = r.optional ? '?' : '';
			const desc = r.description ? ` -- ${r.description}` : '';
			lines.push(`    ${r.name || ''}${opt}: ${r.type}${desc}`);
		}
	}
	return lines.join('\n');
}

/**
 * Format a flavor event record for display in MCP tool output.
 */
export function formatOverlayEvent(record) {
	const lines = [];
	lines.push(`${record.name}  (townlong-yak: ${record.flavorVersion})`);
	if (record.displayName && record.displayName !== record.name) lines.push(`  Documented name: ${record.displayName}`);
	if (record.description) lines.push(`  Description: ${record.description}`);
	if (record.payload && record.payload.length > 0) {
		lines.push('  Payload:');
		for (const p of record.payload) {
			const desc = p.description ? ` -- ${p.description}` : '';
			lines.push(`    ${p.name || ''}: ${p.type}${desc}`);
		}
	}
	return lines.join('\n');
}

/**
 * Format a flavor table/structure/enum record for display.
 */
export function formatOverlayTable(record) {
	const lines = [];
	lines.push(`${record.name}  (${record.type || 'Table'}; townlong-yak: ${record.flavorVersion})`);
	if (record.description) lines.push(`  Description: ${record.description}`);
	if (record.values && record.values.length > 0) {
		lines.push('  Values:');
		for (const v of record.values) {
			lines.push(`    ${v.name} = ${v.value}`);
		}
	}
	if (record.fields && record.fields.length > 0) {
		lines.push('  Fields:');
		for (const f of record.fields) {
			const opt = f.optional ? '?' : '';
			const desc = f.description ? ` -- ${f.description}` : '';
			lines.push(`    ${f.name}${opt}: ${f.type}${desc}`);
		}
	}
	return lines.join('\n');
}
