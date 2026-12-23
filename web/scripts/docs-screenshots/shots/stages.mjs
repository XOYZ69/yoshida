// The stages besides Design (Project, Data, Translate, Review) and a component
// edited inside a design that includes it. Forge example, except where noted.

/** Switches to a stage and waits for its content. */
async function stage(h, name) {
	await h.p.click(`[data-stage=${name}]`);
	await h.p.locator(`[data-testid=stage-${name}]`).waitFor();
}

/** Waits until every thumbnail on screen is drawn. */
async function thumbs(p, root) {
	await p.waitForFunction(
		(sel) => {
			const imgs = [...document.querySelectorAll(`${sel} img`)];
			return imgs.length > 0 && imgs.every((i) => i.complete && i.naturalWidth > 0);
		},
		root,
		{ timeout: 30000 },
	);
	await p.waitForTimeout(1500);
}

/** Sets up German on the Translate stage and pastes a few translations. */
async function translated(h) {
	const p = h.p;
	await stage(h, "translate");
	await p.fill("[data-testid=setup-source]", "en");
	await p.fill("[data-testid=setup-target]", "de");
	await p.click("[data-testid=setup-languages]");
	await p.locator("[data-testid=strings-row]").first().waitFor();
	await h.ctx.grantPermissions(["clipboard-read", "clipboard-write"]);
	await paste(p, [
		"Gießerei",
		"2 {icon:steel}-Symbole",
		"<b>Aktion:</b> gib 1 {icon:energy} aus und erhalte 2 {icon:steel}. Wenn du ein Gebäude spielst, erhalte 1 {icon:gold}.",
		"Fusionsreaktor",
		"Erhöhe deine {icon:energy}-Produktion um <b>3</b>. Ziehe 1 {icon:card}.",
		"Nachtmarkt",
	]);
}

/** Pastes translations into the language shown, by the numbers of its missing texts. */
async function paste(p, texts) {
	await p.click("[data-testid=copy-missing]");
	await p.click("[data-testid=paste-translations]");
	await p.locator("[data-testid=transfer-text]").fill(texts.map((t, i) => `${i + 1}. ${t}`).join("\n"));
	await p.click("[data-testid=transfer-apply]");
}

export const shots = [
	{
		name: "editor-project",
		page: "builder-project.md",
		alt: "The Project stage: every design and set with card counts, review progress and checks",
		project: "forge",
		async run(h) {
			await stage(h, "project");
			await h.p.click("[data-testid=project-check-all]");
			await h.p.locator("[data-testid=project-check-all]").waitFor({ timeout: 30000 });
			await h.p.locator("[data-testid=project-row-set]").first().click();
		},
	},
	{
		name: "editor-data",
		page: "builder-data.md",
		alt: "The Data stage: the cards of a set in a grid, with the current card and its review beside it",
		project: "forge",
		async run(h) {
			await stage(h, "data");
			await h.p.locator("[data-testid=data-sets] button.row").first().click();
			await h.p.waitForTimeout(1500);
		},
	},
	{
		name: "editor-import",
		page: "builder-data.md",
		alt: "The import preview: columns mapped to params, new and changed cards and a cell with a problem",
		async run(h) {
			await stage(h, "data");
			await h.p.click("[data-testid=import-cards]");
			const box = h.p.locator("[data-testid=import-paste]");
			await box.fill("id\tsuit\trank\nAS\thearts\t1\nX1\tclubs\t5\nX2\tstars\t3");
			await box.press("Control+Enter");
			await h.p.locator("[data-testid=import-preview]").waitFor();
		},
	},
	{
		name: "editor-translate",
		page: "translation.md",
		alt: "The Translate stage: each text beside its German string, and the card in both languages",
		project: "forge",
		async run(h) {
			await translated(h);
			await h.p.locator("[data-testid=strings-row]").first().click();
			await h.p.waitForTimeout(2500);
		},
	},
	{
		name: "editor-translate-grid",
		page: "translation.md",
		alt: "The Translate stage with the preview as a grid: the card in English, German, French and Spanish",
		project: "forge",
		async run(h) {
			const p = h.p;
			await translated(h);
			const add = p.locator("[data-testid=language-add]");
			for (const [code, texts] of [
				["fr", ["Fonderie", "2 symboles {icon:steel}", "<b>Action :</b> dépensez 1 {icon:energy} pour gagner 2 {icon:steel}. Quand vous jouez un bâtiment, gagnez 1 {icon:gold}."]],
				["es", ["Fundición", "2 símbolos {icon:steel}", "<b>Acción:</b> gasta 1 {icon:energy} para ganar 2 {icon:steel}. Cuando juegues un edificio, gana 1 {icon:gold}."]],
			]) {
				await add.fill(code);
				await add.press("Enter");
				await p.click(`[data-testid=language-${code}]`);
				await p.waitForTimeout(400);
				await paste(p, texts);
			}
			await p.click("[data-testid=language-de]");
			await p.locator("[data-testid=strings-row]").first().click();
			await p.click("[data-testid=preview-layout-grid]");
			await p.waitForTimeout(3500);
		},
	},
	{
		name: "editor-review",
		page: "qa-review.md",
		alt: "The Review stage: every card as a thumbnail with its status, and the current card large",
		async run(h) {
			const p = h.p;
			await stage(h, "review");
			await thumbs(p, "[data-testid=stage-review]");
			await p.keyboard.press("a");
			await p.keyboard.press("j");
			await p.waitForTimeout(400);
			await p.keyboard.press("a");
			await p.keyboard.press("j");
			await p.waitForTimeout(400);
			await p.keyboard.press("n");
			await p.keyboard.press("j");
			await p.evaluate(() => document.activeElement?.blur());
			await thumbs(p, "[data-testid=stage-review]");
			await p.waitForTimeout(2000);
		},
	},
	{
		name: "editor-settings",
		page: "builder-project.md",
		alt: "The settings window on its User tab: theme, saturation, layer colours, set lists and quick export buttons",
		async run(h) {
			await h.p.keyboard.press("Control+,");
			const win = h.p.locator("[data-testid=settings-window]");
			await win.waitFor();
			// Tall enough for every category.
			const grip = h.p.getByRole("button", { name: "Resize the window" });
			for (let i = 0; i < 5; i++) await grip.press("Shift+ArrowDown");
			await h.p.evaluate(() => document.activeElement?.blur());
			return h.clipOf(h.p.locator("[role=dialog]").filter({ has: win }), 16);
		},
	},
	{
		name: "editor-component-host",
		page: "builder-components.md",
		alt: "A component edited inside a design that includes it, with the names it takes from that design",
		project: "forge",
		async run(h) {
			const p = h.p;
			await p.click('button[aria-label="Design file"]');
			await p.locator('[role=option]:has-text("Effect row")').click();
			await p.locator("[data-testid=component-host]").waitFor();
			await p.locator(".tree .row").first().click();
			await p.waitForTimeout(1500);
		},
	},
];
