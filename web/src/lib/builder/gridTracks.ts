// The column tracks of a grid layout (`layout.columns`) as data. Pure: the
// inspector calls these and writes the result back as one edit
// (docs: layer-group.md#layout-grid).

import { type Json, literalNumber } from "../design.ts";

export type TrackKind = "width" | "auto" | "fr";

const frRe = /^(\d+(?:\.\d+)?|\.\d+)fr$/;

/** What a column track is: a width (number or expression), "auto" or a share "<n>fr". */
export function trackKind(t: Json): TrackKind {
	if (t === "auto") return "auto";
	if (typeof t === "string" && frRe.test(t.trim())) return "fr";
	return "width";
}

/** The number of a share ("2.5fr" → "2.5"), or the width as text. */
export function trackText(t: Json): string {
	if (typeof t === "string" && frRe.test(t.trim())) return t.trim().slice(0, -2);
	return t === "auto" ? "" : String(t);
}

/** A track from its kind and the text of its number (an empty share is 1fr). */
export function makeTrack(kind: TrackKind, raw: string): Json {
	const s = raw.trim();
	if (kind === "auto") return "auto";
	if (kind === "fr") {
		const n = literalNumber(s);
		return `${n !== undefined && n > 0 ? n : 1}fr`;
	}
	if (s === "") return 100;
	const n = literalNumber(s);
	return n !== undefined ? n : s;
}

/** The tracks of `columns`; a count gives that many 1fr columns (auto without w). */
export function tracksOf(columns: Json | undefined): Json[] | null {
	if (Array.isArray(columns)) return columns;
	const n = literalNumber(columns);
	if (n === undefined) return null;
	return Array.from({ length: Math.max(1, Math.floor(n)) }, () => "1fr");
}
