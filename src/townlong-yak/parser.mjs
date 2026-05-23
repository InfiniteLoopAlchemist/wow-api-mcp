/**
 * Parser for the `Blizzard_APIDocumentationGenerated/*.lua` files shipped with
 * every FrameXML build on townlong-yak.
 *
 * These files are Blizzard's own canonical machine-generated API reference.
 * Each one defines a single top-level local table with the shape:
 *
 *     local APIDoc = {
 *         Name = "ItemAPI",
 *         Type = "System",
 *         Namespace = "C_Item",
 *         Functions = {
 *             { Name = "GetItemInfoInstant", Type = "Function",
 *               Arguments = { { Name = "itemInfo", Type = "string", Nilable = false } },
 *               Returns   = { { Name = "itemID",   Type = "number", Nilable = false } } },
 *             ...
 *         },
 *         Events = { ... },
 *         Tables = { ... },
 *     };
 *     APIDocumentation:AddDocumentationTable(APIDoc);
 *
 * The grammar we care about is a tiny subset of Lua, so we ship a hand-rolled
 * tokenizer + recursive-descent value reader instead of dragging in a full
 * Lua interpreter. Anything we don't understand (a numeric expression, a
 * function literal, etc.) becomes a verbatim string so we never crash on
 * unfamiliar input.
 */

const TOK_LBRACE = '{';
const TOK_RBRACE = '}';
const TOK_LBRACKET = '[';
const TOK_RBRACKET = ']';
const TOK_COMMA = ',';
const TOK_SEMI = ';';
const TOK_EQ = '=';
const TOK_IDENT = 'IDENT';
const TOK_STRING = 'STRING';
const TOK_NUMBER = 'NUMBER';
const TOK_BOOL = 'BOOL';
const TOK_NIL = 'NIL';
const TOK_EOF = 'EOF';

/**
 * Strip Lua block comments (`--[[ ... ]]`) and line comments (`-- ...`) from
 * the source. We only need to scan the parts of the file that build the
 * documentation table, so being slightly conservative is safer than slightly
 * clever.
 */
function stripComments(src) {
	const out = [];
	let i = 0;
	const n = src.length;
	while (i < n) {
		const ch = src[i];
		if (ch === '-' && src[i + 1] === '-') {
			if (src[i + 2] === '[' && src[i + 3] === '[') {
				const end = src.indexOf(']]', i + 4);
				i = end === -1 ? n : end + 2;
				continue;
			}
			const nl = src.indexOf('\n', i);
			i = nl === -1 ? n : nl;
			continue;
		}
		if (ch === '"' || ch === "'") {
			const quote = ch;
			out.push(ch);
			i++;
			while (i < n) {
				const c = src[i];
				out.push(c);
				if (c === '\\') {
					out.push(src[i + 1] || '');
					i += 2;
					continue;
				}
				i++;
				if (c === quote) break;
			}
			continue;
		}
		if (ch === '[' && (src[i + 1] === '[' || src[i + 1] === '=')) {
			let eq = 0;
			let j = i + 1;
			while (src[j] === '=') { eq++; j++; }
			if (src[j] === '[') {
				const closer = ']' + '='.repeat(eq) + ']';
				const end = src.indexOf(closer, j + 1);
				if (end !== -1) {
					out.push(src.slice(i, end + closer.length));
					i = end + closer.length;
					continue;
				}
			}
		}
		out.push(ch);
		i++;
	}
	return out.join('');
}

class Lexer {
	constructor(src) {
		this.src = src;
		this.pos = 0;
		this.len = src.length;
	}

	peekChar() {
		return this.src[this.pos];
	}

	skipWs() {
		while (this.pos < this.len) {
			const c = this.src[this.pos];
			if (c === ' ' || c === '\t' || c === '\n' || c === '\r') {
				this.pos++;
			} else {
				break;
			}
		}
	}

	readString(quote) {
		this.pos++;
		const start = this.pos;
		const chunks = [];
		while (this.pos < this.len) {
			const c = this.src[this.pos];
			if (c === '\\') {
				chunks.push(this.src.slice(start, this.pos));
				const esc = this.src[this.pos + 1];
				if (esc === 'n') chunks.push('\n');
				else if (esc === 't') chunks.push('\t');
				else if (esc === 'r') chunks.push('\r');
				else if (esc === '\\') chunks.push('\\');
				else if (esc === '"') chunks.push('"');
				else if (esc === "'") chunks.push("'");
				else if (esc !== undefined) chunks.push(esc);
				this.pos += 2;
				return this._continueString(quote, chunks);
			}
			if (c === quote) {
				chunks.push(this.src.slice(start, this.pos));
				this.pos++;
				return chunks.join('');
			}
			this.pos++;
		}
		throw new Error(`Lua parser: unterminated string at offset ${start}`);
	}

