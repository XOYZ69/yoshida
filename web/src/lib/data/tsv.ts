// Tab-separated text, as spreadsheets put cell ranges on the clipboard:
// cells split by tabs, rows by line breaks; a cell holding a tab, a line
// break or a quote is quoted, with quotes doubled (Excel, LibreOffice and
// Google Sheets all write and read it this way).

/** Reads a copied range. One trailing line break (spreadsheets add it) is not an extra row. */
export function parseTsv(text: string): string[][] {
	const rows: string[][] = [];
	let row: string[] = [];
	let i = 0;
	const n = text.length;
	if (n === 0) return [];
	while (i <= n) {
		let cell = "";
		if (text[i] === '"') {
			// A quoted cell, if a closing quote ends it before a tab or line break.
			let j = i + 1;
			let out = "";
			let closed = false;
			while (j < n) {
				if (text[j] === '"') {
					if (text[j + 1] === '"') {
						out += '"';
						j += 2;
						continue;
					}
					closed = true;
					j++;
					break;
				}
				out += text[j++];
			}
			const next = text[j];
			if (
				closed &&
				(j >= n || next === "\t" || next === "\n" || next === "\r")
			) {
				cell = out;
				i = j;
			} else {
				// A cell that only starts with a quote: taken as written.
				let k = i;
				while (
					k < n &&
					text[k] !== "\t" &&
					text[k] !== "\n" &&
					text[k] !== "\r"
				)
					k++;
				cell = text.slice(i, k);
				i = k;
			}
		} else {
			let k = i;
			while (k < n && text[k] !== "\t" && text[k] !== "\n" && text[k] !== "\r")
				k++;
			cell = text.slice(i, k);
			i = k;
		}
		row.push(cell);
		if (i >= n) {
			rows.push(row);
			break;
		}
		if (text[i] === "\t") {
			i++;
			if (i === n) {
				row.push("");
				rows.push(row);
				break;
			}
			continue;
		}
		// A line break ends the row.
		if (text[i] === "\r" && text[i + 1] === "\n") i += 2;
		else i++;
		rows.push(row);
		row = [];
		if (i >= n) break;
	}
	return rows;
}

const needsQuotes = /[\t\n\r"]/;

/** Writes a range for the clipboard (no line break after the last row, as Google Sheets copies). */
export function writeTsv(rows: string[][]): string {
	return rows
		.map((r) =>
			r
				.map((c) => (needsQuotes.test(c) ? `"${c.replace(/"/g, '""')}"` : c))
				.join("\t"),
		)
		.join("\n");
}
