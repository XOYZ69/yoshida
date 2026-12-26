// The yoshida desktop app: the web editor in a native window, with
// yoshida-server as a sidecar (for "Render on server") and a native folder
// backend. The commands below are the other half of
// web/src/lib/folder/native.ts.
//
// A folder can only be used after the user picked it in the dialog: picked
// folders are remembered in the app's config folder, and every path is
// checked to stay inside its folder (no "..", no absolute paths, no symlink
// that leads out).
//
// Exports go to a file or a folder picked in a dialog for that, or into the
// `out` folder of a project's folder (web/src/lib/saveto/native.ts). Such a
// folder is for writing only: the editor cannot read or list it.

#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::collections::BTreeSet;
use std::fs;
use std::io::{self, Write};
use std::net::{TcpListener, TcpStream};
use std::path::{Component, Path, PathBuf};
use std::process::{Child, Command};
use std::sync::Mutex;
use std::time::{Duration, UNIX_EPOCH};

use percent_encoding::percent_decode_str;
use serde::Serialize;
use tauri::ipc::{InvokeBody, Request, Response};
use tauri::{Manager, RunEvent, State};
use tauri_plugin_dialog::DialogExt;

/// Folders a project never contains (`skipDirs` in web/src/lib/project.ts).
const SKIP_DIRS: [&str; 4] = [".git", ".yoshida", "node_modules", "out"];

/// The port the sidecar tries first. It is fixed because the editor keeps its
/// projects in the browser storage of its origin, which includes the port.
const PORT: u16 = 47_810;

/// The server's own defaults (1,000 cards, 200 MB) protect a shared server.
/// Here it is the user's computer: the core's own limit of cards in a set
/// (`set_cards` in src/core/limits.zig) counts, and a project may be 1 GB.
const MAX_CARDS: &str = "1000000";
const MAX_BODY_MB: &str = "1024";

// ------------------------------------------------------------------ errors

fn io_err(e: io::Error) -> String {
    if e.kind() == io::ErrorKind::NotFound {
        format!("NotFound: {e}")
    } else {
        e.to_string()
    }
}

fn forbidden(what: impl std::fmt::Display) -> String {
    format!("Forbidden: {what}")
}

// ------------------------------------------------------------------ picked folders

struct Roots {
    file: PathBuf,
    set: Mutex<BTreeSet<PathBuf>>,
}

impl Roots {
    fn load(file: PathBuf) -> Self {
        let set = fs::read_to_string(&file)
            .ok()
            .and_then(|s| serde_json::from_str::<Vec<PathBuf>>(&s).ok())
            .unwrap_or_default()
            .into_iter()
            .collect();
        Roots {
            file,
            set: Mutex::new(set),
        }
    }

    fn add(&self, root: PathBuf) {
        let mut set = self.set.lock().unwrap();
        if set.insert(root) {
            if let Some(dir) = self.file.parent() {
                let _ = fs::create_dir_all(dir);
            }
            let list: Vec<_> = set.iter().collect();
            let _ = fs::write(&self.file, serde_json::to_string_pretty(&list).unwrap());
        }
    }

    /// The folder for `root`, if the user picked it.
    fn get(&self, root: &str) -> Result<PathBuf, String> {
        let p = PathBuf::from(root);
        if self.set.lock().unwrap().contains(&p) {
            Ok(p)
        } else {
            Err(forbidden(format!("{root} was not opened in this app")))
        }
    }
}

/// `rel` (a project path like `designs/a.design.json`) inside `root`.
fn inside(root: &Path, rel: &str) -> Result<PathBuf, String> {
    let r = Path::new(rel);
    let plain = !rel.is_empty() && r.components().all(|c| matches!(c, Component::Normal(_)));
    if !plain {
        return Err(forbidden(format!("{rel} is outside the folder")));
    }
    let full = root.join(r);
    // A symlink inside the folder may still point out of it: check the
    // nearest part of the path that exists.
    let base = root.canonicalize().map_err(io_err)?;
    let mut p = full.as_path();
    loop {
        if let Ok(real) = p.canonicalize() {
            return if real.starts_with(&base) {
                Ok(full)
            } else {
                Err(forbidden(format!("{rel} leads outside the folder")))
            };
        }
        p = p.parent().ok_or_else(|| forbidden(rel))?;
    }
}