	_continueString(quote, chunks) {
		let start = this.pos;
		while (this.pos < this.len) {
			const c = this.src[this.pos];
			if (c === '\\') {
				chunks.push(this.src.slice(start, this.pos));
				const esc = this.src[this.pos + 1];
				if (esc === 'n') chunks.push('\n');
				else if (esc === 't') chunks.push('\t');
				else if (esc === 'r') chunks.push('\r');
				else if (esc === '\\') chunks.push('\\');
				else if (esc === '"') chunks.push('"');
				else if (esc === "'") chunks.push("'");
				else if (esc !== undefined) chunks.push(esc);
				this.pos += 2;
				start = this.pos;
				continue;
			}
			if (c === quote) {
				chunks.push(this.src.slice(start, this.pos));
				this.pos++;
				return chunks.join('');
			}
			this.pos++;
		}
		throw new Error(`Lua parser: unterminated string`);
	}

	readLongString() {
		let eq = 0;
		this.pos++;
		while (this.src[this.pos] === '=') { eq++; this.pos++; }
		if (this.src[this.pos] !== '[') return null;
		this.pos++;
		const closer = ']' + '='.repeat(eq) + ']';
		const end = this.src.indexOf(closer, this.pos);
		if (end === -1) throw new Error('Lua parser: unterminated long string');
		const value = this.src.slice(this.pos, end);
		this.pos = end + closer.length;
		return value;
	}

	readIdent() {
		const start = this.pos;
		while (this.pos < this.len) {
			const c = this.src.charCodeAt(this.pos);
			const isAlnum =
				(c >= 0x30 && c <= 0x39) ||
				(c >= 0x41 && c <= 0x5a) ||
				(c >= 0x61 && c <= 0x7a) ||
				c === 0x5f || c === 0x2e;
			if (!isAlnum) break;
			this.pos++;
		}
		return this.src.slice(start, this.pos);
	}

	readNumber() {
		const start = this.pos;
		if (this.src[this.pos] === '-') this.pos++;
		while (this.pos < this.len) {
			const c = this.src[this.pos];
			if ((c >= '0' && c <= '9') || c === '.' || c === 'e' || c === 'E' || c === '+' || c === '-' || c === 'x' || c === 'X') {
				this.pos++;
			} else break;
		}
		return this.src.slice(start, this.pos);
	}

	next() {
		this.skipWs();
		if (this.pos >= this.len) return { type: TOK_EOF };
		const c = this.src[this.pos];
		if (c === '{') { this.pos++; return { type: TOK_LBRACE }; }
		if (c === '}') { this.pos++; return { type: TOK_RBRACE }; }
		if (c === ',') { this.pos++; return { type: TOK_COMMA }; }
		if (c === ';') { this.pos++; return { type: TOK_SEMI }; }
		if (c === '=') { this.pos++; return { type: TOK_EQ }; }
		if (c === '[') {
			const saved = this.pos;
			const longStr = this.readLongString();
			if (longStr !== null) return { type: TOK_STRING, value: longStr };
			this.pos = saved + 1;
			return { type: TOK_LBRACKET };
		}
		if (c === ']') { this.pos++; return { type: TOK_RBRACKET }; }
		if (c === '"' || c === "'") return { type: TOK_STRING, value: this.readString(c) };
		if ((c >= '0' && c <= '9') || (c === '-' && this.src[this.pos + 1] >= '0' && this.src[this.pos + 1] <= '9')) {
			return { type: TOK_NUMBER, value: this.readNumber() };
		}
		const ident = this.readIdent();
		if (ident === '') {
			this.pos++;
			return { type: 'UNKNOWN', value: c };
		}
		if (ident === 'true' || ident === 'false') return { type: TOK_BOOL, value: ident === 'true' };
		if (ident === 'nil') return { type: TOK_NIL };
		return { type: TOK_IDENT, value: ident };
	}
}

