import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { FrameXmlStore } from '../src/framexml-store.mjs';

function makeFixture(layout) {
	const root = mkdtempSync(join(tmpdir(), 'framexml-test-'));
	for (const [relPath, contents] of Object.entries(layout)) {
		const full = join(root, relPath);
		mkdirSync(join(full, '..'), { recursive: true });
		writeFileSync(full, contents, 'utf-8');
	}
	return root;
}

function withEnv(value, fn) {
	const prev = process.env.WOW_UI_SOURCE_PATH;
	if (value === undefined) delete process.env.WOW_UI_SOURCE_PATH;
	else process.env.WOW_UI_SOURCE_PATH = value;
	try {
		return fn();
	} finally {
		if (prev === undefined) delete process.env.WOW_UI_SOURCE_PATH;
		else process.env.WOW_UI_SOURCE_PATH = prev;
	}
}

test('reports unavailable when WOW_UI_SOURCE_PATH is unset', () => {
	withEnv(undefined, () => {
		const store = new FrameXmlStore();
		assert.equal(store.isAvailable(), false);
		assert.deepEqual(store.listVersions(), []);
		assert.deepEqual(store.search('anything'), { available: false, results: [] });
	});
});

test('single checkout: finds a substring match with file and line', () => {
	const root = makeFixture({
		'Interface/AddOns/Blizzard_UIPanelTemplates/UIPanelTemplates.lua':
			'local FOO = 1\nfunction UIPanelButton_OnClick(self)\n\treturn true\nend\n',
		'Interface/SharedXML/Shared.xml': '<Ui>\n\t<Button name="UIPanelButtonTemplate"/>\n</Ui>\n',
	});
	try {
		withEnv(root, () => {
			const store = new FrameXmlStore();
			assert.equal(store.isAvailable(), true);
			const out = store.search('UIPanelButton_OnClick');
			assert.equal(out.available, true);
			assert.equal(out.results.length, 1);
			const hit = out.results[0];
			assert.equal(hit.file, 'Interface/AddOns/Blizzard_UIPanelTemplates/UIPanelTemplates.lua');
			assert.equal(hit.line, 2);
			assert.match(hit.text, /UIPanelButton_OnClick/);
		});
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test('searches both .lua and .xml, ignores unrelated extensions', () => {
	const root = makeFixture({
		'Interface/A.lua': 'WIDGETMARK lua\n',
		'Interface/B.xml': 'WIDGETMARK xml\n',
		'Interface/C.txt': 'WIDGETMARK txt\n',
		'Interface/D.toc': 'WIDGETMARK toc\n',
	});
	try {
		withEnv(root, () => {
			const store = new FrameXmlStore();
			const files = store.search('WIDGETMARK').results.map((r) => r.file).sort();
			assert.deepEqual(files, ['Interface/A.lua', 'Interface/B.xml', 'Interface/D.toc']);
		});
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test('case-insensitive by default, case-sensitive on request', () => {
	const root = makeFixture({ 'Interface/A.lua': 'GetSpellInfo()\n' });
	try {
		withEnv(root, () => {
			const store = new FrameXmlStore();
			assert.equal(store.search('getspellinfo').results.length, 1);
			assert.equal(store.search('getspellinfo', { ignoreCase: false }).results.length, 0);
			assert.equal(store.search('GetSpellInfo', { ignoreCase: false }).results.length, 1);
		});
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test('literal query escapes regex metacharacters; regex mode honors them', () => {
	const root = makeFixture({ 'Interface/A.lua': 'C_Item.GetItemInfo(id)\nGetItemInfoXYZ()\n' });
	try {
		withEnv(root, () => {
			const store = new FrameXmlStore();
			// literal: the dot is a literal dot, matches only the namespaced call
			const literal = store.search('C_Item.GetItemInfo');
			assert.equal(literal.results.length, 1);
			assert.equal(literal.results[0].line, 1);
			// regex: anchored pattern
			const rx = store.search('^GetItemInfo', { regex: true });
			assert.equal(rx.results.length, 1);
			assert.equal(rx.results[0].line, 2);
		});
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test('maxResults caps the number of returned hits', () => {
	const lines = Array.from({ length: 20 }, (_, i) => `match line ${i}`).join('\n');
	const root = makeFixture({ 'Interface/A.lua': lines });
	try {
		withEnv(root, () => {
			const store = new FrameXmlStore();
			assert.equal(store.search('match', { maxResults: 5 }).results.length, 5);
		});
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test('multi-version: parent of checkouts tags hits by version and filters', () => {
	const root = makeFixture({
		'retail/Interface/A.lua': 'SharedHelper()\nRetailOnly()\n',
		'classic/Interface/A.lua': 'SharedHelper()\nClassicOnly()\n',
	});
	try {
		withEnv(root, () => {
			const store = new FrameXmlStore();
			assert.deepEqual(store.listVersions().sort(), ['classic', 'retail']);

			const shared = store.search('SharedHelper');
			assert.deepEqual([...new Set(shared.results.map((r) => r.version))].sort(), ['classic', 'retail']);

			const onlyRetail = store.search('SharedHelper', { version: 'retail' });
			assert.deepEqual([...new Set(onlyRetail.results.map((r) => r.version))], ['retail']);

			assert.equal(store.search('RetailOnly', { version: 'classic' }).results.length, 0);
			assert.equal(store.search('RetailOnly', { version: 'retail' }).results.length, 1);
		});
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test('fileGlob narrows results to matching paths', () => {
	const root = makeFixture({
		'Interface/A.lua': 'GLOBMARK\n',
		'Interface/B.xml': 'GLOBMARK\n',
	});
	try {
		withEnv(root, () => {
			const store = new FrameXmlStore();
			const out = store.search('GLOBMARK', { fileGlob: '*.xml' });
			assert.equal(out.results.length, 1);
			assert.equal(out.results[0].file, 'Interface/B.xml');
		});
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});
