import {test, describe} from 'node:test';
import assert from 'node:assert/strict';
import {query, compile} from '../dist/index.mjs';

// ─── Shared fixture ───────────────────────────────────────────────────────────

const data = {
	store: {
		books: [
			{title: 'A', author: 'John', price: 8.95,  available: true},
			{title: 'B', author: 'Jane', price: 12.99, available: false},
			{title: 'C', author: 'Bob',  price: 5.99,  available: true},
		],
		bicycle: {color: 'red', price: 19.95},
	},
	items: [
		{id: 1, name: 'foo', tags: ['a', 'b']},
		{id: 2, name: 'bar', tags: ['b', 'c']},
		{id: 3, name: 'baz', extra: null},
	],
	nested: {a: {b: {c: 42}}},
	prefixFoo: 1,
	prefixBar: 2,
	otherKey:  3,
};

// ─── Key access ───────────────────────────────────────────────────────────────

describe('key access', () => {
	test('simple key', () => {
		assert.deepEqual(query(data, '$.store'), [data.store]);
	});

	test('chained keys', () => {
		assert.deepEqual(query(data, '$.store.bicycle.color'), ['red']);
	});

	test('missing key returns []', () => {
		assert.deepEqual(query(data, '$.nonexistent'), []);
	});

	test("bracket key with single quotes", () => {
		assert.deepEqual(query(data, "$.store['bicycle']"), [data.store.bicycle]);
	});

	test('bracket key with double quotes', () => {
		assert.deepEqual(query(data, '$.store["bicycle"]'), [data.store.bicycle]);
	});
});

// ─── Recursive descent ────────────────────────────────────────────────────────

describe('recursive descent (..key)', () => {
	test('finds key at multiple depths', () => {
		const r = query(data, '$..price');
		assert.equal(r.length, 4);
		assert.ok(r.includes(8.95));
		assert.ok(r.includes(12.99));
		assert.ok(r.includes(5.99));
		assert.ok(r.includes(19.95));
	});

	test('deeply nested key', () => {
		assert.deepEqual(query(data, '$..c'), [42]);
	});

	test('missing key returns []', () => {
		assert.deepEqual(query(data, '$..nonexistent'), []);
	});
});

// ─── Array index ──────────────────────────────────────────────────────────────

describe('array index', () => {
	test('first element [0]', () => {
		assert.deepEqual(query(data, '$.store.books[0]'), [data.store.books[0]]);
	});

	test('last element [2]', () => {
		assert.deepEqual(query(data, '$.store.books[2]'), [data.store.books[2]]);
	});

	test('out of bounds returns []', () => {
		assert.deepEqual(query(data, '$.store.books[10]'), []);
	});

	test('index on root array', () => {
		assert.deepEqual(query([10, 20, 30], '$[1]'), [20]);
	});
});

// ─── Wildcard ─────────────────────────────────────────────────────────────────

describe('wildcard', () => {
	test('[*] expands array elements', () => {
		assert.deepEqual(query(data, '$.store.books[*]'), data.store.books);
	});

	test('.* expands object values', () => {
		const r = query(data, '$.store.*');
		assert.ok(r.includes(data.store.books));
		assert.ok(r.includes(data.store.bicycle));
		assert.equal(r.length, 2);
	});

	test('.* skips null/undefined values', () => {
		assert.deepEqual(query({a: null, b: 1, c: undefined}, '$.*'), [1]);
	});

	test('$..*  returns all descendants', () => {
		const r = query({a: 1, b: {c: 2}}, '$..* ');
		assert.ok(r.includes(1));
		assert.ok(r.includes(2));
		assert.ok(r.some(v => typeof v === 'object' && v !== null));
	});
});

// ─── Comparison filters ───────────────────────────────────────────────────────

