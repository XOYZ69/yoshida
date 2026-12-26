// Draft translations (src/lib/translate/drafts.ts) without a browser: which
// addresses are allowed, what a request holds, how answers are read, drafts
// refused when they lose markup, icons or `{…}`, errors in words, the key
// kept out of them, cancel, and the marks. `fetch` is a fake: nothing is
// sent anywhere.
//
//   node --experimental-strip-types tests/drafts.mjs

import {
	batches,
	fetchDrafts,
	fingerprint,
	keyProblem,
	readAnswer,
	readEndpoint,
	readMarks,
	requestBody,
	tokensOf,
	tokenTrouble,
} from "../src/lib/translate/drafts.ts";

let failed = 0;
const ok = (name, cond, extra = "") => {
	if (!cond) failed++;
	console.log(`${cond ? "PASS" : "FAIL"} ${name} ${extra}`);
};
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// ------------------------------------------------------------ addresses

for (const [typed, url, local] of [
	[
		"http://localhost:11434/v1",
		"http://localhost:11434/v1/chat/completions",
		true,
	],
	[
		" http://127.0.0.1:8080/v1/ ",
		"http://127.0.0.1:8080/v1/chat/completions",
		true,
	],
	["http://[::1]:1234/v1", "http://[::1]:1234/v1/chat/completions", true],
	[
		"https://api.example.com/v1/chat/completions",
		"https://api.example.com/v1/chat/completions",
		false,
	],
]) {
	const e = readEndpoint(typed);
	ok(`${typed} is an address`, e.url === url && e.local === local, e.url);
}
for (const typed of [
	"",
	"localhost:11434/v1",
	"http://api.example.com/v1",
	"http://192.168.0.5:11434/v1",
	"http://0.0.0.0:11434/v1",
	"http://localhost.example.com/v1",
	"http://127.0.0.1.example.com/v1",
	"http://localhost@example.com/v1",
	"https://user:pw@example.com/v1",
	"https://example.com/v1?key=abc",
	"ftp://localhost/v1",
	"javascript:alert(1)",
])
	ok(
		`${typed || "(empty)"} is refused`,
		readEndpoint(typed).url === "" && readEndpoint(typed).problem !== "",
	);
ok("a plain key is good, and none", !keyProblem("sk-abc_1") && !keyProblem(""));
ok("a key with a line break is not", !!keyProblem("sk\nX: y"));

// ------------------------------------------------------------ what must survive

ok(
	"tags, icons, holes and literal braces",
	same(tokensOf("<b>2 {icon:gold}</b> {n + 1} {{x}} {a == '}' ? 1 : 2} <3"), [
		"<b>",
		"{icon:gold}",
		"</b>",
		"{n + 1}",
		"{{",
		"}}",
		"{a == '}' ? 1 : 2}",
	]),
	JSON.stringify(tokensOf("<b>2 {icon:gold}</b> {n + 1} {{x}} <3")),
);
ok(
	"moved around is fine",
	!tokenTrouble("Gain <b>2</b> {icon:gold}", "{icon:gold} <b>2</b> erhalten"),
);
for (const [source, draft, why] of [
	["Gain <b>2</b>", "Erhalte 2", /lost <b> <\/b>/],
	["Pay {icon:gold}", "Zahle {icon:Gold}", /lost .*added/],
	["{count} left", "{Anzahl} übrig", /lost \{count\}/],
	["{n} and {n}", "{n}", /lost \{n\}/],
	["Go", "<i>Los</i>", /added/],
	["A brace {", "Eine Klammer", /lost/],
	["<b>A</b> b", "</b>A<b> b", /order/],
	["<b>a <i>b</i></b>", "<b>a <i>b</b></i>", /order/],
])
	ok(
		`${draft} is refused`,
		why.test(tokenTrouble(source, draft)),
		tokenTrouble(source, draft),
	);

// ------------------------------------------------------------ request and answer

const body = JSON.parse(requestBody("m", "de", "pt-BR", ["Apfel", "Birne"]));
ok(
	"a request has the model, the instructions and the texts",
	body.model === "m" &&
		body.messages.length === 2 &&
		body.messages[1].content === '{"1":"Apfel","2":"Birne"}' &&
		/German \(de\) to .*\(pt-BR\)/.test(body.messages[0].content),
);
const read = (s) => [...(readAnswer(s) ?? [["null"]])];
ok("a plain answer", same(read('{"1":"Apple"}'), [[1, "Apple"]]));
ok(
	"a fence and words around it",
	same(read('Sure:\n```json\n{"1":"Apple"}\n```'), [[1, "Apple"]]),
);
ok(
	"thinking is passed over",
	same(read('<think>{"1":"no"}</think>{"1":"Apple"}'), [[1, "Apple"]]),
);
ok(
	"what is not text is left out",
	same(read('{"1":3,"x":"y","2":"b"}'), [[2, "b"]]),
);
ok(
	"no object, no answer",
	["Apple", '{"1":"App', "[1]"].every((s) => readAnswer(s) === null),
);
ok(
	"requests of 20 texts or 3000 characters",
	same(
		batches(Array(45).fill("a")).map((b) => b.length),
		[20, 20, 5],
	) &&
		same(
			batches(["x".repeat(4000), "a", "b"]).map((b) => b.length),
			[1, 2],
		),
);

