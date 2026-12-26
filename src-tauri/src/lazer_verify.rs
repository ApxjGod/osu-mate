//! Tries the import with the osu!lazer that's installed, on copies: `npm run verify-lazer`. If all is
//! well, its version can go on the list in `lazer-compat.json`.

use std::collections::{BTreeMap, HashMap};
use std::ffi::OsStr;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::Command;

use serde_json::Value;
use sha2::{Digest, Sha256};

use crate::collections::Outgoing;
use crate::launch::lazer_running;
use crate::lazer_app::{installed, version_order, Installed};
use crate::lazer_import::{run, workshop, Compat, Said, Tested};

/// Small sets to try it with; one that isn't in the library is used.
const SETS: [u32; 3] = [1225016, 2585470, 2055296];

/// The parts of a library that adding a set has no business with.
const OTHER_PARTS: [&str; 5] = ["scores", "collections", "skins", "rulesetSettings", "keyBindings"];

/// Where it's tried: a folder with our program ready, and libraries.
struct Trial {
    dir: PathBuf,
    program: PathBuf,
}

/// lazer's library, or a new one.
struct Library<'a> {
    trial: &'a Trial,
    dir: PathBuf,
}

impl Trial {
    fn new(name: &str, lazer: &Installed) -> Trial {
        let dir = std::env::temp_dir().join(name);
        std::fs::remove_dir_all(&dir).ok();
        std::fs::create_dir_all(&dir).unwrap();
        let program = workshop(&dir.join("cache"), lazer).unwrap();
        Trial { dir, program }
    }

    fn run(&self, arguments: &[&dyn AsRef<OsStr>]) -> crate::error::Result<Vec<Said>> {
        run(&self.program, "Trying it", &arguments.iter().map(|argument| (*argument).as_ref()).collect::<Vec<_>>())
    }

    /// The version of the library's format this lazer has.
    fn schema(&self) -> u32 {
        let said = self.run(&[&"info"]).unwrap();
        let schema = said[0].schema.expect("a schema version");
        println!("our program runs on .NET {}, library format {schema}", said[0].runtime.as_deref().unwrap_or("?"));
        schema
    }

    /// An archive from a mirror, of one of `SETS` that's not in `owned`.
    fn archive(&self, owned: &[u64]) -> Archive {
        let set = SETS.into_iter().find(|set| !owned.contains(&u64::from(*set))).expect("the library has all the test sets");
        let (path, mirror) = crate::downloads::download_set(set, &self.dir.join("download"), &crate::downloads::Mirrors::default(), |_| true).unwrap();
        println!("set {set} from {mirror}");
        let mut zip = zip::ZipArchive::new(std::fs::File::open(&path).unwrap()).unwrap();
        let mut files = HashMap::new();
        for at in 0..zip.len() {
            let mut file = zip.by_index(at).unwrap();
            let mut content = Vec::new();
            file.read_to_end(&mut content).unwrap();
            if file.is_file() {
                files.insert(file.name().unwrap().into_owned(), hash(&content));
            }
        }
        Archive { set, path, files }
    }

    /// A new library, with the archive added twice.
    fn new_library(&self, archive: &Archive) -> Library<'_> {
        let dir = self.dir.join("new");
        // it fails if that made two sets
        self.run(&[&"selftest", &dir, &archive.path]).unwrap();
        Library { trial: self, dir }
    }
}

struct Archive {
    set: u32,
    path: PathBuf,
    /// by name, the hash of the content
    files: HashMap<String, String>,
}

fn hash(content: &[u8]) -> String {
    Sha256::digest(content).iter().map(|byte| format!("{byte:02x}")).collect()
}

fn by_id(list: &Value) -> BTreeMap<&str, &Value> {
    list.as_array().unwrap().iter().map(|entry| (entry["id"].as_str().unwrap(), entry)).collect()
}

impl Library<'_> {
    /// What's in it, read by osu!mate's own reader.
    fn read(&self) -> Value {
        let binaries = std::fs::read_dir(concat!(env!("CARGO_MANIFEST_DIR"), "/binaries")).unwrap().flatten();
        let reader = binaries.map(|file| file.path()).find(|path| path.file_name().unwrap().to_string_lossy().starts_with("osu-mate-reader-")).expect("npm run sidecar");
        let out = self.trial.dir.join("read.json");
        let read = Command::new(reader).arg("export").arg(self.dir.join("client.realm")).arg(&out).output().unwrap();
        assert!(read.status.success(), "{}", String::from_utf8_lossy(&read.stderr));
        serde_json::from_slice(&std::fs::read(out).unwrap()).unwrap()
    }

    fn command(&self, command: &str, argument: &dyn AsRef<OsStr>) -> Vec<Said> {
        self.trial.run(&[&command, &self.dir, argument]).unwrap()
    }

    fn with_list(&self, command: &str, list: &impl serde::Serialize) -> Vec<Said> {
        let file = self.trial.dir.join("list.json");
        std::fs::write(&file, serde_json::to_vec(list).unwrap()).unwrap();
        self.command(command, &file)
    }

    /// `set` has every difficulty of the archive, and every file is stored as it was.
    fn has_all_of(&self, set: &Value, archive: &Archive) {
        assert_eq!(set["onlineId"], archive.set);
        let mut maps: Vec<&str> = set["maps"].as_array().unwrap().iter().map(|map| map["hash"].as_str().unwrap()).collect();
        let mut expected: Vec<&str> = archive.files.iter().filter(|(name, _)| name.to_lowercase().ends_with(".osu")).map(|(_, hash)| hash.as_str()).collect();
        maps.sort();
        expected.sort();
        assert_eq!(maps, expected);
        for (name, expected) in &archive.files {
            let stored = self.dir.join("files").join(&expected[..1]).join(&expected[..2]).join(expected);
            assert_eq!(&hash(&std::fs::read(stored).unwrap_or_default()), expected, "{name}");
        }
    }
}

