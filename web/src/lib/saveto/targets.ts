// The ways to save a file: through the desktop app (real paths and the
// system's dialogs), the browser's File System Access API (Chromium), or
// the browser's downloads. The first that works is used.
//
// Commands of the desktop app (desktop/src-tauri/src/main.rs):
//   pick_export_folder({ start, root })   -> path | null (cancelled); rejects "InProject: ..."
//   pick_export_file({ name, start })     -> path | null (cancelled)
//   export_folder_ready({ dir })          -> bool
//   write_export(bytes, headers x-file | x-dir and x-path) -> the full path
//   reveal_export({ path })               shows a written file in the file manager

import type { FolderLink } from "../folder/backend.ts";
import { linkForHandle } from "../folder/browser.ts";
import {
	type NativeBridge,
	type NativeRef,
	tauriBridge,
} from "../folder/native.ts";
import type { LastExport, Place } from "./memory.ts";

/** The folder in a project's folder that exports go to. */
export const OUT = "out";

/** What a write leaves behind: where it went and where the next dialog opens. */
export type Written = Omit<LastExport, "at">;

/** An open place to write to. */
export type Target = {
	/** A folder takes any number of files under their paths, a file just one. */
	folder: boolean;
	write(path: string, data: Uint8Array, type: string): Promise<Written>;
	/** Nothing will be written after all. */
	cancel?(): Promise<void>;
};

export type SaveBackend = {
	id: "native" | "browser";
	/** Asks for a folder. Null when cancelled; rejects with `InProject` for one inside the project that would mix exports with its files. */
	pickFolder(
		last: LastExport | null,
		link: FolderLink | null,
	): Promise<Place | null>;
	/** Asks for one file. Null when cancelled. */
	pickFile(
		name: string,
		last: LastExport | null,
		key: string,
	): Promise<Target | null>;
	/** A folder chosen before; null when it cannot be written to any more. */
	openFolder(place: Place, link: FolderLink | null): Promise<Target | null>;
	/** The folder as people know it. */
	label(place: Place, link: FolderLink | null): string;
	/** Shows a written file in the file manager. */
	reveal?(where: string): Promise<void>;
};

export class InProject extends Error {
	constructor(where: string) {
		super(
			`${where} is inside the project's folder: exports there would become files of the project. Use its ${OUT} folder, or one outside.`,
		);
	}
}

/** The separator of an absolute path, as the desktop app gives it. */
const sepOf = (path: string) =>
	/^([a-z]:)?\\/i.test(path) && !path.startsWith("/") ? "\\" : "/";
/** Windows paths without the prefix their canonical form has. */
const plain = (path: string) =>
	path.replace(/^\\\\\?\\UNC\\/, "\\\\").replace(/^\\\\\?\\/, "");
export const joinPath = (dir: string, name: string) => {
	const d = plain(dir);
	return d.replace(/[\\/]+$/, "") + sepOf(d) + name;
};
export const dirOfPath = (path: string) =>
	path.replace(/[\\/][^\\/]*$/, "") || path;

const rootOf = (link: FolderLink | null) =>
	link?.backend === "native" ? (link.ref as NativeRef).root : null;

export function nativeSave(bridge: NativeBridge): SaveBackend {
	const write = async (data: Uint8Array, headers: Record<string, string>) => {
		const where = (await bridge.invoke("write_export", data, {
			headers: Object.fromEntries(
				Object.entries(headers).map(([k, v]) => [k, encodeURIComponent(v)]),
			),
		})) as string;
		return { where, dir: dirOfPath(where) };
	};
	/** The folder that is written to, and what goes before every path in it. */
	const dirFor = (place: Place, link: FolderLink | null) => {
		if (place.kind === "path") return { dir: place.path, sub: "" };
		const root = rootOf(link);
		return place.kind === "project" && root ? { dir: root, sub: OUT } : null;
	};
	return {
		id: "native",
		async pickFolder(last, link) {
			try {
				const path = (await bridge.invoke("pick_export_folder", {
					start: last?.dir ?? rootOf(link),
					root: rootOf(link),
				})) as string | null;
				return path ? { kind: "path", path } : null;
			} catch (e) {
				const at = /^InProject: (.*)$/s.exec(String(e));
				throw at ? new InProject(at[1]) : new Error(String(e));
			}
		},
		async pickFile(name, last) {
			const path = (await bridge.invoke("pick_export_file", {
				name,
				start: last?.dir ?? null,
			})) as string | null;
			if (!path) return null;
			return {
				folder: false,
				write: (_, data) => write(data, { "x-file": path }),
			};
		},
		async openFolder(place, link) {
			const at = dirFor(place, link);
			if (!at) return null;
			if (!(await bridge.invoke("export_folder_ready", { dir: at.dir })))
				return null;
			return {
				folder: true,
				write: (path, data) =>
					write(data, {
						"x-dir": at.dir,
						"x-path": at.sub ? `${at.sub}/${path}` : path,
					}),
			};
		},
		label(place, link) {
			const at = dirFor(place, link);
			if (!at) return "";
			return at.sub ? joinPath(at.dir, at.sub) : plain(at.dir);
		},
		async reveal(path) {
			await bridge.invoke("reveal_export", { path });
		},
	};
}

