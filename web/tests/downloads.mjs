// Import after playwright in a browser test that waits for downloads: hides
// the browser's save dialog, which automation cannot answer, so files go to
// the downloads as in Firefox and Safari. tests/ui-saveto.mjs covers the dialogs.
import { chromium } from "playwright";

const hide = () => {
	delete window.showSaveFilePicker;
};

const launch = chromium.launch.bind(chromium);
chromium.launch = async (...args) => {
	const browser = await launch(...args);
	for (const make of ["newContext", "newPage"]) {
		const real = browser[make].bind(browser);
		browser[make] = async (...a) => {
			const made = await real(...a);
			await made.addInitScript(hide);
			return made;
		};
	}
	return browser;
};
