/**
 * Lightweight, performance-focused JSONPath subset.
 *
 * Supported syntax:
 *   $               root
 *   .key            child access (glob patterns supported: .b*, .*c, .*e*)
 *   ..key           recursive descent by key (glob supported: ..b*)
 *   [n]             array index
 *   ['key']         bracket key access
 *   [*]             wildcard (all children)
 *   [?(@.a..b==v)]  filter — @. (direct) and @.. (recursive) can appear at any position
 *                  operators: == === != !== > >= < <=, rhs: string/number/bool/null/undefined
 *                  word ops: like_regex starts_with ends_with includes/contains
 *                  logical: && || !  with ( ) grouping, e.g. [?(@.a && (@.b>1 || !@.c))]
 *                  @key — key/index of the element; only meaningful after [*], e.g. [*][?(@key=="x")]
 */

// ─── Types ───────────────────────────────────────────────────────────────────

type FilterFn = (node: unknown, key?: string) => boolean;
type WalkFn = (node: unknown, key?: string) => unknown[];

type Step = {key: string; recursive: boolean; re?: RegExp};

type KeyToken            = {op: 'key';              key: string; recursive: boolean};
type KeyGlobToken        = {op: 'key_glob';         re: RegExp;  recursive: boolean};
type IndexToken          = {op: 'index';            index: number};
type WildcardToken       = {op: 'wildcard';         recursive: boolean};
type FilterToken         = {op: 'filter';           fn: FilterFn};
type WildcardFilterToken = {op: 'wildcard_filter';  fn: FilterFn};
type RecursiveFilterToken = {op: 'recursive_filter'; fn: FilterFn};

type Token =
	| KeyToken | KeyGlobToken | IndexToken | WildcardToken
	| FilterToken | WildcardFilterToken | RecursiveFilterToken;

/** A pre-compiled JSONPath. Pass to {@link query} to skip re-parsing on every call. */
export type CompiledPath = Token[];

// ─── LRU Cache for compiled paths ───────────────────────────────────────────

class LRU<K, V> {
	map = new Map<K, V>();
  	oldMap = new Map<K, V>();
  	constructor(public maxItems = 100) {}
	get(key: K): V | undefined {
		const value = this.map.get(key);
		if (value !== undefined) return value;
		const oldValue = this.oldMap.get(key);
		if (oldValue !== undefined) {
			this._set(key, oldValue);
			return oldValue;
		}
		return undefined;
	}
	_set(key: K, value: V) {
		this.map.set(key, value);
		if (this.map.size >= this.maxItems) {
			this.oldMap = this.map;
			this.map = new Map();
		}
	}
	set(key: K, value: V) {
		if (this.map.has(key)) {
			this.map.set(key, value);
		}
		else {
			this._set(key, value);
		}
		return this;
	}
}

const cache = new LRU<string, CompiledPath>();

// ─── Glob helpers ────────────────────────────────────────────────────────────

function globToRegex(pattern: string): RegExp {
	const escaped = pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&')
		.replace(/\*/g, '.*')
		.replace(/\?/g, '.');
	return new RegExp(`^${escaped}$`);
}

// ─── Tree walkers ────────────────────────────────────────────────────────────

function gatherKey(node: unknown, key: string, out: unknown[]): void {
	if (node == null || typeof node !== 'object') return;
	if (Object.prototype.hasOwnProperty.call(node, key)) {
		const v = (node as Record<string, unknown>)[key];
		if (v !== undefined) out.push(v);
	}
	const items = Array.isArray(node) ? node : Object.values(node);
	for (const child of items) gatherKey(child, key, out);
}

function gatherAll(node: unknown, out: unknown[]): void {
	if (node == null || typeof node !== 'object') return;
	const items: unknown[] = Array.isArray(node) ? node : Object.values(node);
	for (const child of items) {
		out.push(child);
		gatherAll(child, out);
	}
}

function gatherFiltered(node: unknown, fn: FilterFn, out: unknown[]): void {
	if (node == null || typeof node !== 'object') return;
	const entries: [string, unknown][] = Array.isArray(node)
		? (node as unknown[]).map((v, i) => [String(i), v])
		: Object.entries(node);
	for (const [key, item] of entries) {
		if (item == null || typeof item !== 'object') continue;
		if (fn(item, key)) out.push(item);
		gatherFiltered(item, fn, out);
	}
}

function gatherKeyGlob(node: unknown, re: RegExp, out: unknown[]): void {
	if (node == null || typeof node !== 'object') return;
	if (!Array.isArray(node)) {
		for (const [k, v] of Object.entries(node)) {
			if (re.test(k)) out.push(v);
		}
	}
	const items: unknown[] = Array.isArray(node) ? node : Object.values(node);
	for (const child of items) gatherKeyGlob(child, re, out);
}

