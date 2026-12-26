// The editor's place (stage, set, card, layer) as a URL hash and back:
// #/design/<set>/<card>?layer=<layer>. A component shown inside a host
// design adds the host's set: #/design/component:<path>/<card>?host=<set>,
// where the card is one of the host's. Every part is percent-encoded, so
// names and ids may hold any character. A missing part is left out; a card
// without a set keeps an empty set segment (#/data//BAS-092). The Translate
// stage adds its language: #/translate/<set>/<card>?lang=en.

export const STAGES = [
	"project",
	"design",
	"data",
	"translate",
	"review",
] as const;

export type Stage = (typeof STAGES)[number];

export type Place = {
	stage: Stage;
	set?: string;
	/** A card id, unique within its set. */
	card?: string;
	layer?: string;
	/** The set a component (set "component:<path>") is shown in; the card is then the host's. */
	host?: string;
	/** The language shown (a target of the project's languages). */
	lang?: string;
};

const fallback = (): Place => ({ stage: "design" });

// encodeURIComponent throws on half of a surrogate pair.
const encode = (s: string) =>
	encodeURIComponent(s.replace(/\p{Surrogate}/gu, "�"));

export function placeToHash(place: Place): string {
	let hash = `#/${place.stage}`;
	if (place.set || place.card) hash += `/${encode(place.set ?? "")}`;
	if (place.card) hash += `/${encode(place.card)}`;
	const query: string[] = [];
	if (place.host) query.push(`host=${encode(place.host)}`);
	if (place.layer) query.push(`layer=${encode(place.layer)}`);
	if (place.lang) query.push(`lang=${encode(place.lang)}`);
	if (query.length) hash += `?${query.join("&")}`;
	return hash;
}

/** Reads a hash, with or without the "#". Anything unreadable gives the Design stage. */
export function hashToPlace(hash: string): Place {
	const m = /^#?\/([^/?]+)((?:\/[^/?]*){0,2})\/?(?:\?(.*))?$/s.exec(hash);
	const stage = STAGES.find((s) => s === m?.[1]);
	if (!m || !stage) return fallback();
	const place: Place = { stage };
	try {
		const [, set, card] = m[2].split("/");
		if (set) place.set = decodeURIComponent(set);
		if (card) place.card = decodeURIComponent(card);
		// Other query keys are ignored, so later ones do not break old builds.
		for (const pair of (m[3] ?? "").split("&"))
			if (pair.startsWith("layer=") && pair.length > 6)
				place.layer = decodeURIComponent(pair.slice(6));
			else if (pair.startsWith("host=") && pair.length > 5)
				place.host = decodeURIComponent(pair.slice(5));
			else if (pair.startsWith("lang=") && pair.length > 5)
				place.lang = decodeURIComponent(pair.slice(5));
	} catch {
		return fallback();
	}
	return place;
}