describe('filter: comparison operators', () => {
	test('== string', () => {
		const r = query(data, '$.store.books[?(@.author == "John")]');
		assert.equal(r.length, 1);
		assert.equal(r[0].title, 'A');
	});

	test('=== number', () => {
		const r = query(data, '$.store.books[?(@.price === 8.95)]');
		assert.equal(r.length, 1);
		assert.equal(r[0].title, 'A');
	});

	test('!= boolean', () => {
		const r = query(data, '$.store.books[?(@.available != true)]');
		assert.equal(r.length, 1);
		assert.equal(r[0].title, 'B');
	});

	test('!== number', () => {
		const r = query(data, '$.store.books[?(@.price !== 8.95)]');
		assert.equal(r.length, 2);
	});

	test('> number', () => {
		const r = query(data, '$.store.books[?(@.price > 10)]');
		assert.equal(r.length, 1);
		assert.equal(r[0].title, 'B');
	});

	test('>= number', () => {
		const r = query(data, '$.store.books[?(@.price >= 8.95)]');
		assert.equal(r.length, 2);
	});

	test('< number', () => {
		const r = query(data, '$.store.books[?(@.price < 8.95)]');
		assert.equal(r.length, 1);
		assert.equal(r[0].title, 'C');
	});

	test('<= number', () => {
		const r = query(data, '$.store.books[?(@.price <= 8.95)]');
		assert.equal(r.length, 2);
	});

	test('== null', () => {
		const r = query(data, '$.items[?(@.extra == null)]');
		assert.equal(r.length, 1);
		assert.equal(r[0].id, 3);
	});

	test('== true', () => {
		const r = query(data, '$.store.books[?(@.available == true)]');
		assert.equal(r.length, 2);
	});

	test('!= undefined — property exists', () => {
		const r = query(data, '$.items[?(@.extra != undefined)]');
		assert.equal(r.length, 1);
		assert.equal(r[0].id, 3);
	});

	test('== undefined — property missing', () => {
		const r = query(data, '$.items[?(@.extra == undefined)]');
		assert.equal(r.length, 2);
	});
});

// ─── Truthy / falsy filters ───────────────────────────────────────────────────

describe('filter: truthy / falsy', () => {
	test('truthy — property exists and is truthy', () => {
		const r = query(data, '$.items[?(@.tags)]');
		assert.equal(r.length, 2);
	});

	test('truthy — null value is falsy', () => {
		assert.deepEqual(query(data, '$.items[?(@.extra)]'), []);
	});

	test('! negation', () => {
		const r = query(data, '$.store.books[?(!@.available)]');
		assert.equal(r.length, 1);
		assert.equal(r[0].title, 'B');
	});
});

// ─── Logical operators ────────────────────────────────────────────────────────

describe('filter: logical operators', () => {
	test('&&', () => {
		const r = query(data, '$.store.books[?(@.available && @.price < 10)]');
		assert.equal(r.length, 2); // A (8.95) and C (5.99)
	});

	test('||', () => {
		const r = query(data, '$.store.books[?(@.price < 6 || @.price > 12)]');
		assert.equal(r.length, 2); // C (5.99) and B (12.99)
	});

	test('() grouping', () => {
		// available AND (price < 6 OR price > 10)  →  only C qualifies
		const r = query(data, '$.store.books[?(@.available && (@.price < 6 || @.price > 10))]');
		assert.equal(r.length, 1);
		assert.equal(r[0].title, 'C');
	});

	test('!( ) negation of group', () => {
		const r = query(data, '$.store.books[?(!(@.price > 10))]');
		assert.equal(r.length, 2); // A and C
	});
});

// ─── Word operators ───────────────────────────────────────────────────────────

describe('filter: word operators', () => {
	test('like_regex', () => {
		const r = query(data, '$.store.books[?(@.author like_regex "^J")]');
		assert.equal(r.length, 2); // John, Jane
	});

	test('like_regex with flag "i" (case-insensitive)', () => {
		const r = query(data, '$.store.books[?(@.author like_regex "^j" flag "i")]');
		assert.equal(r.length, 2);
	});

	test('starts_with', () => {
		const r = query(data, '$.store.books[?(@.author starts_with "Jo")]');
		assert.equal(r.length, 1);
		assert.equal(r[0].author, 'John');
	});

	test('ends_with', () => {
		const r = query(data, '$.store.books[?(@.author ends_with "ob")]');
		assert.equal(r.length, 1);
		assert.equal(r[0].author, 'Bob');
	});

	test('includes (substring)', () => {
		const r = query(data, '$.store.books[?(@.author includes "oh")]');
		assert.equal(r.length, 1);
		assert.equal(r[0].author, 'John');
	});

	test('contains (array membership)', () => {
		const r = query(data, '$.items[?(@.tags contains "a")]');
		assert.equal(r.length, 1);
		assert.equal(r[0].id, 1);
	});

	test('contains (shared tag)', () => {
		const r = query(data, '$.items[?(@.tags contains "b")]');
		assert.equal(r.length, 2);
	});
});

// ─── Recursive descent in filter path ────────────────────────────────────────