function applyFilterStep(c: unknown, step: Step, next: unknown[]): void {
	if (c == null || typeof c !== 'object') return;
	if (step.re) {
		if (step.recursive) gatherKeyGlob(c, step.re, next);
		else if (!Array.isArray(c)) {
			for (const [k, v] of Object.entries(c)) {
				if (step.re.test(k)) next.push(v);
			}
		}
	}
	else if (step.recursive) gatherKey(c, step.key, next);
	else {
		const v = (c as Record<string, unknown>)[step.key];
		if (v !== undefined) next.push(v);
	}
}

// ─── Filter compiler ─────────────────────────────────────────────────────────

function parseFilterPath(path: string): Step[] {
	const steps: Step[] = [];
	let i = 0;
	while (i < path.length) {
		if (path[i] !== '.') {
			i++;
			continue;
		}
		const recursive = path[i + 1] === '.';
		i += recursive ? 2 : 1;
		let j = i;
		while (j < path.length && path[j] !== '.') j++;
		const key = path.slice(i, j);
		if (key) {
			const re = (key.includes('*') || key.includes('?')) ? globToRegex(key) : undefined;
			steps.push(re ? {key, recursive, re} : {key, recursive});
		}
		i = j;
	}
	return steps;
}

function compileFilter(expr: string): FilterFn {
	const SYM_OPS = ['===', '!==', '>=', '<=', '==', '!=', '>', '<'];
	const WORD_OPS = ['like_regex', 'starts_with', 'ends_with', 'includes', 'contains'];

	function makeWalk(steps: Step[]): WalkFn {
		return (_node: unknown, _key?: string): unknown[] => {
			let current: unknown[] = [_node];
			for (const step of steps) {
				if (current.length === 0) return current;
				const next: unknown[] = [];
				for (const c of current) applyFilterStep(c, step, next);
				current = next;
			}
			return current;
		};
	}

	function parseTarget(rhs: string): unknown {
		if (!rhs) return undefined;
		if ((rhs[0] === '"' || rhs[0] === "'") && rhs[rhs.length - 1] === rhs[0]) return rhs.slice(1, -1);
		if (rhs === 'true') return true;
		if (rhs === 'false') return false;
		if (rhs === 'null') return null;
		if (rhs === 'undefined') return undefined;
		return Number(rhs);
	}

	function parseLikeRegex(rhs: string): RegExp {
		let pattern = '';
		let flags = '';
		let rem = rhs || '';
		if (rem[0] === '"' || rem[0] === "'") {
			const q = rem[0];
			const end = rem.indexOf(q, 1);
			if (end !== -1) {
				pattern = rem.slice(1, end);
				rem = rem.slice(end + 1).trim();
			}
		}
		if (rem.startsWith('flag')) {
			rem = rem.slice(4).trim();
			if (rem[0] === '"' || rem[0] === "'") {
				const q = rem[0];
				const end = rem.indexOf(q, 1);
				if (end !== -1) flags = rem.slice(1, end);
			}
		}
		return new RegExp(pattern, flags);
	}

	function evalOp(op: string, vals: unknown[], target: unknown): boolean {
		switch (op) {
			case '==': case '===': return vals.some(v => v === target);
			case '!=': case '!==': return vals.some(v => v !== target);
			case '>':  return vals.some(v => (v as number) > (target as number));
			case '>=': return vals.some(v => (v as number) >= (target as number));
			case '<':  return vals.some(v => (v as number) < (target as number));
			case '<=': return vals.some(v => (v as number) <= (target as number));
			case 'starts_with': return vals.some(v => typeof v === 'string' && v.startsWith(String(target)));
			case 'ends_with':   return vals.some(v => typeof v === 'string' && v.endsWith(String(target)));
			case 'includes':
			case 'contains':
				return vals.some(v =>
					(typeof v === 'string' && v.includes(String(target))) ||
					(Array.isArray(v) && (v as unknown[]).includes(target)),
				);
			default: return false;
		}
	}

	function compileAtom(atomExpr: string): FilterFn {
		let op: string | undefined;
		let lhs: string | undefined;
		let rhs: string | undefined;

		for (const candidate of SYM_OPS) {
			const idx = atomExpr.indexOf(candidate);
			if (idx !== -1) {
				op  = candidate;
				lhs = atomExpr.slice(0, idx).trim();
				rhs = atomExpr.slice(idx + candidate.length).trim();
				break;
			}
		}

		if (!op) {
			const wsIdx = atomExpr.search(/\s/);
			if (wsIdx !== -1) {
				const rest = atomExpr.slice(wsIdx).trim();
				for (const candidate of WORD_OPS) {
					if (rest.startsWith(candidate)) {
						op  = candidate;
						lhs = atomExpr.slice(0, wsIdx).trim();
						rhs = rest.slice(candidate.length).trim();
						break;
					}
				}
			}
		}

		if (!lhs) lhs = atomExpr.trim();
		if (!lhs.startsWith('@')) return () => false;

		const keyMode = lhs === '@key';
		const walk: WalkFn = keyMode
			? (_node: unknown, key?: string) => (key !== undefined ? [key] : [])
			: makeWalk(parseFilterPath(lhs.slice(1)));

		if (!op) {
			return (node: unknown, key?: string) => walk(node, key).some(Boolean);
		}

		if (op === 'like_regex') {
			const re = parseLikeRegex(rhs!);
			return (node: unknown, key?: string) => walk(node, key).some(v => typeof v === 'string' && re.test(v));
		}

		const target = parseTarget(rhs!);

		if (target === undefined) {
			const exists = op === '!=' || op === '!==';
			return (node: unknown, key?: string) => (walk(node, key).length > 0) === exists;
		}

		return (node: unknown, key?: string) => evalOp(op!, walk(node, key), target);
	}

	// ── Recursive-descent parser for &&, ||, !, () ─────────────────────────────
	const s = expr;
	let pos = 0;

	function skipWs(): void {
		while (pos < s.length && s[pos] === ' ') pos++;
	}

	function parseAtom(): FilterFn {
		skipWs();
		let j = pos;
		while (j < s.length) {
			if (s[j] === ')') break;
			if (s[j] === '&' && s[j + 1] === '&') break;
			if (s[j] === '|' && s[j + 1] === '|') break;
			j++;
		}
		const atom = s.slice(pos, j).trim();
		pos = j;
		return compileAtom(atom);
	}

	function parsePrimary(): FilterFn {
		skipWs();
		if (s[pos] === '(') {
			pos++;
			
			const fn = parseOr();
			skipWs();
			if (s[pos] === ')') pos++;
			return fn;
		}
		return parseAtom();
	}

	function parseNot(): FilterFn {
		skipWs();
		if (s[pos] === '!' && s[pos + 1] !== '=') {
			pos++;
			const inner = parseNot();
			return (node: unknown, key?: string) => !inner(node, key);
		}
		return parsePrimary();
	}

	function parseAnd(): FilterFn {
		let fn = parseNot();
		skipWs();
		while (s.slice(pos, pos + 2) === '&&') {
			pos += 2;
			const right = parseNot();
			const left = fn;
			fn = (node: unknown, key?: string) => left(node, key) && right(node, key);
			skipWs();
		}
		return fn;
	}

	function parseOr(): FilterFn {
		let fn = parseAnd();
		skipWs();
		while (s.slice(pos, pos + 2) === '||') {
			pos += 2;
			const right = parseAnd();
			const left = fn;
			fn = (node: unknown, key?: string) => left(node, key) || right(node, key);
			skipWs();
		}
		return fn;
	}

	return parseOr();
}

