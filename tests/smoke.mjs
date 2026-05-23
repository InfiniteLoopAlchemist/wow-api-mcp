#!/usr/bin/env node
/**
 * Smoke test for the Townlong-Yak overlay.
 *
 * Loads the merged data store (ketho.wow-api + townlong-yak per-flavor
 * snapshots) and asserts a handful of properties we expect to hold across
 * the live flavors. Exits 0 on success, 1 on any failed assertion.
 *
 * Run: `node tests/smoke.mjs`
 */
import { DataStore } from '../src/data-store.mjs';
import { FLAVOR_KEYS } from '../src/townlong-yak/flavors.mjs';

const failures = [];

function assert(condition, message) {
	if (condition) {
		console.log(`  ok  ${message}`);
	} else {
		console.log(`  FAIL ${message}`);
		failures.push(message);
	}
}

function describeRecord(record) {
	if (!record) return '(not present)';
	const params = record.params.map((p) => `${p.name}${p.optional ? '?' : ''}:${p.type}`).join(', ');
	const returns = record.returns.map((r) => `${r.name || ''}:${r.type}`).join(', ');
	return `${record.fullName}(${params}) -> ${returns || 'void'}  [flavor=${record.flavorKey} v=${record.flavorVersion}]`;
}

async function main() {
	console.log('Loading data store...');
	const store = new DataStore();
	store.load();
	await store.loadTownlongYak();
	const stats = store.getStats();
	console.log(`  ketho extension version: ${stats.extensionVersion}`);
	console.log(`  base functions: ${stats.totalFunctions}`);

	const flavorMeta = store.listFlavorMeta();
	console.log('\nFlavor snapshots:');
	for (const row of flavorMeta) {
		console.log(`  ${row.key.padEnd(8)} ${row.version.padEnd(14)} ${row.ok ? 'OK' : 'FAIL'} files=${row.fileCount} functions=${row.functions} events=${row.events} tables=${row.tables}${row.error ? `  error=${row.error}` : ''}`);
	}

	console.log('\nAssertions:');

	assert(flavorMeta.length === 6, `listFlavorMeta() returns 6 entries (got ${flavorMeta.length})`);
	const keys = flavorMeta.map((f) => f.key).sort();
	const expected = [...FLAVOR_KEYS].sort();
	assert(JSON.stringify(keys) === JSON.stringify(expected), `flavor keys match canonical set (${expected.join(',')})`);

	const okFlavors = flavorMeta.filter((f) => f.ok);
	assert(okFlavors.length >= 1, `at least one flavor loaded successfully (got ${okFlavors.length}: ${okFlavors.map((f) => f.key).join(',')})`);

	const retailRecord = store.lookupApiInFlavor('GetItemInfoInstant', 'retail');
	const retailMeta = flavorMeta.find((f) => f.key === 'retail');
	if (retailMeta && retailMeta.ok) {
		assert(retailRecord !== null, `retail flavor exposes GetItemInfoInstant`);
		if (retailRecord) {
			console.log(`    retail: ${describeRecord(retailRecord)}`);
			assert(retailRecord.fullName === 'C_Item.GetItemInfoInstant', `retail GetItemInfoInstant fullName == C_Item.GetItemInfoInstant`);
			assert(retailRecord.returns.length > 0, `retail GetItemInfoInstant has documented returns`);
		}
	} else {
		console.log(`    (retail snapshot unavailable, skipping retail GetItemInfoInstant assertion)`);
	}

	const mistsRecord = store.lookupApiInFlavor('GetItemInfoInstant', 'mists');
	const mistsMeta = flavorMeta.find((f) => f.key === 'mists');
	if (mistsMeta && mistsMeta.ok) {
		assert(mistsRecord !== null, `mists flavor exposes GetItemInfoInstant`);
		if (mistsRecord) {
			console.log(`    mists:  ${describeRecord(mistsRecord)}`);
		}
	} else {
		console.log(`    (mists snapshot unavailable, skipping mists GetItemInfoInstant assertion)`);
	}

	if (mistsMeta && mistsMeta.ok) {
		const ej = store.lookupApiInFlavor('EJ_GetCreatureInfo', 'mists');
		if (ej) {
			console.log(`    mists EJ_GetCreatureInfo: ${describeRecord(ej)}`);
			assert(ej.returns.length >= 1, `mists EJ_GetCreatureInfo has documented returns`);
		} else {
			console.log(`    (mists Blizzard_APIDocumentationGenerated does not expose EJ_GetCreatureInfo; treating as soft-skip)`);
		}
	}

	const compare = store.compareFlavors('C_Item.GetItemInfoInstant');
	assert(compare.length === 6, `compareFlavors returns one row per flavor (got ${compare.length})`);
	const flavorsWithRecord = compare.filter((c) => c.record).map((c) => c.flavorKey);
	console.log(`    compareFlavors hits: ${flavorsWithRecord.join(', ') || '(none)'}`);
	assert(flavorsWithRecord.length >= 1, `compareFlavors finds C_Item.GetItemInfoInstant in at least one flavor`);

	if (failures.length > 0) {
		console.error(`\n${failures.length} assertion(s) failed:`);
		for (const f of failures) console.error(`  - ${f}`);
		process.exit(1);
	}
	console.log('\nSmoke test passed.');
	process.exit(0);
}

main().catch((err) => {
	console.error('Smoke test crashed:', err);
	process.exit(1);
});
