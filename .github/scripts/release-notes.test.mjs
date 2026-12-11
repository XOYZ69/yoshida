// node --test .github/scripts/release-notes.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { entries, line, noteLines, parseTitle } from './release-notes.mjs';

const pr = (title, body = '', labels = []) => ({
	number: 88,
	title,
	body,
	labels: labels.map((name) => ({ name })),
	html_url: 'https://github.com/o/r/pull/88',
	user: { login: 'someone' },
});

test('parseTitle reads conventional and branch-style titles', () => {
	assert.deepEqual(parseTitle('feat(web)!: add a ruler'), {
		type: 'feat',
		scope: 'web',
		breaking: true,
		desc: 'add a ruler',
		legacy: false,
	});
	assert.equal(parseTitle('Feat/font explorer').legacy, true);
	assert.equal(parseTitle('Merge dev into master'), null);
});

test('noteLines is empty without a Release notes section', () => {
	assert.deepEqual(noteLines(''), []);
	assert.deepEqual(noteLines(null), []);
	assert.deepEqual(noteLines('## What changed\n\n- a list that is not notes'), []);
	// The template's singular "Release note" section is the Highlights block, not this.
	assert.deepEqual(noteLines('## Release note\n\n```release-note\n- x\n```'), []);
});

test('noteLines reads the bullets up to the next heading', () => {
	const body = [
		'## What changed',
		'- not this one',
		'',
		'## Release notes',
		'<!-- - not a comment either -->',
		'- feat(web): add a ruler',
		'* fix: keep the selection',
		'  after undo',
		'Some prose in between.',
		'```',
		'- not code',
		'```',
		'- plain line',
		'  - nested lines are left out',
		'',
		'## Checklist',
		'- not after the next heading',
	].join('\r\n');
	assert.deepEqual(noteLines(body), ['feat(web): add a ruler', 'fix: keep the selection after undo', 'plain line']);
});

test('a PR without the section keeps its title line', () => {
	const e = entries(pr('feat(web): add a ruler'));
	assert.equal(e.length, 1);
	assert.equal(
		line(e[0]),
		'- **web:** Add a ruler ([#88](https://github.com/o/r/pull/88) by [@someone](https://github.com/someone))',
	);
});

test('section lines replace the title and sort by their own prefix', () => {
	const body = '## Release notes\n- feat(web): add a ruler\n- fix!: rename a field\n- make @name safe <b>';
	const e = entries(pr('chore: merge dev into master', body, ['maintenance']));
	assert.deepEqual(
		e.map((x) => [x.title, x.labels]),
		[
			['feat(web): add a ruler', []],
			['fix!: rename a field', []],
			['chore: merge dev into master', ['maintenance']],
		],
	);
	const by = ' ([#88](https://github.com/o/r/pull/88) by [@someone](https://github.com/someone))';
	assert.deepEqual(e.map(line), [
		'- **web:** Add a ruler' + by,
		'- Rename a field' + by,
		'- Make @​name safe &lt;b>' + by,
	]);
});