// ─── Token evaluator ─────────────────────────────────────────────────────────

function applyKey(node: unknown, token: KeyToken, out: unknown[]): void {
	if (token.recursive) gatherKey(node, token.key, out);
	else if (Object.prototype.hasOwnProperty.call(node, token.key)) {
		const v = (node as Record<string, unknown>)[token.key];
		if (v !== undefined) out.push(v);
	}
}

function applyKeyGlob(node: unknown, token: KeyGlobToken, out: unknown[]): void {
	if (token.recursive) {
		gatherKeyGlob(node, token.re, out);
	}
	else if (!Array.isArray(node)) {
		for (const [k, v] of Object.entries(node as object)) {
			if (token.re.test(k)) out.push(v);
		}
	}
}

function applyWildcard(node: unknown, token: WildcardToken, out: unknown[]): void {
	if (token.recursive) {
		gatherAll(node, out);
	}
	else {
		const vals: unknown[] = Array.isArray(node) ? node : Object.values(node as object);
		for (const v of vals) if (v != null) out.push(v);
	}
}

function applyFilter(node: unknown, token: FilterToken, out: unknown[]): void {
	if (Array.isArray(node)) {
		for (let idx = 0; idx < node.length; idx++) {
			if (token.fn(node[idx], String(idx))) out.push(node[idx]);
		}
	}
	else if (token.fn(node)) {
		out.push(node);
	}
}

function applyWildcardFilter(node: unknown, token: WildcardFilterToken, out: unknown[]): void {
	if (Array.isArray(node)) {
		for (let idx = 0; idx < node.length; idx++) {
			if (token.fn(node[idx], String(idx))) out.push(node[idx]);
		}
	}
	else {
		for (const [k, v] of Object.entries(node as object)) {
			if (token.fn(v, k)) out.push(v);
		}
	}
}

