#!/usr/bin/env node
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { DataStore } from './data-store.mjs';
import { formatOverlayFunction, formatOverlayEvent, formatOverlayTable } from './townlong-yak/overlay.mjs';
import { FLAVOR_KEYS } from './townlong-yak/flavors.mjs';

// ---- Initialize data store ----
const store = new DataStore();
store.load();
await store.loadTownlongYak();
const stats = store.getStats();

const FLAVOR_DESCRIPTION =
	'Optional Townlong-Yak flavor key. One of: ' +
	FLAVOR_KEYS.join(', ') +
	'. When set, results are scoped to that flavor\'s Blizzard_APIDocumentationGenerated snapshot; otherwise the merged ketho.wow-api index is used.';

// ---- Format helpers ----

function formatFunction(func) {
	const lines = [];

	if (func.deprecated) {
		lines.push(`[DEPRECATED] ${func.fullName}`);
		if (func.replacedBy) {
			lines.push(`  Replaced by: ${func.replacedBy}`);
			if (func.replacedByUrl) lines.push(`  Replacement docs: ${func.replacedByUrl}`);
		}
		if (func.deprecatedInPatch) {
			lines.push(`  Deprecated in patch: ${func.deprecatedInPatch}`);
		}
	} else {
		lines.push(func.fullName);
	}

	if (func.description) lines.push(`  Description: ${func.description}`);
	if (func.wikiUrl) lines.push(`  Wiki: ${func.wikiUrl}`);
	if (func.gameVersions && func.gameVersions.length > 0) {
		lines.push(`  Game versions: ${func.gameVersions.join(', ')}`);
	}
	if (func.flavors && func.flavors.length > 0) {
		lines.push(`  Townlong-Yak flavors: ${func.flavors.join(', ')}`);
	}

	if (func.params.length > 0) {
		lines.push('  Parameters:');
		for (const p of func.params) {
			const opt = p.optional ? '?' : '';
			const desc = p.description ? ` -- ${p.description}` : '';
			lines.push(`    ${p.name}${opt}: ${p.type}${desc}`);
		}
	}

	if (func.returns.length > 0) {
		lines.push('  Returns:');
		for (const r of func.returns) {
			const name = r.name ? `${r.name}: ` : '';
			const desc = r.description ? ` -- ${r.description}` : '';
			lines.push(`    ${name}${r.type}${desc}`);
		}
	}

	return lines.join('\n');
}

function formatFunctionCompact(func) {
	const dep = func.deprecated ? '[DEPRECATED] ' : '';
	const replacement = func.replacedBy ? ` -> ${func.replacedBy}` : '';
	const params = func.params.map((p) => `${p.name}${p.optional ? '?' : ''}: ${p.type}`).join(', ');
	const returns = func.returns.map((r) => r.type).join(', ');
	const retStr = returns ? ` -> ${returns}` : '';
	return `${dep}${func.fullName}(${params})${retStr}${replacement}`;
}

// ---- MCP Server ----

const tyOk = stats.townlongYak ? Object.values(stats.townlongYak).filter((v) => v.ok).length : 0;
const tyTotal = stats.townlongYak ? Object.keys(stats.townlongYak).length : 0;
const tySummary = tyTotal > 0 ? `, ${tyOk}/${tyTotal} townlong-yak flavors loaded` : '';

const server = new McpServer({
	name: 'wow-api',
	version: '1.0.0',
	description: `WoW API reference server (${stats.totalFunctions} functions, ${stats.deprecatedFunctions} deprecated, ${stats.namespaces} namespaces, ${stats.enums} enums, ${stats.events} events${tySummary})`,
});

// Tool: lookup_api
server.tool(
	'lookup_api',
	'Look up a WoW API function by name (exact or partial match). Returns full signature, params, returns, deprecation status, replacement, wiki link, game versions. Optionally scope to a single Townlong-Yak flavor snapshot.',
	{
		name: z.string().describe('Function name to look up (e.g. "IsSpellKnown", "C_SpellBook.IsSpellKnown")'),
		flavor: z.string().optional().describe(FLAVOR_DESCRIPTION),
	},
	async ({ name, flavor }) => {
		if (flavor) {
			const flavorMeta = store.resolveFlavorKey(flavor);
			if (!flavorMeta) {
				return { content: [{ type: 'text', text: `Unknown flavor "${flavor}". Known keys: ${FLAVOR_KEYS.join(', ')}.` }] };
			}
			const tyRecord = store.lookupApiInFlavor(name, flavorMeta.key);
			if (tyRecord) {
				return {
					content: [
						{
							type: 'text',
							text: `${formatOverlayFunction(tyRecord)}\n  Flavor: ${flavorMeta.label} (${flavorMeta.version})`,
						},
					],
				};
			}
			const fallback = store.lookupApi(name);
			if (fallback.length === 0) {
				return { content: [{ type: 'text', text: `No API function found matching "${name}" in flavor "${flavor}" or the merged ketho index.` }] };
			}
			const text = [
				`No Townlong-Yak record for "${name}" in flavor "${flavor}"; falling back to merged ketho.wow-api data.`,
				...fallback.map(formatFunction),
			].join('\n\n---\n\n');
			return { content: [{ type: 'text', text }] };
		}

		const results = store.lookupApi(name);
		if (results.length === 0) {
			return { content: [{ type: 'text', text: `No API function found matching "${name}".` }] };
		}

		const text = results.map(formatFunction).join('\n\n---\n\n');
		return { content: [{ type: 'text', text }] };
	}
);