class Parser {
	constructor(src) {
		this.lex = new Lexer(src);
		this.lookahead = this.lex.next();
	}

	consume() {
		const t = this.lookahead;
		this.lookahead = this.lex.next();
		return t;
	}

	expect(type) {
		const t = this.consume();
		if (t.type !== type) {
			throw new Error(`Lua parser: expected ${type} but got ${t.type} (${t.value || ''})`);
		}
		return t;
	}

	parseValue() {
		const t = this.lookahead;
		if (t.type === TOK_LBRACE) return this.parseTable();
		if (t.type === TOK_STRING || t.type === TOK_NUMBER || t.type === TOK_BOOL) {
			this.consume();
			return t.type === TOK_NUMBER ? this._parseNumberValue(t.value) : t.value;
		}
		if (t.type === TOK_NIL) {
			this.consume();
			return null;
		}
		if (t.type === TOK_IDENT) {
			this.consume();
			return { __ident: t.value };
		}
		this.consume();
		return undefined;
	}

	_parseNumberValue(raw) {
		const n = Number(raw);
		return Number.isFinite(n) ? n : raw;
	}

	parseTable() {
		this.expect(TOK_LBRACE);
		const arr = [];
		const hash = {};
		let usedHash = false;
		let usedArray = false;
		while (this.lookahead.type !== TOK_RBRACE && this.lookahead.type !== TOK_EOF) {
			let key = null;
			let value;
			if (this.lookahead.type === TOK_IDENT) {
				const ident = this.lookahead.value;
				const saved = this.lex.pos;
				const savedLookahead = this.lookahead;
				this.consume();
				if (this.lookahead.type === TOK_EQ) {
					this.consume();
					key = ident;
					value = this.parseValue();
				} else {
					this.lex.pos = saved;
					this.lookahead = savedLookahead;
					value = this.parseValue();
				}
			} else if (this.lookahead.type === TOK_LBRACKET) {
				this.consume();
				const keyTok = this.consume();
				this.expect(TOK_RBRACKET);
				this.expect(TOK_EQ);
				key = keyTok.value;
				value = this.parseValue();
			} else {
				value = this.parseValue();
			}
			if (key !== null) {
				hash[key] = value;
				usedHash = true;
			} else {
				arr.push(value);
				usedArray = true;
			}
			if (this.lookahead.type === TOK_COMMA || this.lookahead.type === TOK_SEMI) this.consume();
		}
		this.expect(TOK_RBRACE);
		if (usedHash && !usedArray) return hash;
		if (usedArray && !usedHash) return arr;
		if (usedArray && usedHash) {
			Object.defineProperty(arr, '__hash', { value: hash, enumerable: false });
			return arr;
		}
		return {};
	}
}

/**
 * Locate the first balanced `{ ... }` table literal in the source and return
 * its substring.
 */
function findFirstTable(src) {
	let depth = 0;
	let start = -1;
	let inString = false;
	let stringChar = null;
	const n = src.length;
	for (let i = 0; i < n; i++) {
		const c = src[i];
		if (inString) {
			if (c === '\\') { i++; continue; }
			if (c === stringChar) { inString = false; stringChar = null; }
			continue;
		}
		if (c === '"' || c === "'") { inString = true; stringChar = c; continue; }
		if (c === '[' && (src[i + 1] === '[' || src[i + 1] === '=')) {
			let eq = 0; let j = i + 1;
			while (src[j] === '=') { eq++; j++; }
			if (src[j] === '[') {
				const closer = ']' + '='.repeat(eq) + ']';
				const end = src.indexOf(closer, j + 1);
				if (end !== -1) { i = end + closer.length - 1; continue; }
			}
		}
		if (c === '{') {
			if (depth === 0) start = i;
			depth++;
		} else if (c === '}') {
			depth--;
			if (depth === 0 && start !== -1) {
				return src.slice(start, i + 1);
			}
		}
	}
	return null;
}

/**
 * Parse a single Blizzard_APIDocumentationGenerated/*.lua source string into
 * a plain JavaScript object preserving the Functions / Events / Tables shape.
 * Returns `null` when no top-level table can be located.
 */
export function parseApiDocSource(src) {
	const clean = stripComments(src);
	const table = findFirstTable(clean);
	if (!table) return null;
	try {
		const parser = new Parser(table);
		return parser.parseValue();
	} catch (err) {
		return { __parseError: err.message };
	}
}