/// The folder of a project's folder that exports may go to. It is one of
/// SKIP_DIRS, so an export is never taken for a file of the project.
const OUT_DIR: &str = "out";

/// Where exports may be written.
struct Exports {
    /// Folders picked for exports, remembered like the project folders.
    dirs: Roots,
    /// Files picked in a save dialog, each good for one write.
    picked: Mutex<BTreeSet<PathBuf>>,
    /// What was written since the app started: only these can be shown in
    /// the file manager.
    written: Mutex<BTreeSet<PathBuf>>,
}

impl Exports {
    fn new(file: PathBuf) -> Self {
        Exports {
            dirs: Roots::load(file),
            picked: Mutex::default(),
            written: Mutex::default(),
        }
    }

    /// The file `rel` in `dir`, a folder picked for exports or the folder of
    /// a project, where only `out` is allowed.
    fn target(&self, roots: &Roots, dir: &str, rel: &str) -> Result<PathBuf, String> {
        let base = match self.dirs.get(dir) {
            Ok(d) => d,
            Err(_) => {
                let root = roots.get(dir)?;
                if !Path::new(rel).starts_with(OUT_DIR) {
                    return Err(forbidden(format!("{rel} is not in {OUT_DIR}")));
                }
                root
            }
        };
        inside(&base, rel)
    }
}

/// A path as people write it: without the prefix of canonical Windows paths.
fn shown(p: &Path) -> String {
    let s = p.to_string_lossy();
    match s.strip_prefix(r"\\?\UNC\") {
        Some(rest) => format!(r"\\{rest}"),
        None => s.strip_prefix(r"\\?\").unwrap_or(&s).into(),
    }
}

/// Writes next to the file and renames, so nobody sees half a file.
fn write_whole(full: &Path, data: &[u8]) -> Result<(), String> {
    let name = full
        .file_name()
        .ok_or_else(|| forbidden(full.display()))?
        .to_string_lossy();
    let tmp = full.with_file_name(format!(".{name}.yoshida-tmp"));
    // A symlink waiting under that name would lead the bytes elsewhere: what
    // is there goes, and only a file made here is written to.
    let _ = fs::remove_file(&tmp);
    fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&tmp)
        .and_then(|mut f| f.write_all(data))
        .and_then(|()| fs::rename(&tmp, full))
        .map_err(|e| {
            let _ = fs::remove_file(&tmp);
            io_err(e)
        })
}

// ------------------------------------------------------------------ commands

#[derive(Serialize)]
struct Picked {
    root: String,
    name: String,
}

#[derive(Serialize)]
struct Stat {
    size: u64,
    /// Milliseconds since 1970, like `File.lastModified`.
    modified: u64,
}

#[derive(Serialize)]
struct Entry {
    path: String,
    size: u64,
    modified: u64,
}

fn stat_of(m: &fs::Metadata) -> Stat {
    let modified = m
        .modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map_or(0, |d| d.as_millis() as u64);
    Stat {
        size: m.len(),
        modified,
    }
}

#[tauri::command]
async fn pick_folder(
    app: tauri::AppHandle,
    roots: State<'_, Roots>,
) -> Result<Option<Picked>, String> {
    let Some(picked) = app.dialog().file().blocking_pick_folder() else {
        return Ok(None);
    };
    let path = picked.into_path().map_err(|e| e.to_string())?;
    let root = path.canonicalize().map_err(io_err)?;
    let name = root.file_name().map_or_else(
        || root.display().to_string(),
        |n| n.to_string_lossy().into(),
    );
    roots.add(root.clone());
    Ok(Some(Picked {
        root: root.to_string_lossy().into(),
        name,
    }))
}