// Tool: search_api
server.tool(
	'search_api',
	'Search WoW API functions by keyword. Searches function names and descriptions. Returns up to 50 results. Optionally scope to a single Townlong-Yak flavor snapshot.',
	{
		query: z.string().describe('Search query (e.g. "spell", "unit frame", "achievement")'),
		flavor: z.string().optional().describe(FLAVOR_DESCRIPTION),
	},
	async ({ query, flavor }) => {
		if (flavor) {
			const flavorMeta = store.resolveFlavorKey(flavor);
			if (!flavorMeta) {
				return { content: [{ type: 'text', text: `Unknown flavor "${flavor}". Known keys: ${FLAVOR_KEYS.join(', ')}.` }] };
			}
			const records = store.searchApiInFlavor(query, flavorMeta.key);
			if (records.length === 0) {
				return { content: [{ type: 'text', text: `No Townlong-Yak records matched "${query}" in flavor "${flavor}".` }] };
			}
			const text = [
				`Found ${records.length} result(s) for "${query}" in ${flavorMeta.label} (${flavorMeta.version}):\n`,
				...records.map((r) => {
					const params = r.params.map((p) => `${p.name}${p.optional ? '?' : ''}: ${p.type}`).join(', ');
					const returns = r.returns.map((rt) => `${rt.name || ''}:${rt.type}`).join(', ');
					return `${r.fullName}(${params}) -> ${returns || 'void'}`;
				}),
			].join('\n');
			return { content: [{ type: 'text', text }] };
		}

		const results = store.searchApi(query);
		if (results.length === 0) {
			return { content: [{ type: 'text', text: `No API functions found matching "${query}".` }] };
		}

		const text = [`Found ${results.length} result(s) for "${query}":\n`, ...results.map(formatFunctionCompact)].join('\n');
		return { content: [{ type: 'text', text }] };
	}
);

// Tool: list_deprecated
server.tool(
	'list_deprecated',
	'List all deprecated WoW API functions with their replacements. Optionally filter by namespace or function name.',
	{
		filter: z.string().optional().describe('Optional filter by namespace or function name (e.g. "Spell", "Item", "Guild")'),
	},
	async ({ filter }) => {
		const results = store.listDeprecated(filter);
		if (results.length === 0) {
			const filterMsg = filter ? ` matching "${filter}"` : '';
			return { content: [{ type: 'text', text: `No deprecated functions found${filterMsg}.` }] };
		}

		const lines = [`${results.length} deprecated function(s)${filter ? ` matching "${filter}"` : ''}:\n`];
		for (const func of results) {
			const replacement = func.replacedBy ? ` -> ${func.replacedBy}` : ' (no replacement listed)';
			const patch = func.deprecatedInPatch ? ` [patch ${func.deprecatedInPatch}]` : '';
			lines.push(`${func.fullName}${replacement}${patch}`);
		}

		return { content: [{ type: 'text', text: lines.join('\n') }] };
	}
);

// Tool: get_namespace
server.tool(
	'get_namespace',
	'Get all functions in a WoW API namespace (e.g. "C_SpellBook", "C_Item"). Pass "list" to see all available namespaces.',
	{
		name: z.string().describe('Namespace name (e.g. "C_SpellBook") or "list" to see all namespaces'),
	},
	async ({ name }) => {
		if (name.toLowerCase() === 'list') {
			const namespaces = store.listNamespaces();
			return { content: [{ type: 'text', text: `${namespaces.length} namespaces:\n\n${namespaces.join('\n')}` }] };
		}

		const functions = store.getNamespace(name);
		if (functions.length === 0) {
			return { content: [{ type: 'text', text: `No namespace found matching "${name}". Use name="list" to see all namespaces.` }] };
		}

		const text = [`Namespace: ${functions[0]?.namespace || name} (${functions.length} functions)\n`, ...functions.map(formatFunction)].join('\n\n');
		return { content: [{ type: 'text', text }] };
	}
);