/**
 * Normalise a raw parsed entry (already a JS object) into the lightweight
 * record shape the rest of the MCP consumes.
 *
 * Returns:
 *   {
 *     systemName, systemType, namespace, environment, sourceFile,
 *     functions: [ { name, fullName, namespace, isMethod, params, returns,
 *                    mayReturnNothing, hasRestrictions, description, raw } ],
 *     events:    [ { name, literalName, type, fields, payload, description, raw } ],
 *     tables:    [ { name, type, fields, values, raw } ],
 *   }
 */
export function normaliseApiDoc(doc, sourceFile) {
	if (!doc || typeof doc !== 'object' || Array.isArray(doc)) {
		return { systemName: null, systemType: null, namespace: null, environment: null, sourceFile, functions: [], events: [], tables: [] };
	}

	const ns = typeof doc.Namespace === 'string' ? doc.Namespace : null;
	const out = {
		systemName: doc.Name || null,
		systemType: doc.Type || null,
		namespace: ns,
		environment: doc.Environment || null,
		sourceFile,
		functions: [],
		events: [],
		tables: [],
	};

	const docFunctions = Array.isArray(doc.Functions) ? doc.Functions : [];
	for (const fn of docFunctions) {
		if (!fn || typeof fn !== 'object') continue;
		const name = fn.Name;
		if (!name) continue;
		const fullName = ns ? `${ns}.${name}` : name;
		const params = (Array.isArray(fn.Arguments) ? fn.Arguments : []).map(coerceField);
		const returns = (Array.isArray(fn.Returns) ? fn.Returns : []).map(coerceField);
		out.functions.push({
			name,
			fullName,
			namespace: ns,
			isMethod: false,
			params,
			returns,
			mayReturnNothing: !!fn.MayReturnNothing,
			hasRestrictions: !!fn.HasRestrictions,
			description: extractDocumentation(fn.Documentation),
			raw: fn,
		});
	}

	const docEvents = Array.isArray(doc.Events) ? doc.Events : [];
	for (const ev of docEvents) {
		if (!ev || typeof ev !== 'object') continue;
		const name = ev.LiteralName || ev.Name;
		if (!name) continue;
		const payload = (Array.isArray(ev.Payload) ? ev.Payload : Array.isArray(ev.Arguments) ? ev.Arguments : []).map(coerceField);
		out.events.push({
			name,
			literalName: ev.LiteralName || null,
			displayName: ev.Name || null,
			type: ev.Type || 'Event',
			payload,
			description: extractDocumentation(ev.Documentation),
			raw: ev,
		});
	}

	const docTables = Array.isArray(doc.Tables) ? doc.Tables : [];
	for (const tb of docTables) {
		if (!tb || typeof tb !== 'object') continue;
		const name = tb.Name;
		if (!name) continue;
		const fields = (Array.isArray(tb.Fields) ? tb.Fields : []).map(coerceField);
		const values = (Array.isArray(tb.Values) ? tb.Values : []).map(coerceEnumValue);
		out.tables.push({
			name,
			type: tb.Type || null,
			fields,
			values,
			description: extractDocumentation(tb.Documentation),
			raw: tb,
		});
	}

	return out;
}

function coerceField(field) {
	if (!field || typeof field !== 'object') return { name: null, type: null, optional: false };
	const name = field.Name || null;
	const type = field.Type || null;
	const innerType = field.InnerType || null;
	const mixin = field.Mixin || null;
	const def = field.Default;
	const optional = !!field.Nilable || field.Default !== undefined;
	return {
		name,
		type: innerType && type === 'table' ? `table<${innerType}>` : type,
		baseType: type,
		innerType,
		mixin,
		optional,
		default: def === undefined ? null : def,
		description: field.Documentation ? extractDocumentation(field.Documentation) : null,
	};
}

function coerceEnumValue(val) {
	if (!val || typeof val !== 'object') return val;
	return {
		name: val.Name || null,
		type: val.Type || null,
		value: val.EnumValue !== undefined ? val.EnumValue : val.Value !== undefined ? val.Value : null,
	};
}

function extractDocumentation(doc) {
	if (!doc) return null;
	if (typeof doc === 'string') return doc;
	if (Array.isArray(doc)) return doc.filter((s) => typeof s === 'string').join('\n') || null;
	return null;
}