describe('filter: @.. recursive lookup', () => {
	test('@..field matches nested value', () => {
		const d = {items: [{info: {status: 'ok'}}, {info: {status: 'fail'}}]};
		const r = query(d, '$.items[?(@..status == "ok")]');
		assert.equal(r.length, 1);
	});

	test('@..field on deeply nested', () => {
		const d = {
			widgets: [
				{data: {meta: {type: 'card'}}},
				{data: {meta: {type: 'list'}}},
			],
		};
		const r = query(d, '$.widgets[?(@..type == "card")]');
		assert.equal(r.length, 1);
	});
});

// ─── Wildcard + filter (wildcard_filter) ─────────────────────────────────────

describe('wildcard + filter (combined token)', () => {
	test('[*][?(@.x)] on array', () => {
		const d = [{x: 1}, {x: 0}, {x: 2}];
		const r = query(d, '$[*][?(@.x)]');
		assert.equal(r.length, 2);
	});

	test('.*[?(...)] on object iterates entries', () => {
		const d = {a: {v: 1}, b: {v: 2}, c: {v: 3}};
		const r = query(d, '$.*[?(@.v > 1)]');
		assert.equal(r.length, 2);
	});
});

// ─── @key filter ──────────────────────────────────────────────────────────────

describe('filter: @key', () => {
	test('@key == on object via $.*', () => {
		const r = query({foo: 1, bar: 2}, '$.*[?(@key == "foo")]');
		assert.deepEqual(r, [1]);
	});

	test('@key starts_with', () => {
		const r = query({fooA: 1, fooB: 2, other: 3}, '$.*[?(@key starts_with "foo")]');
		assert.equal(r.length, 2);
	});

	test('@key ends_with', () => {
		const r = query({aKey: 1, bKey: 2, other: 3}, '$.*[?(@key ends_with "Key")]');
		assert.equal(r.length, 2);
	});

	test('@key in recursive wildcard $..*', () => {
		// recursive_filter (gatherFiltered) only visits object nodes, so values must be objects
		const d = {a: {target: {v: 42}}, target: {v: 1}};
		const r = query(d, '$..*[?(@key == "target")]');
		assert.equal(r.length, 2);
		assert.ok(r.some(x => x.v === 1));
		assert.ok(r.some(x => x.v === 42));
	});

	test('@key like_regex', () => {
		const d = {usr_alice: 1, usr_bob: 2, admin: 3};
		const r = query(d, '$.*[?(@key like_regex "^usr_")]');
		assert.equal(r.length, 2);
	});
});

// ─── Glob keys ────────────────────────────────────────────────────────────────

describe('glob keys', () => {
	test('trailing glob .prefix* on object', () => {
		const r = query(data, '$.prefix*');
		assert.equal(r.length, 2);
		assert.ok(r.includes(1));
		assert.ok(r.includes(2));
	});

	test('leading glob .*Key on object', () => {
		const r = query(data, '$.*Key');
		assert.ok(r.includes(3)); // otherKey
	});

	test('surrounding glob .*fix* matches prefix and suffix', () => {
		const d = {prefix: 1, suffix: 2, other: 3};
		const r = query(d, '$.*fix*');
		assert.equal(r.length, 2);
	});

	test('? matches exactly one character', () => {
		const d = {ab: 1, abc: 2, a: 3, abcd: 4};
		const r = query(d, '$.a?');
		assert.deepEqual(r, [1]); // only 'ab' (a + exactly one char)
	});

	test('recursive glob ..prefix*', () => {
		const d = {child: {prefixFoo: 10, prefixBar: 20}, prefixBaz: 30};
		const r = query(d, '$..prefix*');
		assert.equal(r.length, 3);
		assert.ok(r.includes(10));
		assert.ok(r.includes(20));
		assert.ok(r.includes(30));
	});

	test('glob key in filter path @.a*', () => {
		const d = [{alpha: 'x', beta: 'y'}, {beta: 'z'}];
		// @.a* matches keys starting with 'a' inside each item
		const r = query(d, '$[?(@.a* == "x")]');
		assert.equal(r.length, 1);
		assert.equal(r[0].alpha, 'x');
	});
});

// ─── compile() ────────────────────────────────────────────────────────────────