type Handle = FileSystemHandle & {
	queryPermission?: (o: { mode: "readwrite" }) => Promise<PermissionState>;
	requestPermission?: (o: { mode: "readwrite" }) => Promise<PermissionState>;
	remove?: () => Promise<void>;
};

/** The pickers of the File System Access API, not in TypeScript's DOM types yet. */
export type PickerWindow = {
	showSaveFilePicker?: (o: {
		suggestedName: string;
		id: string;
		startIn?: FileSystemHandle;
	}) => Promise<FileSystemFileHandle>;
	showDirectoryPicker?: (o: {
		mode: "readwrite";
		startIn?: FileSystemHandle;
	}) => Promise<FileSystemDirectoryHandle>;
};

const aborted = (e: unknown) => (e as Error).name === "AbortError";

/** The id under which the browser remembers a project's last folder: 32 of its letters at most. */
const pickerId = (key: string) =>
	key.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 32) || "yoshida";

export function browserSave(w: PickerWindow): SaveBackend {
	return {
		id: "browser",
		async pickFolder(last, link) {
			if (!w.showDirectoryPicker) return null;
			let handle: FileSystemDirectoryHandle;
			try {
				handle = await w.showDirectoryPicker({
					mode: "readwrite",
					...(last?.handle ? { startIn: last.handle } : {}),
				});
			} catch (e) {
				if (aborted(e)) return null;
				throw e;
			}
			const root =
				link?.backend === "browser"
					? (link.ref as FileSystemDirectoryHandle)
					: null;
			const inside = (await root?.resolve?.(handle)) ?? null;
			if (inside && inside[0] !== OUT)
				throw new InProject([link?.name, ...inside].join("/"));
			return { kind: "handle", handle };
		},
		async pickFile(name, last, key) {
			if (!w.showSaveFilePicker) return null;
			let handle: FileSystemFileHandle;
			try {
				handle = await w.showSaveFilePicker({
					suggestedName: name,
					id: pickerId(key),
					...(last?.handle ? { startIn: last.handle } : {}),
				});
			} catch (e) {
				if (aborted(e)) return null;
				throw e;
			}
			return {
				folder: false,
				async write(_, data) {
					const out = await handle.createWritable();
					await out.write(data as Uint8Array<ArrayBuffer>);
					await out.close();
					return { where: handle.name, handle };
				},
				// The dialog made an empty file already.
				async cancel() {
					try {
						if (!(await handle.getFile()).size)
							await (handle as Handle).remove?.();
					} catch {
						// It stays, empty.
					}
				},
			};
		},
		async openFolder(place, link) {
			const handle: Handle | null =
				place.kind === "handle" ? place.handle : null;
			const to =
				place.kind === "project"
					? link
					: handle && linkForHandle(handle as FileSystemDirectoryHandle);
			if (!to) return null;
			try {
				if ((await to.permission(true)) !== "granted") return null;
				if (handle && to !== link)
					// A folder that is gone keeps its permission.
					for await (const _ of (handle as FileSystemDirectoryHandle).keys())
						break;
			} catch {
				return null;
			}
			const sub = place.kind === "project" ? `${OUT}/` : "";
			return {
				folder: true,
				async write(path, data) {
					await to.write(sub + path, data);
					return {
						where: `${to.name}/${sub}${path}`,
						handle: to.ref as FileSystemDirectoryHandle,
					};
				},
			};
		},
		label: (place, link) =>
			place.kind === "project"
				? `${link?.name ?? ""}/${OUT}`
				: place.kind === "handle"
					? place.handle.name
					: "",
	};
}

/** The backend that works here; null: files go to the browser's downloads. */
export function saveBackend(): SaveBackend | null {
	const bridge = tauriBridge();
	if (bridge) return nativeSave(bridge);
	const w = window as unknown as PickerWindow;
	return typeof w.showSaveFilePicker === "function" ? browserSave(w) : null;
}