// ------------------------------------------------------------ the whole run, with a fake fetch

const KEY = "sk-fake-123";
const endpoint = readEndpoint("https://llm.example.com/v1");
const answer = (o) =>
	new Response(
		JSON.stringify({
			choices: [
				{ message: { content: typeof o === "string" ? o : JSON.stringify(o) } },
			],
		}),
	);
async function run(texts, reply, more = {}) {
	const calls = [];
	const r = await fetchDrafts({
		endpoint,
		model: "m",
		key: KEY,
		source: "de",
		target: "en",
		texts,
		signal: new AbortController().signal,
		fetch: async (url, init) => {
			calls.push({ url, init });
			return reply(
				JSON.parse(JSON.parse(init.body).messages[1].content),
				calls.length,
			);
		},
		...more,
	});
	return { ...r, calls };
}
const upper = (o) =>
	Object.fromEntries(Object.entries(o).map(([k, v]) => [k, `${v}!`]));

let r = await run(["Apfel", "<b>Zwei</b>", "Drei"], () =>
	answer({ 1: "Apple", 2: "Two" }),
);
ok(
	"good drafts are kept, broken and missing ones flagged",
	r.drafts.get("Apfel") === "Apple" &&
		r.drafts.size === 1 &&
		/lost/.test(r.flagged[0].why) &&
		/no translation/.test(r.flagged[1].why),
	JSON.stringify(r.flagged),
);
const { init, url } = r.calls[0];
ok(
	"the key is in the header only, for the set address",
	url === endpoint.url &&
		init.headers.Authorization === `Bearer ${KEY}` &&
		!init.body.includes(KEY) &&
		init.redirect === "manual" &&
		init.credentials === "omit",
);
r = await run(["a"], () => answer({ 1: "b" }), { key: "" });
ok("no key, no header", !("Authorization" in r.calls[0].init.headers));

const seen = [];
r = await run(
	Array.from({ length: 45 }, (_, i) => `Text ${i}`),
	(o) => answer(upper(o)),
	{ onprogress: (d, t) => seen.push(`${d}/${t}`) },
);
ok(
	"progress over the requests",
	r.calls.length === 3 &&
		r.drafts.size === 45 &&
		same(seen, ["0/45", "20/45", "40/45", "45/45"]),
	seen.join(" "),
);

for (const [status, reply, want] of [
	[
		401,
		{ error: { message: `Incorrect API key provided: ${KEY}` } },
		/check the API key.*\[API key\]/,
	],
	[404, { error: "model 'm' not found" }, /404.*model 'm' not found/],
	[429, {}, /quota/],
	[500, "oops", /failed \(500\)/],
	[400, { message: "bad" }, /did not take.*bad/],
]) {
	r = await run(["a"], () => new Response(JSON.stringify(reply), { status }));
	ok(
		`${status} in words, without the key`,
		want.test(r.error) && !r.error.includes(KEY),
		r.error,
	);
}
r = await run(["a"], () => Promise.reject(new TypeError("Failed to fetch")));
ok("no answer: running? CORS?", /not running.*CORS/.test(r.error), r.error);
r = await run(
	["a"],
	() =>
		new Response(null, {
			status: 302,
			headers: { Location: "https://x.example" },
		}),
);
ok("a redirect is not followed", /not followed/.test(r.error), r.error);
r = await run(["a"], () => new Response("<html>"));
ok("another kind of server", /chat completions/.test(r.error), r.error);
r = await run(
	Array.from({ length: 100 }, (_, i) => `Text ${i}`),
	() => answer("I cannot do that"),
);
ok(
	"a model that never answers in the form is given up",
	r.calls.length === 2 && /another model/.test(r.error),
	r.error,
);
const control = new AbortController();
r = await run(
	Array.from({ length: 45 }, (_, i) => `Text ${i}`),
	(o, n) => {
		if (n < 2) return answer(upper(o));
		control.abort();
		throw control.signal.reason;
	},
	{ signal: control.signal },
);
ok(
	"a cancel keeps what came before it",
	r.cancelled && !r.error && r.drafts.size === 20,
);

// ------------------------------------------------------------ marks

ok(
	"fingerprints tell texts apart",
	new Set(["", "a", "b", "ab", "ba", "Apple", "apple"].map(fingerprint))
		.size === 7,
);
ok(
	"stored marks: only what they can be",
	same(readMarks({ en: { "/a": "x", "/b": 3 }, fr: [], de: {} }), {
		en: { "/a": "x" },
	}) && same(readMarks(null), {}),
);

if (failed) {
	console.error(`${failed} failed`);
	process.exit(1);
}
console.log("all passed");