describe('compile() and pre-compiled paths', () => {
	test('compile returns a non-empty array', () => {
		const path = compile('$.a.b');
		assert.ok(Array.isArray(path));
		assert.ok(path.length > 0);
	});

	test('compiled path produces same result as string', () => {
		const pathStr = '$.store.books[?(@.price > 10)]';
		const compiled = compile(pathStr);
		assert.deepEqual(query(data, pathStr), query(data, compiled));
	});

	test('compiled path is reusable across multiple calls', () => {
		const path = compile('$..price');
		assert.deepEqual(query(data, path), query(data, path));
		assert.equal(query(data, path).length, 4);
	});

	test('compile is idempotent', () => {
		const a = compile('$..books[*].title');
		const b = compile('$..books[*].title');
		assert.deepEqual(
			query(data, a),
			query(data, b),
		);
	});
});

// ─── Edge cases ───────────────────────────────────────────────────────────────

describe('edge cases', () => {
	test('$ alone returns [data]', () => {
		const d = {x: 1};
		assert.deepEqual(query(d, '$'), [d]);
	});

	test('null data returns []', () => {
		assert.deepEqual(query(null, '$.a'), []);
	});

	test('undefined data returns []', () => {
		assert.deepEqual(query(undefined, '$.a'), []);
	});

	test('path with no matches returns []', () => {
		assert.deepEqual(query(data, '$.store.books[?(@.price > 1000)]'), []);
	});

	test('chained recursive descent', () => {
		const d = {a: {b: {c: {d: 99}}}};
		assert.deepEqual(query(d, '$..d'), [99]);
	});

	test('filter on non-array object node tests node itself', () => {
		// single object node after ..value — filter tests the object, not its children
		const d = {value: {type: 'card', label: 'Click'}};
		const r = query(d, '$..value[?(@.type == "card")]');
		assert.equal(r.length, 1);
		assert.equal(r[0].label, 'Click');
	});

	test('$..b[?(@..d == "e")].d — filter tests collected nodes, not their children', () => {
		// $..b collects three nodes: {b:{b:'c',d:'e'}}, {b:'c',d:'e'}, and the string 'c'.
		// [?(@..d == 'e')] is applied to each collected node itself (non-array semantics):
		//   - {b:{b:'c',d:'e'}} — @..d recurses and finds 'e' → passes; but node has no .d key
		//   - {b:'c',d:'e'}    — @..d = 'e' directly       → passes; .d = 'e'
		//   - 'c'              — skipped (not an object)
		// So the final .d step yields exactly one result.
		const d = {a: {b: {b: {b: 'c', d: 'e'}}}};
		assert.deepEqual(query(d, '$..b[?(@..d == "e")].d'), ['e']);
	});

	test('array of mixed nulls — wildcard skips null entries', () => {
		// By design: wildcard (and recursive wildcard) skip null/undefined values
		assert.deepEqual(query([1, null, 2, null, 3], '$[*]'), [1, 2, 3]);
	});
});

// ─── Mixed direct + recursive in filter path ──────────────────────────────────

describe('filter: mixed direct and recursive path steps', () => {
	test('@.a..b — direct then recursive descent', () => {
		// .a steps into the 'a' key; ..b then collects all 'b' values anywhere inside
		const d = [
			{a: {b: 1, deep: {b: 2}}}, // has b=1 (direct) and b=2 (nested)
			{a: {b: 3}},               // has b=3 only
			{x: 1},                    // no 'a' key → no match
		];
		assert.equal(query(d, '$[?(@.a..b == 1)]').length, 1); // first item
		assert.equal(query(d, '$[?(@.a..b == 2)]').length, 1); // first item (deep)
		assert.equal(query(d, '$[?(@.a..b == 3)]').length, 1); // second item
		assert.equal(query(d, '$[?(@.a..b == 99)]').length, 0);
	});

	test('@.a..b.c — direct, recursive, direct chain', () => {
		const d = [
			{a: {deep: {b: {c: 'found'}}}},  // a → deep.b.c = 'found'
			{a: {b: {c: 'other'}}},           // a → b.c = 'other'
			{z: 1},                           // no 'a'
		];
		assert.equal(query(d, '$[?(@.a..b.c == "found")]').length, 1);
		assert.equal(query(d, '$[?(@.a..b.c == "other")]').length, 1);
		assert.equal(query(d, '$[?(@.a..b.c == "missing")]').length, 0);
	});

	test('@..a.b — recursive then direct', () => {
		// ..a collects all 'a' values anywhere; .b then steps into each
		const d = [
			{nested: {a: {b: 5}}},  // a is 2 levels deep
			{a: {b: 10}},           // a is direct
			{x: {a: {b: 1}}},      // a is inside x
		];
		const r = query(d, '$[?(@..a.b > 4)]');
		assert.equal(r.length, 2); // b=5 and b=10 qualify
	});

	test('@.a..b combined with comparison on multi-valued result', () => {
		// @.a..b may yield multiple values; filter passes if ANY value matches
		const node = {a: {b: 10, sub: {b: 20}}};
		const [matched] = query([node], '$[?(@.a..b > 15)]'); // 20 > 15
		assert.ok(matched !== undefined);
		const none = query([node], '$[?(@.a..b > 25)]'); // neither 10 nor 20
		assert.equal(none.length, 0);
	});
});

