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
			await h.p.locator("[data-testid=data-sets] button").first().click();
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
			const p = h.p;
			await stage(h, "translate");
			await p.fill("[data-testid=setup-source]", "en");
			await p.fill("[data-testid=setup-target]", "de");
			await p.click("[data-testid=setup-languages]");
			const rows = p.locator("[data-testid=strings-row]");
			await rows.first().waitFor();
			// Paste back a few translations by their numbers.
			await h.ctx.grantPermissions(["clipboard-read", "clipboard-write"]);
			await p.click("[data-testid=copy-missing]");
			await p.click("[data-testid=paste-translations]");
			const german = [
				"Gießerei",
				"2 {icon:steel}-Symbole",
				"<b>Aktion:</b> gib 1 {icon:energy} aus und erhalte 2 {icon:steel}. Wenn du ein Gebäude spielst, erhalte 1 {icon:gold}.",
				"Fusionsreaktor",
				"Erhöhe deine {icon:energy}-Produktion um <b>3</b>. Ziehe 1 {icon:card}.",
				"Nachtmarkt",
			];
			await p.locator("[data-testid=transfer-text]").fill(german.map((t, i) => `${i + 1}. ${t}`).join("\n"));
			await p.click("[data-testid=transfer-apply]");
			await rows.first().click();
			await p.waitForTimeout(2500);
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