// Tool: get_widget_methods
server.tool(
	'get_widget_methods',
	'Get all methods for a WoW UI widget class (e.g. "Frame", "Button", "ScriptRegion"). Pass "list" to see all widget types.',
	{
		widget_type: z.string().describe('Widget type name (e.g. "Frame", "Button") or "list" to see all widget types'),
	},
	async ({ widget_type }) => {
		if (widget_type.toLowerCase() === 'list') {
			const widgets = store.listWidgets();
			return { content: [{ type: 'text', text: `${widgets.length} widget types:\n\n${widgets.join('\n')}` }] };
		}

		const widget = store.getWidgetMethods(widget_type);
		if (!widget) {
			return { content: [{ type: 'text', text: `No widget type found matching "${widget_type}". Use widget_type="list" to see all types.` }] };
		}

		const lines = [];
		if (widget.classInfo) {
			lines.push(`Widget: ${widget.classInfo.name}`);
			if (widget.classInfo.inherits?.length > 0) {
				lines.push(`Inherits: ${widget.classInfo.inherits.join(', ')}`);
			}
			if (widget.classInfo.wikiUrl) {
				lines.push(`Wiki: ${widget.classInfo.wikiUrl}`);
			}
			if (widget.classInfo.fields?.length > 0) {
				lines.push('\nFields:');
				for (const f of widget.classInfo.fields) {
					lines.push(`  ${f.name}${f.optional ? '?' : ''}: ${f.type}${f.description ? ` -- ${f.description}` : ''}`);
				}
			}
		}

		if (widget.methods?.length > 0) {
			lines.push(`\nMethods (${widget.methods.length}):\n`);
			for (const m of widget.methods) {
				lines.push(formatFunction(m));
				lines.push('');
			}
		}

		return { content: [{ type: 'text', text: lines.join('\n') }] };
	}
);

// Tool: get_enum
server.tool(
	'get_enum',
	'Look up a WoW enum and its values (e.g. "Enum.SpellBookSpellBank"). Supports partial name matching. Optionally scope to a single Townlong-Yak flavor snapshot.',
	{
		name: z.string().describe('Enum name (e.g. "Enum.SpellBookSpellBank", "SpellBookSpellBank")'),
		flavor: z.string().optional().describe(FLAVOR_DESCRIPTION),
	},
	async ({ name, flavor }) => {
		if (flavor) {
			const flavorMeta = store.resolveFlavorKey(flavor);
			if (!flavorMeta) {
				return { content: [{ type: 'text', text: `Unknown flavor "${flavor}". Known keys: ${FLAVOR_KEYS.join(', ')}.` }] };
			}
			const tyResult = store.getEnumInFlavor(name, flavorMeta.key);
			if (!tyResult) {
				return { content: [{ type: 'text', text: `No Townlong-Yak enum/table matched "${name}" in flavor "${flavor}".` }] };
			}
			const recs = Array.isArray(tyResult) ? tyResult : [tyResult];
			const text = recs.map(formatOverlayTable).join('\n\n---\n\n');
			return { content: [{ type: 'text', text: `Flavor: ${flavorMeta.label} (${flavorMeta.version})\n\n${text}` }] };
		}
		const result = store.getEnum(name);
		if (!result) {
			// Try searching
			const searchResults = store.searchEnums(name);
			if (Object.keys(searchResults).length === 0) {
				return { content: [{ type: 'text', text: `No enum found matching "${name}".` }] };
			}

			const lines = [`Enums matching "${name}":\n`];
			for (const [enumName, values] of Object.entries(searchResults)) {
				lines.push(`${enumName}:`);
				for (const [key, val] of Object.entries(values)) {
					lines.push(`  ${key} = ${val}`);
				}
				lines.push('');
			}
			return { content: [{ type: 'text', text: lines.join('\n') }] };
		}

		// Direct match - could be { key: value } or { enumName: { key: value } }
		const lines = [];
		if (typeof Object.values(result)[0] === 'object') {
			// Multiple enums matched
			for (const [enumName, values] of Object.entries(result)) {
				lines.push(`${enumName}:`);
				for (const [key, val] of Object.entries(values)) {
					lines.push(`  ${key} = ${val}`);
				}
				lines.push('');
			}
		} else {
			lines.push(`${name}:`);
			for (const [key, val] of Object.entries(result)) {
				lines.push(`  ${key} = ${val}`);
			}
		}

		return { content: [{ type: 'text', text: lines.join('\n') }] };
	}
);

