#[cfg(test)]
mod tests {
use lofty::{tag::{Accessor,Tag,TagType,TagExt,ItemKey},config::{WriteOptions,ParseOptions},file::TaggedFileExt,probe::Probe};
fn roundtrip(t: &mut impl Accessor, full: bool){
    assert!(t.title().is_none()); t.set_title("Żółć 東京".into()); assert_eq!(t.title().as_deref(),Some("Żółć 東京")); t.set_title("second".into()); assert_eq!(t.title().as_deref(),Some("second")); t.remove_title(); assert!(t.title().is_none());
    t.set_artist("artist".into()); assert_eq!(t.artist().as_deref(),Some("artist")); t.remove_artist(); assert!(t.artist().is_none());
    t.set_album("album".into()); assert_eq!(t.album().as_deref(),Some("album")); t.remove_album(); assert!(t.album().is_none());
    if full { t.set_comment("comment".into()); assert_eq!(t.comment().as_deref(),Some("comment")); t.remove_comment(); assert!(t.comment().is_none()); }
}
#[test] fn id3v1(){roundtrip(&mut lofty::id3::v1::Id3v1Tag::new(),false)}
#[test] fn id3v2(){roundtrip(&mut lofty::id3::v2::Id3v2Tag::new(),false)}
#[test] fn ape(){roundtrip(&mut lofty::ape::ApeTag::new(),true)}
#[test] fn vorbis(){roundtrip(&mut lofty::ogg::tag::VorbisComments::new(),true)}
#[test] fn mp4(){roundtrip(&mut lofty::mp4::Ilst::new(),true)}
#[test] fn riff(){roundtrip(&mut lofty::iff::wav::RiffInfoList::new(),true)}
#[test] fn generic(){roundtrip(&mut Tag::new(TagType::Id3v2),true)}
#[test] fn flags(){use lofty::mp4::constants::flags::*; let mut t=lofty::mp4::Ilst::new(); assert!(!t.is_podcast()&&!t.is_gapless()&&!t.is_show_work()&&!t.is_hd_video()&&!t.is_compilation()); for f in [PODCAST,GAPLESS,SHOW_WORK,HD_VIDEO,COMPILATION]{t.set_flag(f,true);} assert!(t.is_podcast()&&t.is_gapless()&&t.is_show_work()&&t.is_hd_video()&&t.is_compilation());}
#[test] fn key_maps(){for key in ItemKey::VARIANTS {println!("KEY {:?} {} {} {}",key,key.is_numeric(),key.is_flag(),key.is_timestamp()); for t in [TagType::Ape,TagType::Id3v1,TagType::Id3v2,TagType::Mp4Ilst,TagType::VorbisComments,TagType::RiffInfo,TagType::AiffText] {if let Some(n)=key.map_key(t) {println!("MAP {:?} {:?} {:?} {:?}",key,t,n,ItemKey::from_key(t,n));}}} assert!(ItemKey::TrackNumber.is_numeric()); assert!(ItemKey::FlagCompilation.is_flag()); assert!(ItemKey::RecordingDate.is_timestamp());}
#[test] fn wav_tag_roundtrip(){ let stamp=std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos(); let root=std::env::temp_dir().join(format!("lofty-qa-{}-{stamp}",std::process::id())); std::fs::create_dir(&root).unwrap(); let p=root.join("test.wav"); let mut wave=Vec::new(); wave.extend(b"RIFF"); wave.extend(38u32.to_le_bytes()); wave.extend(b"WAVEfmt "); wave.extend(16u32.to_le_bytes()); wave.extend(1u16.to_le_bytes()); wave.extend(1u16.to_le_bytes()); wave.extend(44100u32.to_le_bytes()); wave.extend(88200u32.to_le_bytes()); wave.extend(2u16.to_le_bytes()); wave.extend(16u16.to_le_bytes()); wave.extend(b"data"); wave.extend(2u32.to_le_bytes()); wave.extend([0,0]); std::fs::write(&p,wave).unwrap(); let mut t=Tag::new(TagType::Id3v2); t.set_title("Żółć 東京".into()); t.set_artist("Artist".into()); t.set_track(3); t.set_track_total(12); t.insert_text(ItemKey::FlagCompilation,"1".into()); t.insert_text(ItemKey::RecordingDate,"2011".into()); t.save_to_path(&p,WriteOptions::default()).unwrap(); let file=Probe::open(&p).unwrap().options(ParseOptions::new()).read().unwrap(); let got=file.primary_tag().unwrap(); assert_eq!(got.title().as_deref(),Some("Żółć 東京")); assert_eq!(got.artist().as_deref(),Some("Artist")); assert_eq!(got.track(),Some(3)); assert_eq!(got.track_total(),Some(12)); assert_eq!(got.get_string(ItemKey::FlagCompilation),Some("1")); std::fs::remove_dir_all(root).unwrap();}
}