#[tauri::command]
async fn read_folder(root: String, roots: State<'_, Roots>) -> Result<Vec<Entry>, String> {
    fn walk(dir: &Path, prefix: &str, out: &mut Vec<Entry>) -> io::Result<()> {
        for e in fs::read_dir(dir)? {
            let e = e?;
            let name = e.file_name().to_string_lossy().into_owned();
            let kind = e.file_type()?;
            if kind.is_dir() {
                if !SKIP_DIRS.contains(&name.as_str()) {
                    walk(&e.path(), &format!("{prefix}{name}/"), out)?;
                }
            } else {
                // Follows a symlink to a file; a symlink to a folder is skipped
                // (it could lead out of the folder or round in a loop).
                let Ok(m) = fs::metadata(e.path()) else {
                    continue;
                };
                if m.is_file() {
                    let s = stat_of(&m);
                    out.push(Entry {
                        path: format!("{prefix}{name}"),
                        size: s.size,
                        modified: s.modified,
                    });
                }
            }
        }
        Ok(())
    }
    let dir = roots.get(&root)?;
    let mut out = Vec::new();
    walk(&dir, "", &mut out).map_err(io_err)?;
    Ok(out)
}

#[tauri::command]
async fn read_file(
    root: String,
    path: String,
    roots: State<'_, Roots>,
) -> Result<Response, String> {
    let full = inside(&roots.get(&root)?, &path)?;
    Ok(Response::new(fs::read(full).map_err(io_err)?))
}

/// A percent-encoded header of a request with a raw body.
fn header(request: &Request<'_>, name: &str) -> Result<String, String> {
    let v = request
        .headers()
        .get(name)
        .ok_or_else(|| format!("missing {name}"))?;
    let v = v.to_str().map_err(|e| e.to_string())?;
    Ok(percent_decode_str(v)
        .decode_utf8()
        .map_err(|e| e.to_string())?
        .into_owned())
}

/// The file's bytes are the raw request body; root and path are in the
/// `x-root` and `x-path` headers, percent-encoded.
#[tauri::command]
async fn write_file(request: Request<'_>, roots: State<'_, Roots>) -> Result<Stat, String> {
    let InvokeBody::Raw(data) = request.body() else {
        return Err("write_file needs the file's bytes as the body".into());
    };
    let full = inside(
        &roots.get(&header(&request, "x-root")?)?,
        &header(&request, "x-path")?,
    )?;
    if let Some(dir) = full.parent() {
        fs::create_dir_all(dir).map_err(io_err)?;
    }
    write_whole(&full, data)?;
    Ok(stat_of(&fs::metadata(&full).map_err(io_err)?))
}

#[tauri::command]
async fn remove_file(root: String, path: String, roots: State<'_, Roots>) -> Result<(), String> {
    let full = inside(&roots.get(&root)?, &path)?;
    match fs::remove_file(full) {
        Err(e) if e.kind() != io::ErrorKind::NotFound => Err(io_err(e)),
        _ => Ok(()),
    }
}

/// Asks for a folder for a project's exports, opening at `start`. A folder
/// inside the project's own (`root`) is only good below `out`: anywhere else
/// the exports would become files of the project.
#[tauri::command]
async fn pick_export_folder(
    start: Option<String>,
    root: Option<String>,
    app: tauri::AppHandle,
    exports: State<'_, Exports>,
) -> Result<Option<String>, String> {
    let mut dialog = app.dialog().file().set_title("Folder for exports");
    if let Some(dir) = start.filter(|d| Path::new(d).is_dir()) {
        dialog = dialog.set_directory(dir);
    }
    let Some(picked) = dialog.blocking_pick_folder() else {
        return Ok(None);
    };
    let path = picked.into_path().map_err(|e| e.to_string())?;
    let dir = path.canonicalize().map_err(io_err)?;
    if root.is_some_and(|r| pollutes(&dir, Path::new(&r))) {
        return Err(format!("InProject: {}", shown(&dir)));
    }
    exports.dirs.add(dir.clone());
    Ok(Some(dir.to_string_lossy().into()))
}

