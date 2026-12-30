use super::*;
use std::sync::atomic::{AtomicUsize, Ordering};
static NEXT: AtomicUsize=AtomicUsize::new(0);
struct Fixture(PathBuf);
impl Fixture { fn new()->Self {let stamp=std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos();let p=std::env::temp_dir().join(format!("aster-write-qa-{}-{stamp}-{}",std::process::id(),NEXT.fetch_add(1,Ordering::Relaxed)));fs::create_dir(&p).unwrap();Self(p)} }
impl Drop for Fixture {fn drop(&mut self){fs::remove_dir_all(&self.0).unwrap();}}
fn no_new_temps(dir:&Path){assert!(!fs::read_dir(dir).unwrap().flatten().any(|e|e.file_name().to_string_lossy().starts_with(".aster-write-")));}
#[test] fn whole_writer_does_not_truncate_hardlinked_old_temp() {let f=Fixture::new();let target=f.0.join("config.ini");let sentinel=f.0.join("protected.txt");let stale=f.0.join("config.ini.aster-new");fs::write(&sentinel,b"protected").unwrap();fs::hard_link(&sentinel,&stale).unwrap();write_whole(&target,b"new").unwrap();assert!(fs::read(&sentinel).unwrap()==b"protected", "protected fixture changed");assert!(fs::read(&stale).unwrap()==b"protected", "old temporary alias changed");assert_eq!(fs::read(&target).unwrap(),b"new");no_new_temps(&f.0);}
#[test] fn profile_writer_does_not_truncate_hardlinked_old_temp() {let f=Fixture::new();let target=f.0.join("user.json");let sentinel=f.0.join("protected.txt");let stale=f.0.join("user.json.tmp");fs::write(&sentinel,b"protected").unwrap();fs::hard_link(&sentinel,&stale).unwrap();save_user_value(&target,&serde_json::json!({"fixture":true})).unwrap();assert!(fs::read(&sentinel).unwrap()==b"protected", "protected fixture changed");assert!(fs::read(&stale).unwrap()==b"protected", "old temporary alias changed");assert_eq!(serde_json::from_slice::<serde_json::Value>(&fs::read(&target).unwrap()).unwrap(),serde_json::json!({"fixture":true}));no_new_temps(&f.0);}
#[test] fn large_cache_does_not_truncate_hardlinked_old_temp() {let f=Fixture::new();let target=f.0.join("cache.json");let sentinel=f.0.join("protected.txt");let stale=f.0.join("cache.json.tmp");fs::write(&sentinel,b"protected").unwrap();fs::hard_link(&sentinel,&stale).unwrap();let value=vec![b'a';1024*1024+1];write_bytes(&target,&value);assert!(fs::read(&sentinel).unwrap()==b"protected", "protected fixture changed");assert!(fs::read(&stale).unwrap()==b"protected", "old temporary alias changed");assert!(fs::read(&target).unwrap()==value, "cache fixture contents differ");no_new_temps(&f.0);}
#[cfg(unix)] #[test] fn fixed_symlink_temp_is_not_followed() {use std::os::unix::fs::symlink;let f=Fixture::new();let target=f.0.join("config.ini");let sentinel=f.0.join("protected.txt");let stale=f.0.join("config.ini.aster-new");fs::write(&sentinel,b"protected").unwrap();symlink(&sentinel,&stale).unwrap();write_whole(&target,b"new").unwrap();assert!(fs::read(&sentinel).unwrap()==b"protected", "protected fixture changed");assert!(fs::symlink_metadata(&stale).unwrap().file_type().is_symlink());assert_eq!(fs::read(&target).unwrap(),b"new");}
#[test] fn replacement_failure_preserves_destination_and_cleans_only_own_temp(){let f=Fixture::new();let target=f.0.join("config.ini");fs::create_dir(&target).unwrap();fs::write(target.join("protected"),b"safe").unwrap();let stale=f.0.join("config.ini.aster-new");fs::write(&stale,b"old").unwrap();assert!(write_whole(&target,b"new").is_err());assert_eq!(fs::read(target.join("protected")).unwrap(),b"safe");assert_eq!(fs::read(&stale).unwrap(),b"old");no_new_temps(&f.0);}
#[test] fn normal_replacement_preserves_exact_bytes(){let f=Fixture::new();let target=f.0.join("config.ini");fs::write(&target,b"old").unwrap();write_whole(&target,b"new").unwrap();assert_eq!(fs::read(&target).unwrap(),b"new");no_new_temps(&f.0);}
#[test] fn concurrent_whole_writes_leave_one_complete_successful_value(){let f=Fixture::new();let target=f.0.join("config.ini");let barrier=std::sync::Arc::new(std::sync::Barrier::new(8));let threads=(0..8u8).map(|id|{let p=target.clone();let barrier=barrier.clone();std::thread::spawn(move||{let value=vec![id;128*1024];barrier.wait();(id,write_whole(&p,&value).is_ok())})}).collect::<Vec<_>>();let passed=threads.into_iter().map(|t|t.join().unwrap()).filter_map(|(id,ok)|ok.then_some(id)).collect::<Vec<_>>();assert!(!passed.is_empty());let written=fs::read(&target).unwrap();assert_eq!(written.len(),128*1024);assert!(passed.contains(&written[0])&&written.iter().all(|b|*b==written[0]));no_new_temps(&f.0);}
#[test] fn serialization_error_preserves_old_value_and_creates_no_files(){struct Bad;impl Serialize for Bad {fn serialize<S:serde::Serializer>(&self,_:S)->Result<S::Ok,S::Error>{Err(serde::ser::Error::custom("synthetic failure"))}}let f=Fixture::new();let target=f.0.join("user.json");fs::write(&target,b"old").unwrap();assert!(save_user_value(&target,&Bad).is_err());assert_eq!(fs::read(&target).unwrap(),b"old");assert_eq!(fs::read_dir(&f.0).unwrap().count(),1);}