// Tool: get_event
server.tool(
	'get_event',
	'Look up a WoW frame event and its payload parameters (e.g. "PLAYER_LOGIN", "ADDON_LOADED"). Supports partial name matching. Optionally scope to a single Townlong-Yak flavor snapshot.',
	{
		name: z.string().describe('Event name (e.g. "PLAYER_LOGIN", "ADDON_LOADED", "SPELL")'),
		flavor: z.string().optional().describe(FLAVOR_DESCRIPTION),
	},
	async ({ name, flavor }) => {
		if (flavor) {
			const flavorMeta = store.resolveFlavorKey(flavor);
			if (!flavorMeta) {
				return { content: [{ type: 'text', text: `Unknown flavor "${flavor}". Known keys: ${FLAVOR_KEYS.join(', ')}.` }] };
			}
			const tyResult = store.getEventInFlavor(name, flavorMeta.key);
			if (tyResult) {
				const recs = Array.isArray(tyResult) ? tyResult : [tyResult];
				const text = recs.map(formatOverlayEvent).join('\n\n---\n\n');
				return { content: [{ type: 'text', text: `Flavor: ${flavorMeta.label} (${flavorMeta.version})\n\n${text}` }] };
			}
			return { content: [{ type: 'text', text: `No Townlong-Yak event matched "${name}" in flavor "${flavor}".` }] };
		}
		const result = store.getEvent(name);
		if (!result) {
			return { content: [{ type: 'text', text: `No event found matching "${name}".` }] };
		}

		if (Array.isArray(result)) {
			const lines = [`Events matching "${name}" (${result.length} results):\n`];
			for (const evt of result) {
				const payload = evt.payload ? ` -- payload: ${evt.payload}` : ' -- no payload';
				lines.push(`${evt.name}${payload}`);
			}
			return { content: [{ type: 'text', text: lines.join('\n') }] };
		}

		const payload = result.payload ? `Payload: ${result.payload}` : 'No payload parameters';
		return { content: [{ type: 'text', text: `Event: ${result.name}\n${payload}` }] };
	}
);

// Tool: list_flavors
server.tool(
	'list_flavors',
	'List every WoW flavor for which a Townlong-Yak FrameXML snapshot is configured. Reports the cached build id, version triple, capture date, and whether the snapshot is currently loaded vs falling back to the ketho.wow-api annotations only.',
	{},
	async () => {
		const rows = store.listFlavorMeta();
		const lines = [];
		lines.push(`Townlong-Yak FrameXML snapshots configured for ${rows.length} flavor(s):`);
		lines.push('');
		for (const row of rows) {
			const status = row.ok ? 'OK' : 'ketho-fallback';
			lines.push(`  ${row.key} (${row.label})`);
			lines.push(`    build: ${row.buildId}  version: ${row.version}  date: ${row.date}  status: ${status}`);
			if (row.notes) lines.push(`    note: ${row.notes}`);
			if (row.ok) {
				lines.push(`    files: ${row.fileCount}  functions: ${row.functions}  events: ${row.events}  tables: ${row.tables}`);
			} else if (row.error) {
				const retry = row.retryAfter ? `  retryAfter: ${row.retryAfter}` : '';
				lines.push(`    error: ${row.error}${retry}`);
			}
		}
		return { content: [{ type: 'text', text: lines.join('\n') }] };
	}
);

// Tool: compare_flavors
server.tool(
	'compare_flavors',
	'Compare a single API function across every Townlong-Yak flavor snapshot. Useful for spotting signature drift between Mists Classic and Retail or for confirming a function only exists on retail.',
	{
		name: z.string().describe('Function name (e.g. "C_Item.GetItemInfoInstant" or just "GetItemInfoInstant")'),
	},
	async ({ name }) => {
		const rows = store.compareFlavors(name);
		if (rows.length === 0) {
			return { content: [{ type: 'text', text: `Townlong-Yak overlay is not loaded; cannot compare flavors.` }] };
		}
		const lines = [`Comparison for "${name}" across Townlong-Yak snapshots:\n`];
		for (const row of rows) {
			lines.push(`# ${row.flavorKey} - ${row.flavor.label || row.flavor.key} (${row.flavor.version || ''})`);
			if (!row.record) {
				if (row.flavor.ok === false && row.flavor.error) {
					lines.push(`  (snapshot unavailable: ${row.flavor.error})`);
				} else {
					lines.push(`  (not present)`);
				}
				lines.push('');
				continue;
			}
			lines.push(formatOverlayFunction(row.record));
			lines.push('');
		}
		return { content: [{ type: 'text', text: lines.join('\n') }] };
	}
);

// ---- Start server ----
const transport = new StdioServerTransport();
await server.connect(transport);
