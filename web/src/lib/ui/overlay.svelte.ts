// Themed replacements for the browser's prompt(), confirm() and context
// menus. Components call these functions; DialogHost and MenuHost (mounted
// once in App) draw them.

import type { IconName } from "./Icon.svelte";

export type DialogRequest =
	| {
			kind: "text";
			title: string;
			message?: string;
			value: string;
			placeholder?: string;
			confirm: string;
			validate?: (v: string) => string;
			/** Check boxes under the field; the dialog sets `checked` when it is confirmed. */
			checks?: DialogCheck[];
			checksTitle?: string;
			resolve: (v: string | null) => void;
	  }
	| {
			kind: "confirm";
			title: string;
			message?: string;
			confirm: string;
			/** A second choice next to `confirm`. */
			alt?: string;
			danger: boolean;
			resolve: (ok: boolean | "alt") => void;
	  };

export type DialogCheck = { label: string; detail?: string; checked: boolean };

export type MenuItem =
	| {
			label: string;
			detail?: string;
			shortcut?: string;
			disabled?: boolean;
			danger?: boolean;
			icon?: IconName;
			/** A CSS colour shown as a dot in place of the icon. */
			swatch?: string;
			action: () => void;
	  }
	| {
			/**
			 * A row of colour dots, picked with one click. `color` is a CSS
			 * colour, or null for the "none" dot.
			 */
			swatches: {
				label: string;
				color: string | null;
				current?: boolean;
				action: () => void;
			}[];
			/** What the row sets, for screen readers. */
			label: string;
	  }
	| { separator: true }
	| { heading: string };

export const overlay = $state<{
	dialog: DialogRequest | null;
	menu: { x: number; y: number; items: MenuItem[] } | null;
}>({
	dialog: null,
	menu: null,
});

/** Asks for a line of text. Resolves to null when cancelled. */
export function askText(opts: {
	title: string;
	message?: string;
	value?: string;
	placeholder?: string;
	confirm?: string;
	validate?: (v: string) => string;
	checks?: DialogCheck[];
	checksTitle?: string;
}): Promise<string | null> {
	return new Promise((resolve) => {
		overlay.dialog = {
			kind: "text",
			value: "",
			confirm: "OK",
			...opts,
			resolve,
		};
	});
}

/**
 * Asks for a line of text and a choice of check boxes. Resolves to the
 * text and which boxes are checked, or null when cancelled.
 */
export function askTextChecks(opts: {
	title: string;
	message?: string;
	value?: string;
	placeholder?: string;
	confirm?: string;
	validate?: (v: string) => string;
	checks: DialogCheck[];
	checksTitle?: string;
}): Promise<{ value: string; checked: boolean[] } | null> {
	const checks = opts.checks.map((c) => ({ ...c }));
	return askText({ ...opts, checks } as Parameters<typeof askText>[0]).then(
		(value) =>
			value === null ? null : { value, checked: checks.map((c) => c.checked) },
	);
}

/** Asks a yes/no question. */
export function confirmAction(opts: {
	title: string;
	message?: string;
	confirm?: string;
	danger?: boolean;
}): Promise<boolean> {
	return new Promise((resolve) => {
		overlay.dialog = {
			kind: "confirm",
			confirm: "OK",
			danger: false,
			...opts,
			resolve: (ok) => resolve(ok === true),
		};
	});
}

/** Asks a question with two answers: "confirm", "alt", or null when cancelled. */
export function chooseAction(opts: {
	title: string;
	message?: string;
	confirm: string;
	alt: string;
}): Promise<"confirm" | "alt" | null> {
	return new Promise((resolve) => {
		overlay.dialog = {
			kind: "confirm",
			danger: false,
			...opts,
			resolve: (ok) => resolve(ok === "alt" ? "alt" : ok ? "confirm" : null),
		};
	});
}

export function openMenu(x: number, y: number, items: MenuItem[]) {
	overlay.menu = { x, y, items };
}

export function closeMenu() {
	overlay.menu = null;
}

/**
 * Fixed position for a popup of size (w, h) next to `anchor`: below it if
 * it fits, else above; kept inside the window.
 */
export function placeNear(
	anchor: DOMRect,
	w: number,
	h: number,
	gap = 4,
): { left: number; top: number; maxHeight: number } {
	const vw = window.innerWidth;
	const vh = window.innerHeight;
	const below = vh - anchor.bottom - gap - 8;
	const above = anchor.top - gap - 8;
	const down = h <= below || below >= above;
	const maxHeight = Math.max(120, down ? below : above);
	const top = down
		? anchor.bottom + gap
		: Math.max(8, anchor.top - gap - Math.min(h, maxHeight));
	const left = Math.max(8, Math.min(anchor.left, vw - w - 8));
	return { left, top, maxHeight };
}