/// `said` tells of the set's details, and it has them.
fn has_details(set: &Value, said: &[Said]) {
    let line = said.iter().find(|line| line.set.as_deref() == set["id"].as_str()).unwrap_or_else(|| panic!("{said:?}"));
    assert_eq!(line.processed, Some(true), "{line:?}");
    for map in set["maps"].as_array().unwrap() {
        for detail in ["sr", "bpm", "length"] {
            assert!(map[detail].as_f64().unwrap() > 0.0, "{detail} of {}", map["version"]);
        }
    }
}

/// With nothing but a new library: this is what the builds for macOS and Linux do on GitHub.
#[test]
#[ignore = "needs an installed osu!lazer and the internet"]
fn a_new_library() {
    let lazer = installed().expect("osu!lazer isn't installed");
    println!("lazer {} in {}", lazer.version, lazer.dir.display());
    assert!(!lazer_running(&lazer.dir));
    let trial = Trial::new("osu-mate-new-lazer", &lazer);
    trial.schema();
    let archive = trial.archive(&[]);
    let library = trial.new_library(&archive);
    let content = library.read();
    assert_eq!(content["sets"].as_array().unwrap().len(), 1);
    library.has_all_of(&content["sets"][0], &archive);
    std::fs::remove_dir_all(&trial.dir).ok();
}

