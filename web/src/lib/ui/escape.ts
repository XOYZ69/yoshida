// The keyboard side of a floating window: the focus goes into it when it
// opens and back when it closes, and Esc closes it, also when nothing has
// the focus. An open list, menu or dialog over it takes Esc first.

/** `use:closeOnEscape={{ close, first }}` on the window's content; `first` picks what gets the focus. */
export function closeOnEscape(
	node: HTMLElement,
	{ close, first }: { close: () => void; first: string },
) {
	const was = document.activeElement as HTMLElement | null;
	node.querySelector<HTMLElement>(first)?.focus();

	function onkeydown(e: KeyboardEvent) {
		// What was over the window and just closed on this key has handled it.
		if (e.key !== "Escape" || e.defaultPrevented) return;
		const at = document.activeElement;
		if (at && at !== document.body && !at.closest(".win")?.contains(node))
			return;
		if (
			document.querySelector(
				'[aria-modal="true"], [role="menu"], .pop [role="listbox"], [role="dialog"][aria-label="Color picker"]',
			)
		)
			return;
		e.preventDefault();
		e.stopPropagation();
		close();
	}
	window.addEventListener("keydown", onkeydown, true);
	return {
		destroy() {
			window.removeEventListener("keydown", onkeydown, true);
			if (was?.isConnected) was.focus();
		},
	};
}