// ─── Glob in filter path ──────────────────────────────────────────────────────

describe('filter: glob in path steps', () => {
	test('@.a* — trailing glob on direct step', () => {
		// matches all keys starting with 'a' in the node
		const d = [
			{author: 'Alice', age: 30, name: 'Bob'}, // author and age match 'a*'
			{name: 'Carol', city: 'NY'},              // no 'a*' keys
		];
		assert.equal(query(d, '$[?(@.a* == "Alice")]').length, 1);
		assert.equal(query(d, '$[?(@.a* == 30)]').length, 1);  // age matches
		assert.equal(query(d, '$[?(@.a* == "Carol")]').length, 0);
	});

	test('@.a..b* — direct then recursive glob descent', () => {
		// .a steps in; ..b* recursively collects all keys matching 'b*'
		const d = [
			{a: {bar: 10, deep: {baz: 20}}},  // bar and baz both match b*
			{a: {car: 5,  deep: {cat: 8}}},   // car/cat don't match b*
		];
		// 20 > 15 is true for item 0
		assert.equal(query(d, '$[?(@.a..b* > 15)]').length, 1);
		assert.equal(query(d, '$[?(@.a..b* > 5)]').length, 1);  // 10 or 20 > 5
		assert.equal(query(d, '$[?(@.a..b* > 50)]').length, 0);
	});

	test('@..b*.c — recursive glob descent then direct step', () => {
		// ..b* recursively collects values of keys matching 'b*'; .c steps into each
		const d = [
			{bar: {c: 'x'}},           // bar matches b*, .c = 'x'
			{deep: {baz: {c: 'y'}}},   // baz found recursively, .c = 'y'
			{foo: {c: 'z'}},           // no b* key anywhere → no match
		];
		assert.equal(query(d, '$[?(@..b*.c == "x")]').length, 1);
		assert.equal(query(d, '$[?(@..b*.c == "y")]').length, 1);
		assert.equal(query(d, '$[?(@..b*.c == "z")]').length, 0);
		// word operator on the result
		assert.equal(query(d, '$[?(@..b*.c starts_with "x")]').length, 1);
	});

	test('@.a*..*b*.c — glob direct, glob recursive, direct', () => {
		// a* → keys starting with 'a'; *b* → keys containing 'b' anywhere inside; .c direct
		const d = [
			{alpha: {xbar: {c: 1}, nested: {foobar: {c: 2}}}}, // a*→alpha; *b*→xbar,foobar → c=[1,2]
			{beta:  {xbar: {c: 3}}},                            // 'beta' doesn't match a*
			{alpha: {other: {c: 9}}},                           // a* ok; no *b* keys → c=[]
		];
		// item 0 has c values [1,2]; matches == 1 and == 2
		assert.equal(query(d, '$[?(@.a*..*b*.c == 1)]').length, 1);
		assert.equal(query(d, '$[?(@.a*..*b*.c == 2)]').length, 1);
		// item 1 skipped (no a* key); item 2 has no *b* key
		assert.equal(query(d, '$[?(@.a*..*b*.c == 3)]').length, 0);
		assert.equal(query(d, '$[?(@.a*..*b*.c == 9)]').length, 0);
	});

	test('@.*a..b* — leading glob then recursive glob', () => {
		// *a → keys ending with 'a'; inside each, b* keys recursively
		const d = [
			{data: {bar: 42, deep: {box: 7}}},  // 'data' ends with 'a'; bar/box match b*
			{meta: {baz: 99}},                  // 'meta' ends with 'a'; baz matches b*
			{info: {bar: 5}},                   // 'info' does NOT end with 'a'
		];
		assert.equal(query(d, '$[?(@.*a..b* == 42)]').length, 1);
		assert.equal(query(d, '$[?(@.*a..b* == 99)]').length, 1);
		assert.equal(query(d, '$[?(@.*a..b* == 5)]').length, 0); // 'info' excluded
	});
});