/// Everything osu!mate does to a library, on a copy of the real one. `OSU_MATE_VERIFY_LAZER` can say
/// where that is. With `OSU_MATE_VERIFY_WRITE=1` the version goes on the list.
#[test]
#[ignore = "npm run verify-lazer"]
fn installed_lazer() {
    let lazer = installed().expect("osu!lazer isn't installed");
    println!("lazer {} in {}", lazer.version, lazer.dir.display());
    let list_it = std::env::var("OSU_MATE_VERIFY_WRITE").is_ok_and(|yes| yes == "1");
    // a copy made while lazer writes may be broken
    assert!(!list_it || !lazer_running(&lazer.dir), "close osu!lazer first");
    let usual = || crate::paths::inspect_lazer(&crate::paths::default_lazer_dir()?).map(|lazer| lazer.storage.into());
    let storage: PathBuf = std::env::var_os("OSU_MATE_VERIFY_LAZER").map(PathBuf::from).or_else(usual).expect("lazer's data folder wasn't found; set OSU_MATE_VERIFY_LAZER");

    let trial = Trial::new("osu-mate-verify-lazer", &lazer);
    let schema = trial.schema();
    let copy = Library { trial: &trial, dir: trial.dir.join("copy") };
    std::fs::create_dir_all(copy.dir.join("files")).unwrap();
    let bring = |to: &Path, name: &str| std::fs::copy(storage.join(name), to.join(name)).is_ok();
    assert!(bring(&copy.dir, "client.realm"));
    // osu!'s data about maps as lazer has it, for the status of a set
    let knows_status = bring(&copy.dir, "online.db");

    // a library of another format is refused
    let check = |version: u32| trial.run(&[&"checkschema", &copy.dir.join("client.realm"), &version.to_string()]);
    check(schema).expect("the library is of another version than lazer: start lazer once");
    for other in [schema - 1, schema + 1] {
        assert_eq!(check(other).unwrap_err().code(), "lazer-schema");
    }
    println!("format {schema} is accepted, others aren't");

    let before = copy.read();
    let owned: Vec<u64> = before["sets"].as_array().unwrap().iter().filter_map(|set| set["onlineId"].as_u64()).collect();
    let archive = trial.archive(&owned);

    // a new library: the set is there once, first without its details
    let new = trial.new_library(&archive);
    let content = new.read();
    assert_eq!(content["sets"].as_array().unwrap().len(), 1);
    new.has_all_of(&content["sets"][0], &archive);
    bring(&new.dir, "online.db");
    let said = new.command("import", &"--repair");
    assert_eq!(said[0].repair, Some(1));
    has_details(&new.read()["sets"][0], &said);
    assert_eq!(new.command("import", &"--repair")[0].repair, Some(0), "nothing is left to do");
    println!("new library: added, not added twice, details completed");

    // the copy: one set more, and nothing else is different
    let said = copy.command("import", &archive.path);
    assert!(said[0].ok, "{said:?}");
    let id = said[0].sets[0].clone();
    let after = copy.read();
    let (mut sets, old_sets) = (by_id(&after["sets"]), by_id(&before["sets"]));
    let added = sets.remove(id.as_str()).unwrap();
    assert!(sets == old_sets, "other sets changed");
    copy.has_all_of(added, &archive);
    has_details(added, &said);
    for part in OTHER_PARTS {
        assert!(before[part] == after[part], "{part} changed");
    }
    assert!(archive.path.is_file(), "the archive isn't lazer's to delete");
    assert_eq!(copy.command("import", &archive.path)[0].sets, [id.clone()]);
    assert_eq!(by_id(&copy.read()["sets"]).len(), old_sets.len() + 1, "added again");
    println!("copy of the library: one set more than the {} before, all else as it was (status {}, lazer's data about maps: {knows_status})", old_sets.len(), added["status"]);

    // collections: a new one, and one of lazer's gets another name and other maps
    let before = copy.read();
    let md5s: Vec<String> = before["sets"].as_array().unwrap().iter().flat_map(|set| set["maps"].as_array().unwrap()).filter_map(|map| Some(map["md5"].as_str()?.to_owned())).take(3).collect();
    let changed = before["collections"].as_array().unwrap().first().map(|collection| collection["id"].as_str().unwrap().to_owned());
    let mut wanted = vec![Outgoing { key: "new".into(), lazer_id: None, name: "osu!mate trial".into(), md5s: md5s.clone() }];
    wanted.extend(changed.clone().map(|id| Outgoing { key: "old".into(), lazer_id: Some(id), name: "osu!mate trial 2".into(), md5s: md5s[..1].into() }));
    let first = copy.with_list("collections", &wanted);
    let again = copy.with_list("collections", &wanted);
    assert_eq!(first.iter().map(|line| line.created).collect::<Vec<_>>(), [true, false][..wanted.len()]);
    assert!(again.iter().all(|line| !line.created) && again.iter().map(|line| &line.id).eq(first.iter().map(|line| &line.id)));
    let after = copy.read();
    let (mut now, mut was) = (by_id(&after["collections"]), by_id(&before["collections"]));
    for (line, wanted) in first.iter().zip(&wanted) {
        let id = line.id.as_deref().unwrap();
        let written = now.remove(id).unwrap();
        was.remove(id);
        assert_eq!((written["name"].as_str(), &written["md5s"]), (Some(wanted.name.as_str()), &serde_json::json!(wanted.md5s)));
    }
    assert!(now == was, "other collections changed");
    assert_eq!(changed.as_ref(), first.get(1).and_then(|line| line.id.as_ref()));
    for part in ["sets", "scores", "skins", "rulesetSettings", "keyBindings"] {
        assert!(before[part] == after[part], "{part} changed");
    }
    println!("collections: one made, one changed, the other {} as they were", was.len());

    // deleting: the new set, and one with a score if there is one
    let before = after;
    let played = before["scores"].as_array().unwrap().iter().find_map(|score| {
        let has_it = |set: &&Value| set["maps"].as_array().unwrap().iter().any(|map| map["id"] == score["mapId"]);
        before["sets"].as_array().unwrap().iter().find(has_it).and_then(|set| set["id"].as_str())
    });
    let ids: Vec<&str> = [id.as_str()].into_iter().chain(played).collect();
    assert!(copy.with_list("delete", &ids).iter().all(|line| line.done));
    let after = copy.read();
    let mut expected = by_id(&before["sets"]);
    expected.retain(|id, _| !ids.contains(id));
    assert!(by_id(&after["sets"]) == expected, "not just those sets are gone");
    // opened again, lazer's code has really removed them
    assert!(copy.with_list("delete", &ids).iter().all(|line| !line.done && line.reason.as_deref() == Some("gone")));
    let last = copy.read();
    assert!(by_id(&last["sets"]) == expected);
    assert_eq!(last["scores"].as_array().unwrap().len(), before["scores"].as_array().unwrap().len(), "scores have to stay");
    println!("deleting: {} sets gone, scores kept", ids.len());

    std::fs::remove_dir_all(&trial.dir).ok();
    if list_it {
        let file = Path::new(env!("CARGO_MANIFEST_DIR")).join("../lazer-compat.json");
        let mut list: Value = serde_json::from_str(&std::fs::read_to_string(&file).unwrap()).unwrap();
        let mut tested = Compat::bundled().tested;
        tested.retain(|other| other.version != lazer.version);
        tested.push(Tested { version: lazer.version.clone(), schema, date: today() });
        tested.sort_by_key(|tested| std::cmp::Reverse(version_order(&tested.version)));
        list["tested"] = serde_json::json!(tested);
        std::fs::write(&file, serde_json::to_string_pretty(&list).unwrap() + "\n").unwrap();
        println!("lazer {} is on the list", lazer.version);
    }
}

/// SQLite knows the calendar.
fn today() -> String {
    rusqlite::Connection::open_in_memory().unwrap().query_row("SELECT date('now')", [], |row| row.get(0)).unwrap()
}