/// Whether files in `dir` would become files of the project in `root`.
fn pollutes(dir: &Path, root: &Path) -> bool {
    dir.starts_with(root) && !dir.starts_with(root.join(OUT_DIR))
}

/// Asks where to save one file, suggesting `name` in the folder `start`.
#[tauri::command]
async fn pick_export_file(
    name: String,
    start: Option<String>,
    app: tauri::AppHandle,
    exports: State<'_, Exports>,
) -> Result<Option<String>, String> {
    let file = Path::new(&name).file_name().unwrap_or_default();
    let mut dialog = app
        .dialog()
        .file()
        .set_title("Save")
        .set_file_name(file.to_string_lossy());
    if let Some(ext) = Path::new(file).extension().and_then(|e| e.to_str()) {
        dialog = dialog.add_filter(ext.to_uppercase(), &[ext]);
    }
    if let Some(dir) = start.filter(|d| Path::new(d).is_dir()) {
        dialog = dialog.set_directory(dir);
    }
    let Some(picked) = dialog.blocking_save_file() else {
        return Ok(None);
    };
    let path = picked.into_path().map_err(|e| e.to_string())?;
    exports.picked.lock().unwrap().insert(path.clone());
    Ok(Some(path.to_string_lossy().into()))
}

/// Whether a remembered folder can still take exports (it may be deleted, or
/// on a drive that is not there).
#[tauri::command]
async fn export_folder_ready(
    dir: String,
    roots: State<'_, Roots>,
    exports: State<'_, Exports>,
) -> Result<bool, String> {
    let known = exports.dirs.get(&dir).or_else(|_| roots.get(&dir));
    Ok(known.is_ok_and(|d| d.is_dir()))
}

/// Writes an exported file; the bytes are the raw request body. Where to is
/// in the percent-encoded headers: `x-file`, a path from `pick_export_file`,
/// or `x-dir` and `x-path`, a path in a folder. Returns the full path.
#[tauri::command]
async fn write_export(
    request: Request<'_>,
    roots: State<'_, Roots>,
    exports: State<'_, Exports>,
) -> Result<String, String> {
    let InvokeBody::Raw(data) = request.body() else {
        return Err("write_export needs the file's bytes as the body".into());
    };
    let full = if request.headers().contains_key("x-file") {
        let file = PathBuf::from(header(&request, "x-file")?);
        if !exports.picked.lock().unwrap().remove(&file) {
            return Err(forbidden(format!("{} was not picked", file.display())));
        }
        file
    } else {
        let dir = header(&request, "x-dir")?;
        exports.target(&roots, &dir, &header(&request, "x-path")?)?
    };
    if let Some(dir) = full.parent() {
        fs::create_dir_all(dir).map_err(io_err)?;
    }
    write_whole(&full, data)?;
    let path = shown(&full);
    exports.written.lock().unwrap().insert(PathBuf::from(&path));
    Ok(path)
}

/// Shows a file written by `write_export` in the file manager.
#[tauri::command]
async fn reveal_export(path: String, exports: State<'_, Exports>) -> Result<(), String> {
    let file = PathBuf::from(&path);
    if !exports.written.lock().unwrap().contains(&file) {
        return Err(forbidden(format!("{path} was not exported by this app")));
    }
    tauri_plugin_opener::reveal_item_in_dir(&file).map_err(|e| e.to_string())
}

// ------------------------------------------------------------------ sidecar

struct Server(Mutex<Option<Child>>);

fn free_port() -> Option<u16> {
    if TcpListener::bind(("127.0.0.1", PORT)).is_ok() {
        return Some(PORT);
    }
    TcpListener::bind(("127.0.0.1", 0))
        .ok()?
        .local_addr()
        .ok()
        .map(|a| a.port())
}

