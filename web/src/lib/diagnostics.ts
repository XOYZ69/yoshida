import type { Diagnostic } from "./engine";

/**
 * The diagnostics of a set checked in parts as one list: each problem once,
 * by what `List.add` in src/core/diag.zig goes by.
 */
export function joinDiagnostics(lists: Diagnostic[][]): Diagnostic[] {
	if (lists.length === 1) return lists[0];
	const seen = new Set<string>();
	const out: Diagnostic[] = [];
	for (const d of lists.flat()) {
		const key = JSON.stringify([
			d.code,
			d.line,
			d.col,
			d.file,
			d.path,
			d.message,
			d.card,
		]);
		if (seen.has(key)) continue;
		seen.add(key);
		out.push(d);
	}
	return out;
}
