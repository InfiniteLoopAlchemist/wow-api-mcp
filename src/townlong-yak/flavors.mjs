/**
 * Townlong-Yak FrameXML build identifiers for each live WoW flavor.
 *
 * Each entry maps a flavor key (used by the MCP tools) to:
 *  - buildId: the numeric build tail used in townlong-yak URLs (`/framexml/<buildId>/get`)
 *  - version: the full Blizzard version quadruple as printed on the TY index
 *  - date:    publication date string (YYYY-MM-DD) per townlong-yak
 *  - label:   human-readable flavor name
 *  - notes:   optional description (e.g. shared snapshot, anniversary realm, etc.)
 *
 * Keep this table in sync with https://www.townlong-yak.com/framexml/builds when
 * Blizzard ships a new public live patch.
 */
export const FLAVORS = Object.freeze({
	vanilla: {
		key: 'vanilla',
		label: 'Classic Era / SoD / Hardcore',
		buildId: '65888',
		version: '1.15.8.65888',
		date: '2026-02-11',
		notes: 'Shared FrameXML snapshot used by Classic Era, Season of Discovery, and Hardcore realms.',
	},
	tbc: {
		key: 'tbc',
		label: 'Burning Crusade Classic / Anniversary',
		buildId: '67511',
		version: '2.5.5.67511',
		date: '2026-04-30',
		notes: 'TBC Classic / Anniversary realms. Townlong-Yak does not list a separate "TBC live" track, so this is the latest 2.5.x build in the builds index.',
	},
	wrath: {
		key: 'wrath',
		label: 'Wrath of the Lich King Classic',
		buildId: '62256',
		version: '3.4.5.62256',
		date: '2025-07-25',
	},
	cata: {
		key: 'cata',
		label: 'Cataclysm Classic',
		buildId: '60895',
		version: '4.4.2.60895',
		date: '2025-05-15',
	},
	mists: {
		key: 'mists',
		label: 'Mists of Pandaria Classic',
		buildId: '67509',
		version: '5.5.3.67509',
		date: '2026-05-11',
	},
	retail: {
		key: 'retail',
		label: 'Retail (The War Within)',
		buildId: '67669',
		version: '12.0.7.67669',
		date: '2026-05-19',
	},
});

export const FLAVOR_KEYS = Object.freeze(Object.keys(FLAVORS));

/**
 * Return the full set of flavor descriptors in canonical order
 * (oldest expansion -> retail).
 */
export function listFlavors() {
	return FLAVOR_KEYS.map((k) => ({ ...FLAVORS[k] }));
}

/**
 * Resolve a flavor key (case-insensitive). Returns null for unknown keys.
 */
export function resolveFlavor(key) {
	if (!key) return null;
	const k = String(key).toLowerCase();
	return FLAVORS[k] || null;
}