/// Has the kernel end the server when the app dies without its exit event (a
/// crash, `kill`, out of memory). A server left behind would keep the port,
/// and the next start would be on another one, without the projects.
#[cfg(target_os = "linux")]
fn end_with_app(server: &mut Command) {
    use std::os::unix::process::CommandExt;
    let app = std::process::id();
    // SAFETY: only async-signal-safe calls between fork and exec.
    unsafe {
        server.pre_exec(move || {
            if libc::prctl(libc::PR_SET_PDEATHSIG, libc::SIGTERM) != 0 {
                return Err(io::Error::last_os_error());
            }
            // The app may have died before the call.
            if libc::getppid() as u32 != app {
                return Err(io::ErrorKind::BrokenPipe.into());
            }
            Ok(())
        });
    }
}

/// Starts yoshida-server (bundled next to the app) on 127.0.0.1 with the
/// bundled editor, then points the window at it. Without the sidecar the
/// window keeps the editor from the bundle and renders in the webview.
fn start_server(app: &tauri::App) -> Option<Child> {
    let exe = std::env::current_exe()
        .ok()?
        .with_file_name(if cfg!(windows) {
            "yoshida-server.exe"
        } else {
            "yoshida-server"
        });
    let web = app.path().resource_dir().ok()?.join("web");
    if !exe.is_file() || !web.is_dir() {
        return None;
    }
    let port = free_port()?;
    let mut server = Command::new(exe);
    #[cfg(target_os = "linux")]
    end_with_app(&mut server);
    let child = server
        .args([
            "--host",
            "127.0.0.1",
            "--port",
            &port.to_string(),
            "--no-telemetry",
            "--max-cards",
            MAX_CARDS,
            "--max-body-mb",
            MAX_BODY_MB,
        ])
        .arg("--web")
        .arg(&web)
        .spawn()
        .ok()?;
    let window = app.get_webview_window("main")?;
    std::thread::spawn(move || {
        for _ in 0..200 {
            if TcpStream::connect(("127.0.0.1", port)).is_ok() {
                if let Ok(url) = format!("http://127.0.0.1:{port}/").parse() {
                    let _ = window.navigate(url);
                }
                return;
            }
            std::thread::sleep(Duration::from_millis(50));
        }
    });
    Some(child)
}

