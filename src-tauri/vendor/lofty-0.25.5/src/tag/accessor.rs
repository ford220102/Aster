use crate::tag::items::Timestamp;

use std::borrow::Cow;

#[cfg(doc)]
use crate::{
	ogg::tag::VorbisComments,
	tag::{ItemKey, Tag, TagType},
};

// This defines the `Accessor` trait, used to define unified getters/setters for commonly
// accessed tag values.
//
// Explicit identifiers avoid a procedural identifier concatenation dependency.
macro_rules! accessor_trait {
    ($($get:ident, $set:ident, $remove:ident, $label:literal => $ret:ty, $owned:ty;)+) => {
		/// Provides convenience accessors for metadata fields common across tag formats.
		///
		/// For tag formats supporting multiple values, setter methods **overwrite** existing
		/// values, rather than append. If multi-value support is needed, consider using the
		/// format-specific methods. For example: [`Tag::push()`] or [`VorbisComments::push()`].
		///
		/// `Accessor` intentionally exposes only a small set of common tag metadata. Additional standard fields
		/// remain available using [`ItemKey`] through the [`Tag`]'s item APIs.
		pub trait Accessor {
            $(
                accessor_trait! { @GET_METHOD [$get, $label] Option<$ret> }
                accessor_trait! { @SET_METHOD [$get, $set, $label] $owned }
                accessor_trait! { @REMOVE_METHOD [$get, $set, $remove, $label] }
            )+
        }
	};
	(@GET_METHOD [$get:ident, $label:literal] Option<$ret_ty:ty>) => {
		#[doc = concat!("Returns the ", $label, ".")]
		///
		/// For formats that support multiple definitions of the same item, this will only return the first occurrence.
		///
		/// To retrieve all occurrences of an item, use [`Tag::get_items()`] or format-specific
		/// methods such as [`VorbisComments::get_all()`].
		///
		/// # Example
		///
		/// ```rust
		/// use lofty::tag::{Tag, Accessor};
		///
		/// # let tag_type = lofty::tag::TagType::Id3v2;
		/// let mut tag = Tag::new(tag_type);
		#[doc = concat!("assert_eq!(tag.", stringify!($get), "(), None);")]
		/// ```
		fn $get (&self) -> Option<$ret_ty> { None }
	};
	(@SET_METHOD [$get:ident, $set:ident, $label:literal] $owned_ty:ty) => {
		#[doc = concat!("Sets the ", $label, ".")]
		///
		/// For formats that support multiple definitions of the same item, this will remove **all**
		/// existing values, and replace them with `value`.
		///
		/// To define multiple values, consider using the format-specific methods.
		/// For example: [`Tag::push()`] or [`VorbisComments::push()`].
		///
		/// # Example
		///
		/// ```rust,ignore
		/// use lofty::tag::{Tag, Accessor};
		///
		/// let mut tag = Tag::new(tag_type);
		#[doc = concat!("tag.", stringify!($set), "(value);")]
		///
		#[doc = concat!("assert_eq!(tag.", stringify!($get), "(), Some(value));")]
		/// ```
		fn $set (&mut self , _value: $owned_ty) {}
	};
	(@REMOVE_METHOD [$get:ident, $set:ident, $remove:ident, $label:literal]) => {
		#[doc = concat!("Removes the ", $label)]
		///
		/// # Example
		///
		/// ```rust,ignore
		/// use lofty::tag::{Tag, Accessor};
		///
		/// let mut tag = Tag::new(tag_type);
		#[doc = concat!("tag.", stringify!($set), "(value);")]
		///
		#[doc = concat!("assert_eq!(tag.", stringify!($get), "(), Some(value));")]
		///
		#[doc = concat!("tag.", stringify!($remove), "();")]
		///
		#[doc = concat!("assert_eq!(tag.", stringify!($get), "(), None);")]
		/// ```
		fn $remove (&mut self) {}
	};

}

accessor_trait! {
    artist, set_artist, remove_artist, "artist" => Cow<'_, str>, String;
    title, set_title, remove_title, "title" => Cow<'_, str>, String;
    album, set_album, remove_album, "album" => Cow<'_, str>, String;
    genre, set_genre, remove_genre, "genre" => Cow<'_, str>, String;
    track, set_track, remove_track, "track" => u32, u32;
    track_total, set_track_total, remove_track_total, "track total" => u32, u32;
    disk, set_disk, remove_disk, "disk" => u32, u32;
    disk_total, set_disk_total, remove_disk_total, "disk total" => u32, u32;
    date, set_date, remove_date, "date" => Timestamp, Timestamp;
    comment, set_comment, remove_comment, "comment" => Cow<'_, str>, String;
}