#[test]
fn existing_target_hardlink_is_replaced_without_truncating_the_other_name() {
    let f=Fixture::new(); let target=f.0.join("config.ini"); let sentinel=f.0.join("protected.txt");
    fs::write(&sentinel,b"protected").unwrap(); fs::hard_link(&sentinel,&target).unwrap();
    write_whole(&target,b"new").unwrap(); assert_eq!(fs::read(&sentinel).unwrap(),b"protected");
    assert_eq!(fs::read(&target).unwrap(),b"new"); no_new_temps(&f.0);
}
#[cfg(unix)]
#[test]
fn linked_destination_is_refused_without_touching_target() {
    use std::os::unix::fs::symlink;
    let f=Fixture::new();let target=f.0.join("config.ini");let sentinel=f.0.join("protected.txt");
    fs::write(&sentinel,b"protected").unwrap();symlink(&sentinel,&target).unwrap();
    assert!(write_whole(&target,b"new").is_err());assert!(fs::symlink_metadata(&target).unwrap().file_type().is_symlink());
    assert_eq!(fs::read(&sentinel).unwrap(),b"protected");no_new_temps(&f.0);
}
#[test]
fn failed_final_replacement_keeps_existing_regular_file_and_cleans_owned_temp() {
    let f=Fixture::new();let target=f.0.join("config.ini");fs::write(&target,b"old").unwrap();
    let result=atomic_write::write(&target,b"new",true,|fresh,destination|{
        assert_eq!(fresh.parent(),destination.parent()); assert_eq!(fs::read(fresh).unwrap(),b"new");
        assert_eq!(fs::read(destination).unwrap(),b"old");
        Err(std::io::Error::new(std::io::ErrorKind::PermissionDenied,"synthetic rename failure"))
    });
    assert!(result.is_err());assert_eq!(fs::read(&target).unwrap(),b"old");no_new_temps(&f.0);
}
#[cfg(windows)]
#[test]
fn locked_windows_destination_is_preserved() {
    use std::os::windows::fs::OpenOptionsExt;
    let f=Fixture::new();let target=f.0.join("config.ini");fs::write(&target,b"old").unwrap();
    let lock=fs::OpenOptions::new().read(true).share_mode(0).open(&target).unwrap();
    assert!(write_whole(&target,b"new").is_err());drop(lock);
    assert_eq!(fs::read(&target).unwrap(),b"old");no_new_temps(&f.0);
}