fn main() {
    // WebKitGTK copies every frame through system memory when this is set
    // (often set globally to work around blank windows on some NVIDIA
    // setups), which makes dragging and resizing in the editor choppy. The
    // app turns it off; set YOSHIDA_KEEP_WEBKIT_ENV=1 to keep it.
    #[cfg(target_os = "linux")]
    if std::env::var_os("YOSHIDA_KEEP_WEBKIT_ENV").is_none() {
        std::env::remove_var("WEBKIT_DISABLE_DMABUF_RENDERER");
    }
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            let config = app.path().app_config_dir()?;
            app.manage(Roots::load(config.join("folders.json")));
            app.manage(Exports::new(config.join("exports.json")));
            // In development the window shows the Vite dev server instead.
            let child = if tauri::is_dev() {
                None
            } else {
                start_server(app)
            };
            app.manage(Server(Mutex::new(child)));
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            pick_folder,
            read_folder,
            read_file,
            write_file,
            remove_file,
            pick_export_folder,
            pick_export_file,
            export_folder_ready,
            write_export,
            reveal_export
        ])
        .build(tauri::generate_context!())
        .expect("could not start yoshida");
    app.run(|app, event| {
        if let RunEvent::Exit = event {
            if let Some(mut child) = app.state::<Server>().0.lock().unwrap().take() {
                let _ = child.kill();
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::{inside, pollutes, shown, write_whole, Exports, Roots};
    use std::fs;
    use std::path::Path;

    #[test]
    fn exports_go_only_where_they_were_picked() {
        let tmp = std::env::temp_dir().join(format!("yoshida-exports-{}", std::process::id()));
        for d in ["cards/designs", "picked", "other"] {
            fs::create_dir_all(tmp.join(d)).unwrap();
        }
        let tmp = tmp.canonicalize().unwrap();
        let dir = |d: &str| tmp.join(d).to_string_lossy().into_owned();
        let roots = Roots::load(tmp.join("folders.json"));
        roots.add(tmp.join("cards"));
        let exports = Exports::new(tmp.join("exports.json"));
        exports.dirs.add(tmp.join("picked"));

        // The project's folder: its `out` and nothing else.
        let ok = exports.target(&roots, &dir("cards"), "out/forge/fire.png");
        assert_eq!(ok.unwrap(), tmp.join("cards/out/forge/fire.png"));
        for bad in [
            "fire.png",
            "designs/a.design.json",
            "outer/x.png",
            "out/../yoshida.json",
            "../out/x.png",
        ] {
            assert!(
                exports.target(&roots, &dir("cards"), bad).is_err(),
                "{bad} should be refused"
            );
        }
        // A picked folder: anything inside it. A folder nobody picked: nothing.
        assert!(exports.target(&roots, &dir("picked"), "a/b.zip").is_ok());
        assert!(exports.target(&roots, &dir("picked"), "../b.zip").is_err());
        assert!(exports.target(&roots, &dir("other"), "b.zip").is_err());
        // Picking for exports does not open the folder for reading.
        assert!(roots.get(&dir("picked")).is_err());
        // It is remembered.
        assert!(Exports::new(tmp.join("exports.json"))
            .dirs
            .get(&dir("picked"))
            .is_ok());

        write_whole(&tmp.join("picked/x.png"), b"one").unwrap();
        write_whole(&tmp.join("picked/x.png"), b"two").unwrap();
        assert_eq!(fs::read(tmp.join("picked/x.png")).unwrap(), b"two");
        assert_eq!(fs::read_dir(tmp.join("picked")).unwrap().count(), 1);
        // A symlink planted under the name used while writing is not followed.
        #[cfg(unix)]
        {
            fs::write(tmp.join("other/mine"), b"mine").unwrap();
            let planted = tmp.join("picked/.x.png.yoshida-tmp");
            std::os::unix::fs::symlink(tmp.join("other/mine"), &planted).unwrap();
            write_whole(&tmp.join("picked/x.png"), b"three").unwrap();
            assert_eq!(fs::read(tmp.join("other/mine")).unwrap(), b"mine");
            assert_eq!(fs::read(tmp.join("picked/x.png")).unwrap(), b"three");
            assert!(!tmp.join("picked/x.png").is_symlink());
        }
        fs::remove_dir_all(&tmp).unwrap();
    }

    #[test]
    fn export_folders_inside_the_project() {
        let root = Path::new("/p/cards");
        assert!(pollutes(root, root));
        assert!(pollutes(Path::new("/p/cards/exports"), root));
        assert!(!pollutes(Path::new("/p/cards/out/print"), root));
        assert!(!pollutes(Path::new("/p/cards-out"), root));
    }

    #[test]
    fn windows_paths_are_shown_plain() {
        assert_eq!(shown(Path::new(r"\\?\C:\Cards\a.png")), r"C:\Cards\a.png");
        assert_eq!(shown(Path::new(r"\\?\UNC\nas\c\a.png")), r"\\nas\c\a.png");
        assert_eq!(shown(Path::new("/home/a.png")), "/home/a.png");
    }

    #[test]
    fn paths_stay_inside_the_folder() {
        let tmp = std::env::temp_dir().join(format!("yoshida-desktop-{}", std::process::id()));
        let root = tmp.join("cards");
        fs::create_dir_all(root.join("designs")).unwrap();
        let root = root.canonicalize().unwrap();
        assert!(inside(&root, "yoshida.json").is_ok());
        assert!(inside(&root, "designs/a.design.json").is_ok());
        assert!(inside(&root, "new/folder/b.json").is_ok());
        for bad in [
            "",
            "../x.json",
            "designs/../../x.json",
            "/etc/passwd",
            "./a.json",
        ] {
            assert!(inside(&root, bad).is_err(), "{bad} should be refused");
        }
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(&tmp, root.join("out-link")).unwrap();
            assert!(inside(&root, "out-link/x.json").is_err());
        }
        fs::remove_dir_all(&tmp).unwrap();
    }
}
