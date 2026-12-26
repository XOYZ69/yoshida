<script lang="ts">
// The head of the left panel while a component is edited: which design it
// is shown in (its host), the names it takes from that host with their
// values, and, when it is shown on its own and cannot be drawn, the names
// nobody gives it, each of which can become one of its params.

import Icon from "../ui/Icon.svelte";
import Select from "../ui/Select.svelte";
import type { Borrowed, Missing } from "./host";

let {
	name,
	ok,
	hosts,
	host,
	hostLabel = "",
	borrowed = [],
	missing = [],
	showValue = () => "",
	onhost,
	onback = null,
	onparam,
	onaddparam,
	onjump,
}: {
	/** The component's name. */
	name: string;
	/** It can be drawn on its own. */
	ok: boolean;
	/** The sets whose design includes it. */
	hosts: { value: string; label: string; detail?: string }[];
	/** The set it is shown in, or "" (on its own). */
	host: string;
	hostLabel?: string;
	/** Names it takes from the host. */
	borrowed?: Borrowed[];
	/** Names it reads that nothing gives it (on its own). */
	missing?: Missing[];
	/** The value of a borrowed name in the host, as one line. */
	showValue?: (b: Borrowed) => string;
	onhost: (set: string) => void;
	/** Back to the host design, with the including group selected. */
	onback?: (() => void) | null;
	/** Makes a borrowed name a param of the component; null when it cannot be one. */
	onparam: ((b: Borrowed) => void) | null;
	onaddparam: (name: string, type: string) => void;
	/** Shows where a missing name is used. */
	onjump: (m: Missing) => void;
} = $props();

const kinds: Record<Borrowed["kind"], string> = {
	param: "param",
	const: "constant",
	function: "function",
	font: "font",
	layer: "layer",
	loop: "loop index",
};
const paramable = (b: Borrowed) =>
	b.kind === "param" || b.kind === "const" || b.kind === "loop";
/** The type picked for each missing name. */
let types = $state<Record<string, string>>({});
</script>

<section class="host" data-testid="component-host" aria-label="Component">
	<div class="head">
		<span class="icon" aria-hidden="true"><Icon name="component" /></span>
		<b class="name" title={name}>{name}</b>
		{#if onback}
			<button class="mini back" onclick={onback} title="Back to {hostLabel}, with the group that includes it selected (Esc)"
				><Icon name="chevron-left" /> {hostLabel}</button
			>
		{/if}
	</div>
	{#if hosts.length}
		<div class="host-pick">
			<Select
				compact
				caption="Shown in"
				label="Host design"
				title="The design the component is drawn in. It gives the names the component takes from the design around it."
				value={host}
				options={[
					...hosts,
					{
						value: "",
						label: "On its own",
						detail: ok ? "an empty card" : "cannot be drawn: names are missing",
						divider: true,
					},
				]}
				onchange={onhost}
			/>
		</div>
	{/if}
	{#if host}
		<div class="sub">
			From the host <span class="muted">({borrowed.length})</span>
		</div>
		{#if borrowed.length}
			<ul class="names" aria-label="Names from the host">
				{#each borrowed as b (`${b.kind}:${b.name}`)}
					{@const v = showValue(b)}
					<li>
						<span class="nm mono" title="{kinds[b.kind]} of {hostLabel}">{b.kind === "layer" ? "@" : ""}{b.name}</span>
						<span class="kind">{kinds[b.kind]}</span>
						<span class="val mono" title={v}>{v}</span>
						{#if onparam && paramable(b)}
							<button
								class="mini"
								onclick={() => onparam?.(b)}
								title="Make '{b.name}' a param of the component. Designs that have it pass it on with args, so their cards stay the same."
								>Param</button
							>
						{/if}
					</li>
				{/each}
			</ul>
		{:else}
			<p class="note muted">None: it takes nothing from this design.</p>
		{/if}
	{:else if !ok}
		<p class="note">
			It cannot be drawn on its own: {missing.length === 1 ? "one name is" : `${missing.length} names are`} missing{hosts.length
				? ". Pick a design to show it in, or add "
				: ", and no design includes it. Add "}{missing.length === 1 ? "it as a param." : "them as params."}
		</p>
		{#if missing.length}
			<ul class="names" aria-label="Missing names">
				{#each missing as m (`${m.kind}:${m.name}`)}
					<li>
						<button class="nm mono link" onclick={() => onjump(m)} title="Show where it is used">{m.name}</button>
						{#if m.kind === "name"}
							<select aria-label="Type of {m.name}" bind:value={() => types[m.name] ?? "text", (v) => (types = { ...types, [m.name]: v })}>
								<option value="text">text</option>
								<option value="number">number</option>
								<option value="bool">bool</option>
								<option value="color">color</option>
							</select>
							<button class="mini" onclick={() => onaddparam(m.name, types[m.name] ?? "text")} title="Add '{m.name}' to the component's params"
								>Add param</button
							>
						{:else if m.kind === "font"}
							<span class="kind">font</span>
							<span class="val muted">declare it in the Design tab's fonts</span>
						{:else}
							<span class="kind">function</span>
							<span class="val muted">add it to the component's functions</span>
						{/if}
					</li>
				{/each}
			</ul>
		{/if}
	{/if}
</section>

<style>
	.host {
		flex: none;
		padding: 6px 10px 8px;
		border-bottom: 1px solid var(--line);
		display: flex;
		flex-direction: column;
		gap: 4px;
		max-height: 45%;
		overflow-y: auto;
		font-size: 12px;
	}
	.head {
		display: flex;
		align-items: center;
		gap: 6px;
		min-height: 22px;
	}
	.icon {
		display: inline-flex;
		color: var(--component);
	}
	.name {
		font-size: 13px;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		min-width: 0;
	}
	.mini {
		padding: 1px 8px;
		font-size: 12px;
	}
	.back {
		margin-left: auto;
		display: inline-flex;
		align-items: center;
		gap: 3px;
		max-width: 50%;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.host-pick {
		display: flex;
	}
	.sub {
		margin-top: 2px;
		color: var(--muted);
		font-size: 11px;
		text-transform: uppercase;
		letter-spacing: 0.04em;
	}
	.names {
		margin: 0;
		padding: 0;
		list-style: none;
	}
	.names li {
		display: flex;
		align-items: center;
		gap: 6px;
		min-height: 22px;
		border-left: 2px solid var(--component);
		padding-left: 6px;
	}
	.nm {
		color: var(--component);
		flex: none;
	}
	.link {
		all: unset;
		cursor: pointer;
		color: var(--component);
		font-family: var(--mono);
		text-decoration: underline;
	}
	.kind {
		color: var(--muted);
		font-size: 11px;
		flex: none;
	}
	.val {
		flex: 1;
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.names li button.mini,
	.names li select {
		flex: none;
		margin-left: auto;
	}
	.names li select + button.mini {
		margin-left: 0;
	}
	.note {
		margin: 2px 0;
	}
</style>