function applyToken(node: unknown, token: Token, out: unknown[]): void {
	if (node == null || typeof node !== 'object') return;
	switch (token.op) {
		case 'key':              applyKey(node, token, out); break;
		case 'key_glob':         applyKeyGlob(node, token, out); break;
		case 'index': {
			if (Array.isArray(node)) {
				const v = (node as unknown[])[token.index];
				if (v !== undefined) out.push(v);
			}
			break;
		}
		case 'wildcard':          applyWildcard(node, token, out); break;
		case 'filter':            applyFilter(node, token, out); break;
		case 'wildcard_filter':   applyWildcardFilter(node, token, out); break;
		case 'recursive_filter':  gatherFiltered(node, token.fn, out); break;
	}
}

// ─── Tokeniser ───────────────────────────────────────────────────────────────

/**
 * Parse a JSONPath string into a reusable {@link CompiledPath}.
 *
 * Pre-compiling is useful when the same path is evaluated many times:
 * parse once, then pass the result to {@link query} on every invocation to
 * avoid re-parsing on each call.
 *
 * @param path  JSONPath string (must begin with `$` or an implicit root).
 * @returns     Compiled token array ready for {@link query}.
 */
export function compile(path: string): CompiledPath {
	path = path.trim();
	const raw: Token[] = [];
	let i = path[0] === '$' ? 1 : 0;

	while (i < path.length) {
		const ch = path[i];

		if (ch === '.') {
			const recursive = path[i + 1] === '.';
			i += recursive ? 2 : 1;
			let j = i;
			while (j < path.length && path[j] !== '.' && path[j] !== '[') j++;
			const key = path.slice(i, j);

			if (key === '*') {
				raw.push({op: 'wildcard', recursive});
			}
			else if (key.length > 0) {
				if (key.includes('*') || key.includes('?')) {
					raw.push({op: 'key_glob', re: globToRegex(key), recursive});
				}
				else {
					raw.push({op: 'key', key, recursive});
				}
			}
			i = j;
		}
		else if (ch === '[') {
			i++;
			const nc = path[i];

			if (nc === '*') {
				raw.push({op: 'wildcard', recursive: false});
				i += 2; // skip *]
			}
			else if (nc === '?') {
				i++; // skip ?
				let depth = 0;
				let j = i;
				while (j < path.length) {
					if (path[j] === '(') depth++;
					else if (path[j] === ')') depth--;
					else if (path[j] === ']' && depth === 0) break;
					j++;
				}
				raw.push({op: 'filter', fn: compileFilter(path.slice(i, j))});
				i = j + 1; // skip ]
			}
			else if (nc === "'" || nc === '"') {
				const j = path.indexOf(nc, i + 1);
				raw.push({op: 'key', key: path.slice(i + 1, j), recursive: false});
				i = j + 2; // skip closing quote + ]
			}
			else {
				const j = path.indexOf(']', i);
				raw.push({op: 'index', index: parseInt(path.slice(i, j), 10)});
				i = j + 1;
			}
		}
		else {
			i++;
		}
	}

	// Optimisation: wildcard immediately before filter → single combined token.
	// recursive wildcard → recursive_filter (one-pass DFS with predicate)
	// plain wildcard    → wildcard_filter   (iterates children with key context)
	const tokens: Token[] = [];
	for (let k = 0; k < raw.length; k++) {
		const cur = raw[k];
		const next = raw[k + 1];
		if (cur.op === 'wildcard' && next?.op === 'filter') {
			const fn = next.fn;
			tokens.push(cur.recursive ? {op: 'recursive_filter', fn} : {op: 'wildcard_filter', fn});
			k++;
		}
		else {
			tokens.push(cur);
		}
	}
	return tokens;
}

function compileWithCache(path: string): CompiledPath {
	const cached = cache.get(path);
	if (cached) return cached;
	const compiled = compile(path);
	cache.set(path, compiled);
	return compiled;
}

// ─── Public API ──────────────────────────────────────────────────────────────

/**
 * Evaluate a JSONPath expression against `data` and return all matching values.
 *
 * `path` accepts either a plain string (parsed on each call) or a
 * {@link CompiledPath} returned by {@link compile}.  Pre-compile when the same
 * expression is evaluated repeatedly:
 *
 * ```ts
 * const path = compile('$..items[?(@.active)].name');
 * for (const record of records) {
 *   const names = query(record, path);
 * }
 * ```
 *
 * @param data  Any JSON-compatible value.
 * @param path  JSONPath string or pre-compiled path.
 * @returns     Array of matched values; empty array when nothing matches.
 */
export function query(data: unknown, path: string | CompiledPath): unknown[] {
	const tokens = typeof path === 'string' ? compileWithCache(path) : path;
	let nodes: unknown[] = [data];
	for (const token of tokens) {
		if (nodes.length === 0) break;
		const next: unknown[] = [];
		for (const node of nodes) applyToken(node, token, next);
		nodes = next;
	}
	return nodes;
}

export default {compile, query};
