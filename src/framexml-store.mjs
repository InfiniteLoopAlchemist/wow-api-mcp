import { join, relative, basename, sep } from 'path';
import { readFileSync, readdirSync, existsSync, statSync } from 'fs';

const SEARCHABLE_EXTENSIONS = new Set(['.lua', '.xml', '.toc']);
const SKIP_DIRS = new Set(['.git', 'node_modules', '.github']);
const CHECKOUT_MARKERS = ['Interface', 'FrameXML'];
const MAX_LINE_LENGTH = 240;
const DEFAULT_MAX_RESULTS = 50;

function isCheckoutRoot(dir) {
	return CHECKOUT_MARKERS.some((marker) => existsSync(join(dir, marker)));
}

function safeReaddir(dir) {
	try {
		return readdirSync(dir, { withFileTypes: true });
	} catch {
		return [];
	}
}

function escapeRegex(text) {
	return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function globToRegex(glob) {
	const body = glob
		.split('')
		.map((ch) => {
			if (ch === '*') return '.*';
			if (ch === '?') return '.';
			return escapeRegex(ch);
		})
		.join('');
	return new RegExp(`^${body}$`, 'i');
}

/**
 * Resolve WOW_UI_SOURCE_PATH into one or more version roots.
 *
 * - A single wow-ui-source checkout (the path directly contains Interface/ or
 *   FrameXML/) becomes one version labelled by its folder name.
 * - A parent directory of several checkouts becomes one version per child
 *   checkout, labelled by each child folder name. This is the multi-version
 *   mode: clone retail + classic side by side and point the env var at the
 *   parent.
 * - Any other existing directory is treated as a single corpus so arbitrary
 *   trees of Lua/XML still work.
 */
function resolveRoots() {
	const configured = process.env.WOW_UI_SOURCE_PATH;
	if (!configured || !existsSync(configured)) return [];

	try {
		if (!statSync(configured).isDirectory()) return [];
	} catch {
		return [];
	}

	if (isCheckoutRoot(configured)) {
		return [{ version: basename(configured), path: configured }];
	}

	const childRoots = [];
	for (const entry of safeReaddir(configured)) {
		if (!entry.isDirectory() || SKIP_DIRS.has(entry.name)) continue;
		const childPath = join(configured, entry.name);
		if (isCheckoutRoot(childPath)) {
			childRoots.push({ version: entry.name, path: childPath });
		}
	}
	if (childRoots.length > 0) return childRoots;

	return [{ version: basename(configured), path: configured }];
}

export class FrameXmlStore {
	constructor() {
		this.roots = resolveRoots();
		this.fileCache = new Map(); // root path -> string[] of absolute file paths
	}

	isAvailable() {
		return this.roots.length > 0;
	}

	listVersions() {
		return this.roots.map((r) => r.version);
	}

	_filesFor(rootPath) {
		if (this.fileCache.has(rootPath)) return this.fileCache.get(rootPath);

		const files = [];
		const walk = (dir) => {
			for (const entry of safeReaddir(dir)) {
				if (entry.isDirectory()) {
					if (SKIP_DIRS.has(entry.name)) continue;
					walk(join(dir, entry.name));
				} else if (entry.isFile()) {
					const dot = entry.name.lastIndexOf('.');
					if (dot === -1) continue;
					if (SEARCHABLE_EXTENSIONS.has(entry.name.slice(dot).toLowerCase())) {
						files.push(join(dir, entry.name));
					}
				}
			}
		};
		walk(rootPath);
		this.fileCache.set(rootPath, files);
		return files;
	}

	/**
	 * Search the FrameXML corpus.
	 *
	 * @param {string} query
	 * @param {object} [opts]
	 * @param {boolean} [opts.regex=false]      treat query as a JS regex
	 * @param {boolean} [opts.ignoreCase=true]  case-insensitive match
	 * @param {number}  [opts.maxResults=50]    cap on total hits
	 * @param {string}  [opts.version]          restrict to one version label
	 * @param {string}  [opts.fileGlob]         match only files whose name fits the glob
	 * @returns {{available: boolean, results: Array, error?: string}}
	 */
	search(query, opts = {}) {
		if (!this.isAvailable()) return { available: false, results: [] };

		const { regex = false, ignoreCase = true, maxResults = DEFAULT_MAX_RESULTS, version, fileGlob } = opts;

		let matcher;
		try {
			const pattern = regex ? query : escapeRegex(query);
			matcher = new RegExp(pattern, `m${ignoreCase ? 'i' : ''}`);
		} catch (err) {
			return { available: true, results: [], error: `Invalid regex: ${err.message}` };
		}

		const globRegex = fileGlob ? globToRegex(fileGlob) : null;
		const roots = version ? this.roots.filter((r) => r.version === version) : this.roots;
		const results = [];

		outer: for (const root of roots) {
			for (const absPath of this._filesFor(root.path)) {
				if (globRegex && !globRegex.test(basename(absPath))) continue;

				let contents;
				try {
					contents = readFileSync(absPath, 'utf-8');
				} catch {
					continue;
				}
				if (!matcher.test(contents)) continue;

				const lines = contents.split('\n');
				for (let i = 0; i < lines.length; i++) {
					if (!matcher.test(lines[i])) continue;
					let text = lines[i].trim();
					if (text.length > MAX_LINE_LENGTH) text = `${text.slice(0, MAX_LINE_LENGTH)} [line truncated]`;
					results.push({
						version: root.version,
						file: relative(root.path, absPath).split(sep).join('/'),
						line: i + 1,
						text,
					});
					if (results.length >= maxResults) break outer;
				}
			}
		}

		return { available: true, results };
	}
}
