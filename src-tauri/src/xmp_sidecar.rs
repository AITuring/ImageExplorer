//! Adobe Lightroom / Capture One compatible `.xmp` sidecar reader & exporter,
//! including the AITuring My Gallery (`mg:*`) metadata namespace
//! (`https://gallery.aituring.xyz/ns/1.0/`).
//!
//! Writes or merges `xmp:Rating`, `xmp:Label`, `mg:*`, `dc:subject`, and
//! `exif:DateTimeOriginal` without disturbing any existing Camera Raw /
//! Lightroom develop adjustments (`crs:*`) in an existing sidecar file.

use regex::Regex;
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;

pub const MG_NAMESPACE: &str = "https://gallery.aituring.xyz/ns/1.0/";
pub const DC_NAMESPACE: &str = "http://purl.org/dc/elements/1.1/";
pub const EXIF_NAMESPACE: &str = "http://ns.adobe.com/exif/1.0/";

pub const MAX_GALLERY_TAGS: usize = 50;
pub const MAX_GALLERY_SOURCES: usize = 10;

const ALLOWED_EDIT_METHODS: &[&str] = &["PixelShift", "FocusStack", "MatrixStitch"];

/// Structured metadata stored in `.xmp` sidecars under the My Gallery
/// (`https://gallery.aituring.xyz/ns/1.0/`), Dublin Core (`dc:`), and EXIF
/// (`exif:`) namespaces.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GalleryXmpMetadata {
    #[serde(default)]
    pub artifact_id: Option<String>,
    #[serde(default)]
    pub artifact_name: Option<String>,
    #[serde(default)]
    pub era: Option<String>,
    #[serde(default)]
    pub artifact_type: Option<String>,
    #[serde(default)]
    pub collection_museum: Option<String>,
    #[serde(default)]
    pub excavation_place: Option<String>,
    /// Actual capture venue. MUST NOT be auto-inferred from `collection_museum`.
    #[serde(default)]
    pub capture_museum: Option<String>,
    #[serde(default)]
    pub catalog_exhibition_id: Option<String>,
    #[serde(default)]
    pub exhibition_name: Option<String>,
    #[serde(default)]
    pub archive_exhibition_id: Option<String>,
    /// Local capture timestamp (`YYYY-MM-DDTHH:MM:SS` or `YYYY-MM-DD`).
    /// Never pad time-of-day when only the date is known.
    #[serde(default)]
    pub date_time_original: Option<String>,
    /// `PixelShift`, `FocusStack`, or `MatrixStitch`.
    #[serde(default)]
    pub edit_method: Option<String>,
    /// `dc:subject` tags (at most 50).
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(default)]
    pub specs_dimensions: Option<String>,
    #[serde(default)]
    pub specs_material: Option<String>,
    #[serde(default)]
    pub specs_weight: Option<String>,
    #[serde(default)]
    pub specs_excavation_code: Option<String>,
    #[serde(default)]
    pub specs_excavation_year: Option<String>,
    /// `mg:Sources` reference URLs (at most 10).
    #[serde(default)]
    pub sources: Vec<String>,
}

/// Map macOS Finder color tag names (English or Chinese) to standard Adobe XMP
/// color labels recognized by Lightroom and Capture One.
pub fn finder_tags_to_xmp_label(tags: &[String]) -> Option<&'static str> {
    for tag in tags {
        let normalized = tag.trim().to_ascii_lowercase();
        match normalized.as_str() {
            "red" | "红色" => return Some("Red"),
            "yellow" | "黄色" => return Some("Yellow"),
            "green" | "绿色" => return Some("Green"),
            "blue" | "蓝色" => return Some("Blue"),
            "purple" | "紫色" => return Some("Purple"),
            _ => {}
        }
    }
    None
}

fn xml_escape(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    for ch in raw.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&apos;"),
            _ => out.push(ch),
        }
    }
    out
}

fn xml_unescape(raw: &str) -> String {
    raw.replace("&quot;", "\"")
        .replace("&apos;", "'")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&amp;", "&")
}

fn clean_opt(value: &Option<String>) -> Option<String> {
    value
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToOwned::to_owned)
}

fn clean_list(items: &[String]) -> Vec<String> {
    let mut out = Vec::new();
    for item in items {
        let trimmed = item.trim();
        if !trimmed.is_empty() && !out.iter().any(|existing: &String| existing == trimmed) {
            out.push(trimmed.to_string());
        }
    }
    out
}

/// Validate My Gallery XMP metadata before writing to disk.
pub fn validate_gallery_xmp(meta: &GalleryXmpMetadata) -> Result<(), String> {
    let tags = clean_list(&meta.tags);
    if tags.len() > MAX_GALLERY_TAGS {
        return Err(format!(
            "dc:subject tags cannot exceed {MAX_GALLERY_TAGS} items (got {})",
            tags.len()
        ));
    }

    let sources = clean_list(&meta.sources);
    if sources.len() > MAX_GALLERY_SOURCES {
        return Err(format!(
            "mg:Sources cannot exceed {MAX_GALLERY_SOURCES} links (got {})",
            sources.len()
        ));
    }
    for url in &sources {
        if !(url.starts_with("https://") || url.starts_with("http://")) {
            return Err(format!(
                "mg:Sources entry must start with http:// or https://: {url}"
            ));
        }
    }

    if let Some(method) = clean_opt(&meta.edit_method) {
        if !ALLOWED_EDIT_METHODS.contains(&method.as_str()) {
            return Err(format!(
                "mg:EditMethod must be one of PixelShift, FocusStack, MatrixStitch (got {method})"
            ));
        }
    }

    if let Some(dt) = clean_opt(&meta.date_time_original) {
        static DATE_RE: OnceLock<Regex> = OnceLock::new();
        let re = DATE_RE.get_or_init(|| {
            Regex::new(
                r"^\d{4}[-:]\d{2}[-:]\d{2}([T ]\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:?\d{2})?)?$",
            )
            .expect("valid datetime regex")
        });
        if !re.is_match(&dt) {
            return Err(format!(
                "exif:DateTimeOriginal must be YYYY-MM-DD or YYYY-MM-DDTHH:MM:SS (got {dt})"
            ));
        }
    }

    Ok(())
}

fn upsert_rdf_attr(xml: &str, attr_name: &str, value: Option<&str>) -> String {
    let attr_pattern = format!(r#"\s+{}=\"[^\"]*\""#, regex::escape(attr_name));
    let attr_re = Regex::new(&attr_pattern).expect("valid attr regex");

    if let Some(val) = value {
        let escaped = xml_escape(val);
        let replacement = format!(r#" {attr_name}="{escaped}""#);
        if attr_re.is_match(xml) {
            return attr_re.replace(xml, replacement.as_str()).into_owned();
        }
        static DESC_OPEN_RE: OnceLock<Regex> = OnceLock::new();
        let desc_re = DESC_OPEN_RE.get_or_init(|| {
            Regex::new(r"<rdf:Description\b").expect("valid rdf:Description regex")
        });
        if desc_re.is_match(xml) {
            return desc_re
                .replace(xml, format!("<rdf:Description{replacement}").as_str())
                .into_owned();
        }
    } else if attr_re.is_match(xml) {
        return attr_re.replace(xml, "").into_owned();
    }

    xml.to_string()
}

fn ensure_xmlns(xml: &str, prefix: &str, uri: &str) -> String {
    let attr = format!("xmlns:{prefix}");
    if xml.contains(&format!(r#"{attr}=""#)) {
        return xml.to_string();
    }
    upsert_rdf_attr(xml, &attr, Some(uri))
}

fn remove_xml_element_block(xml: &str, tag_name: &str) -> String {
    let pattern = format!(
        r"(?s)\s*<{tag}\b[^>]*>.*?</{tag}>",
        tag = regex::escape(tag_name)
    );
    let re = Regex::new(&pattern).expect("valid element block regex");
    re.replace_all(xml, "").into_owned()
}

fn ensure_non_self_closing_description(xml: &str) -> String {
    static SELF_CLOSING_RE: OnceLock<Regex> = OnceLock::new();
    let re = SELF_CLOSING_RE
        .get_or_init(|| Regex::new(r"(?s)(<rdf:Description\b[^>]*?)\s*/>").expect("valid sc re"));
    if re.is_match(xml) {
        return re.replace(xml, "$1>\n  </rdf:Description>").into_owned();
    }
    xml.to_string()
}

fn upsert_rdf_list_element(
    xml: &str,
    tag_name: &str,
    container_tag: &str,
    items: &[String],
) -> String {
    let cleaned = remove_xml_element_block(xml, tag_name);
    if items.is_empty() {
        return cleaned;
    }

    let expanded = ensure_non_self_closing_description(&cleaned);
    let li_lines: Vec<String> = items
        .iter()
        .map(|item| format!("      <rdf:li>{}</rdf:li>", xml_escape(item)))
        .collect();
    let block = format!(
        "\n   <{tag_name}>\n    <{container_tag}>\n{}\n    </{container_tag}>\n   </{tag_name}>",
        li_lines.join("\n")
    );

    if let Some(pos) = expanded.rfind("</rdf:Description>") {
        let mut out = String::with_capacity(expanded.len() + block.len());
        out.push_str(&expanded[..pos]);
        out.push_str(&block);
        out.push('\n');
        out.push_str("  ");
        out.push_str(&expanded[pos..]);
        return out;
    }

    expanded
}

fn read_rdf_attr_or_elem(xml: &str, name: &str) -> Option<String> {
    let attr_pattern = format!(r#"{}\s*=\s*"([^"]*)""#, regex::escape(name));
    let attr_re = Regex::new(&attr_pattern).expect("valid attr read regex");
    if let Some(caps) = attr_re.captures(xml) {
        if let Some(m) = caps.get(1) {
            let unescaped = xml_unescape(m.as_str()).trim().to_string();
            if !unescaped.is_empty() {
                return Some(unescaped);
            }
        }
    }

    let elem_pattern = format!(
        r"(?s)<{tag}\b[^>]*>([^<]*)</{tag}>",
        tag = regex::escape(name)
    );
    let elem_re = Regex::new(&elem_pattern).expect("valid elem read regex");
    if let Some(caps) = elem_re.captures(xml) {
        if let Some(m) = caps.get(1) {
            let unescaped = xml_unescape(m.as_str()).trim().to_string();
            if !unescaped.is_empty() {
                return Some(unescaped);
            }
        }
    }

    None
}

fn read_rdf_list_element(xml: &str, tag_name: &str) -> Vec<String> {
    let block_pattern = format!(
        r"(?s)<{tag}\b[^>]*>(.*?)</{tag}>",
        tag = regex::escape(tag_name)
    );
    let block_re = Regex::new(&block_pattern).expect("valid list block regex");
    let Some(block_caps) = block_re.captures(xml) else {
        return Vec::new();
    };
    let Some(inner) = block_caps.get(1).map(|m| m.as_str()) else {
        return Vec::new();
    };

    static LI_RE: OnceLock<Regex> = OnceLock::new();
    let li_re =
        LI_RE.get_or_init(|| Regex::new(r"(?s)<rdf:li\b[^>]*>(.*?)</rdf:li>").expect("valid li"));

    let mut out = Vec::new();
    for caps in li_re.captures_iter(inner) {
        if let Some(m) = caps.get(1) {
            let value = xml_unescape(m.as_str()).trim().to_string();
            if !value.is_empty() && !out.contains(&value) {
                out.push(value);
            }
        }
    }
    out
}

/// Build a fresh standards-compliant XMP packet or merge `xmp:Rating` /
/// `xmp:Label` into an existing `.xmp` document.
pub fn build_or_merge_xmp(
    existing_xml: Option<&str>,
    rating: u8,
    flag: &str,
    label: Option<&str>,
) -> String {
    // Lightroom convention: rejected photos can use rating -1 when unrated.
    let rating_str = if flag == "reject" && rating == 0 {
        Some("-1".to_string())
    } else if rating > 0 {
        Some(rating.min(5).to_string())
    } else {
        None
    };

    if let Some(existing) = existing_xml.filter(|s| s.contains("<rdf:Description")) {
        let with_rating = upsert_rdf_attr(existing, "xmp:Rating", rating_str.as_deref());
        let with_label = upsert_rdf_attr(&with_rating, "xmp:Label", label);
        return with_label;
    }

    let mut attrs = Vec::new();
    if let Some(ref rating_val) = rating_str {
        attrs.push(format!(r#"xmp:Rating="{rating_val}""#));
    }
    if let Some(label_val) = label {
        attrs.push(format!(r#"xmp:Label="{label_val}""#));
    }
    let attr_block = if attrs.is_empty() {
        String::new()
    } else {
        format!("\n    {}", attrs.join("\n    "))
    };

    format!(
        r#"<?xpacket begin="" id="W5M0MpCehiHzreSzNTczkc9d"?>
<x:xmpmeta xmlns:x="adobe:ns:meta/" x:xmptk="ImageExplorer">
 <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
  <rdf:Description rdf:about=""
    xmlns:xmp="http://ns.adobe.com/xap/1.0/"{attr_block}/>
 </rdf:RDF>
</x:xmpmeta>
<?xpacket end="w"?>
"#
    )
}

/// Build or losslessly merge My Gallery (`mg:*`), `dc:subject`, and
/// `exif:DateTimeOriginal` fields into an existing `.xmp` sidecar document,
/// preserving all Camera Raw / Lightroom `crs:*` and `xmp:*` attributes.
pub fn build_or_merge_gallery_xmp(
    existing_xml: Option<&str>,
    meta: &GalleryXmpMetadata,
) -> Result<String, String> {
    validate_gallery_xmp(meta)?;

    let mut xml = match existing_xml.filter(|s| s.contains("<rdf:Description")) {
        Some(existing) => existing.to_string(),
        None => build_or_merge_xmp(None, 0, "none", None),
    };

    let tags = clean_list(&meta.tags);
    let sources = clean_list(&meta.sources);
    let dt = clean_opt(&meta.date_time_original);

    let mg_fields: [(&str, Option<String>); 16] = [
        ("mg:ArtifactId", clean_opt(&meta.artifact_id)),
        ("mg:ArtifactName", clean_opt(&meta.artifact_name)),
        ("mg:Era", clean_opt(&meta.era)),
        ("mg:ArtifactType", clean_opt(&meta.artifact_type)),
        ("mg:CollectionMuseum", clean_opt(&meta.collection_museum)),
        ("mg:ExcavationPlace", clean_opt(&meta.excavation_place)),
        ("mg:CaptureMuseum", clean_opt(&meta.capture_museum)),
        (
            "mg:CatalogExhibitionId",
            clean_opt(&meta.catalog_exhibition_id),
        ),
        ("mg:ExhibitionName", clean_opt(&meta.exhibition_name)),
        (
            "mg:ArchiveExhibitionId",
            clean_opt(&meta.archive_exhibition_id),
        ),
        ("mg:EditMethod", clean_opt(&meta.edit_method)),
        ("mg:SpecsDimensions", clean_opt(&meta.specs_dimensions)),
        ("mg:SpecsMaterial", clean_opt(&meta.specs_material)),
        ("mg:SpecsWeight", clean_opt(&meta.specs_weight)),
        (
            "mg:SpecsExcavationCode",
            clean_opt(&meta.specs_excavation_code),
        ),
        (
            "mg:SpecsExcavationYear",
            clean_opt(&meta.specs_excavation_year),
        ),
    ];

    let has_mg_data = !sources.is_empty() || mg_fields.iter().any(|(_, v)| v.is_some());
    if has_mg_data {
        xml = ensure_xmlns(&xml, "mg", MG_NAMESPACE);
    }
    if !tags.is_empty() {
        xml = ensure_xmlns(&xml, "dc", DC_NAMESPACE);
    }
    if dt.is_some() {
        xml = ensure_xmlns(&xml, "exif", EXIF_NAMESPACE);
    }

    for (attr, val) in &mg_fields {
        xml = upsert_rdf_attr(&xml, attr, val.as_deref());
    }
    xml = upsert_rdf_attr(&xml, "exif:DateTimeOriginal", dt.as_deref());
    xml = upsert_rdf_list_element(&xml, "dc:subject", "rdf:Bag", &tags);
    xml = upsert_rdf_list_element(&xml, "mg:Sources", "rdf:Seq", &sources);

    Ok(xml)
}

/// Parse My Gallery (`mg:*`), `dc:subject`, and `exif:DateTimeOriginal` fields
/// from an `.xmp` sidecar XML string. Never infers `capture_museum` from
/// `collection_museum` and never pads time-of-day onto date-only values.
pub fn parse_gallery_xmp(xml: &str) -> GalleryXmpMetadata {
    GalleryXmpMetadata {
        artifact_id: read_rdf_attr_or_elem(xml, "mg:ArtifactId"),
        artifact_name: read_rdf_attr_or_elem(xml, "mg:ArtifactName"),
        era: read_rdf_attr_or_elem(xml, "mg:Era"),
        artifact_type: read_rdf_attr_or_elem(xml, "mg:ArtifactType"),
        collection_museum: read_rdf_attr_or_elem(xml, "mg:CollectionMuseum"),
        excavation_place: read_rdf_attr_or_elem(xml, "mg:ExcavationPlace"),
        capture_museum: read_rdf_attr_or_elem(xml, "mg:CaptureMuseum"),
        catalog_exhibition_id: read_rdf_attr_or_elem(xml, "mg:CatalogExhibitionId"),
        exhibition_name: read_rdf_attr_or_elem(xml, "mg:ExhibitionName"),
        archive_exhibition_id: read_rdf_attr_or_elem(xml, "mg:ArchiveExhibitionId"),
        date_time_original: read_rdf_attr_or_elem(xml, "exif:DateTimeOriginal"),
        edit_method: read_rdf_attr_or_elem(xml, "mg:EditMethod"),
        tags: read_rdf_list_element(xml, "dc:subject"),
        specs_dimensions: read_rdf_attr_or_elem(xml, "mg:SpecsDimensions"),
        specs_material: read_rdf_attr_or_elem(xml, "mg:SpecsMaterial"),
        specs_weight: read_rdf_attr_or_elem(xml, "mg:SpecsWeight"),
        specs_excavation_code: read_rdf_attr_or_elem(xml, "mg:SpecsExcavationCode"),
        specs_excavation_year: read_rdf_attr_or_elem(xml, "mg:SpecsExcavationYear"),
        sources: read_rdf_list_element(xml, "mg:Sources"),
    }
}

pub fn sidecar_path_for(photo_path: &Path) -> PathBuf {
    photo_path.with_extension("xmp")
}

/// Read `xmp:Rating` from an existing `.xmp` sidecar if present.
/// Supports both attribute (`xmp:Rating="4"`) and element (`<xmp:Rating>4</xmp:Rating>`)
/// syntax used by Lightroom, Bridge, Capture One, and Photo Mechanic.
/// Returns `Some((rating, flag))` where `-1` maps to `(0, "reject")`.
pub fn read_xmp_culling_state(photo_path: &Path) -> Option<(u8, &'static str)> {
    let xmp_path = sidecar_path_for(photo_path);
    let content = fs::read_to_string(&xmp_path).ok()?;
    parse_xmp_culling_state(&content)
}

pub fn parse_xmp_culling_state(xml: &str) -> Option<(u8, &'static str)> {
    static ATTR_RATING_RE: OnceLock<Regex> = OnceLock::new();
    static ELEM_RATING_RE: OnceLock<Regex> = OnceLock::new();

    let attr_re = ATTR_RATING_RE
        .get_or_init(|| Regex::new(r#"xmp:Rating\s*=\s*"(-?\d+)""#).expect("valid rating attr re"));
    let elem_re = ELEM_RATING_RE.get_or_init(|| {
        Regex::new(r"<xmp:Rating>\s*(-?\d+)\s*</xmp:Rating>").expect("valid rating elem re")
    });

    let raw = attr_re
        .captures(xml)
        .or_else(|| elem_re.captures(xml))
        .and_then(|caps| caps.get(1))
        .and_then(|m| m.as_str().parse::<i8>().ok())?;

    if raw < 0 {
        Some((0, "reject"))
    } else if raw > 0 {
        Some(((raw as u8).min(5), "none"))
    } else {
        None
    }
}

fn write_atomic(xmp_path: &Path, content: &str) -> Result<PathBuf, String> {
    let parent = xmp_path
        .parent()
        .ok_or_else(|| format!("Invalid sidecar path {}", xmp_path.display()))?;
    let file_name = xmp_path
        .file_name()
        .and_then(|n| n.to_str())
        .ok_or_else(|| "Invalid sidecar filename".to_string())?;
    let tmp_path = parent.join(format!(".{file_name}.tmp.{}", std::process::id()));

    fs::write(&tmp_path, content.as_bytes())
        .map_err(|error| format!("Failed to write {}: {error}", tmp_path.display()))?;
    fs::rename(&tmp_path, xmp_path).map_err(|error| {
        let _ = fs::remove_file(&tmp_path);
        format!("Failed to finalize {}: {error}", xmp_path.display())
    })?;

    Ok(xmp_path.to_path_buf())
}

/// Atomically write or update `<stem>.xmp` next to `photo_path`.
pub fn write_xmp_sidecar(
    photo_path: &Path,
    rating: u8,
    flag: &str,
    label: Option<&str>,
) -> Result<PathBuf, String> {
    let xmp_path = sidecar_path_for(photo_path);
    let existing = fs::read_to_string(&xmp_path).ok();
    let content = build_or_merge_xmp(existing.as_deref(), rating, flag, label);
    write_atomic(&xmp_path, &content)
}

/// Read My Gallery (`mg:*`) metadata from `<stem>.xmp` next to `photo_path`.
/// Returns `GalleryXmpMetadata::default()` when no sidecar exists yet.
pub fn read_gallery_xmp_sidecar(photo_path: &Path) -> GalleryXmpMetadata {
    let xmp_path = sidecar_path_for(photo_path);
    let Ok(content) = fs::read_to_string(&xmp_path) else {
        return GalleryXmpMetadata::default();
    };
    parse_gallery_xmp(&content)
}

/// Atomically write or merge My Gallery (`mg:*`) metadata into `<stem>.xmp`
/// next to `photo_path` without disturbing existing Camera Raw / Lightroom edits.
pub fn write_gallery_xmp_sidecar(
    photo_path: &Path,
    meta: &GalleryXmpMetadata,
) -> Result<PathBuf, String> {
    let xmp_path = sidecar_path_for(photo_path);
    let existing = fs::read_to_string(&xmp_path).ok();
    let content = build_or_merge_gallery_xmp(existing.as_deref(), meta)?;
    write_atomic(&xmp_path, &content)
}

#[cfg(test)]
mod tests {
    use super::{
        build_or_merge_gallery_xmp, build_or_merge_xmp, finder_tags_to_xmp_label,
        parse_gallery_xmp, parse_xmp_culling_state, read_gallery_xmp_sidecar,
        read_xmp_culling_state, validate_gallery_xmp, write_gallery_xmp_sidecar, write_xmp_sidecar,
        GalleryXmpMetadata, MG_NAMESPACE,
    };
    use std::fs;
    use std::time::{SystemTime, UNIX_EPOCH};

    #[test]
    fn maps_english_and_chinese_finder_tags_to_xmp_labels() {
        assert_eq!(
            finder_tags_to_xmp_label(&["绿色".to_string()]),
            Some("Green")
        );
        assert_eq!(finder_tags_to_xmp_label(&["Red".to_string()]), Some("Red"));
        assert_eq!(finder_tags_to_xmp_label(&["Custom".to_string()]), None);
    }

    #[test]
    fn generates_fresh_xmp_and_merges_without_clobbering_lightroom_edits() {
        let fresh = build_or_merge_xmp(None, 4, "pick", Some("Green"));
        assert!(fresh.contains(r#"xmp:Rating="4""#));
        assert!(fresh.contains(r#"xmp:Label="Green""#));

        let existing = r#"<x:xmpmeta xmlns:x="adobe:ns:meta/">
 <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
  <rdf:Description rdf:about="" xmlns:xmp="http://ns.adobe.com/xap/1.0/" xmlns:crs="http://ns.adobe.com/camera-raw-settings/1.0/" xmp:Rating="2" crs:Exposure2012="+0.50"/>
 </rdf:RDF>
</x:xmpmeta>"#;

        let merged = build_or_merge_xmp(Some(existing), 5, "pick", Some("Blue"));
        assert!(merged.contains(r#"xmp:Rating="5""#));
        assert!(merged.contains(r#"xmp:Label="Blue""#));
        assert!(merged.contains(r#"crs:Exposure2012="+0.50""#));
    }

    #[test]
    fn writes_sidecar_next_to_raw_file() {
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("clock")
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("imageexplorer-xmp-{stamp}"));
        fs::create_dir_all(&dir).expect("create temp dir");
        let raw_path = dir.join("DSC0010.ARW");
        fs::write(&raw_path, b"raw").expect("write raw");

        let written = write_xmp_sidecar(&raw_path, 5, "pick", Some("Green")).expect("write xmp");
        assert_eq!(written, dir.join("DSC0010.xmp"));
        let xml = fs::read_to_string(&written).expect("read xmp");
        assert!(xml.contains(r#"xmp:Rating="5""#));
        assert!(xml.contains(r#"xmp:Label="Green""#));

        fs::remove_dir_all(dir).expect("cleanup temp dir");
    }

    #[test]
    fn reads_rating_and_reject_from_existing_xmp_sidecar() {
        assert_eq!(
            parse_xmp_culling_state(r#"<rdf:Description xmp:Rating="4"/>"#),
            Some((4, "none"))
        );
        assert_eq!(
            parse_xmp_culling_state(
                "<rdf:Description><xmp:Rating>-1</xmp:Rating></rdf:Description>"
            ),
            Some((0, "reject"))
        );

        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("clock")
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("imageexplorer-xmp-read-{stamp}"));
        fs::create_dir_all(&dir).expect("create temp dir");
        let raw_path = dir.join("DSC0099.NEF");
        fs::write(&raw_path, b"raw").expect("write raw");
        write_xmp_sidecar(&raw_path, 3, "none", None).expect("write xmp");
        assert_eq!(read_xmp_culling_state(&raw_path), Some((3, "none")));

        fs::remove_dir_all(dir).expect("cleanup temp dir");
    }

    #[test]
    fn gallery_xmp_roundtrips_losslessly_and_preserves_crs_and_invariants() {
        let existing_acr = r#"<?xpacket begin="" id="W5M0MpCehiHzreSzNTczkc9d"?>
<x:xmpmeta xmlns:x="adobe:ns:meta/">
 <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
  <rdf:Description rdf:about=""
    xmlns:xmp="http://ns.adobe.com/xap/1.0/"
    xmlns:crs="http://ns.adobe.com/camera-raw-settings/1.0/"
    xmp:Rating="5"
    xmp:Label="Green"
    crs:Exposure2012="+0.35"
    crs:WhiteBalance="Custom"/>
 </rdf:RDF>
</x:xmpmeta>
<?xpacket end="w"?>"#;

        let meta = GalleryXmpMetadata {
            artifact_id: None,
            artifact_name: Some("错金银云纹铜犀尊".to_string()),
            era: Some("西汉".to_string()),
            artifact_type: Some("青铜器".to_string()),
            collection_museum: Some("中国国家博物馆".to_string()),
            excavation_place: Some("陕西兴平豆马村".to_string()),
            // Intentionally None: must never be auto-inferred from collection_museum
            capture_museum: None,
            catalog_exhibition_id: Some("exh-2026-01".to_string()),
            exhibition_name: Some("古代中国".to_string()),
            archive_exhibition_id: None,
            // Date-only: must not pad 00:00:00 or 12:00:00
            date_time_original: Some("2026-10-05".to_string()),
            edit_method: Some("PixelShift".to_string()),
            tags: vec!["西汉".to_string(), "错金银 & 鎏金".to_string()],
            specs_dimensions: Some("高34.1cm 长58.1cm".to_string()),
            specs_material: Some("青铜".to_string()),
            specs_weight: Some("13.3kg".to_string()),
            specs_excavation_code: None,
            specs_excavation_year: Some("1963".to_string()),
            sources: vec![
                "https://www.chnmuseum.cn/zp/zpml/201812/t20181218_25735.shtml".to_string(),
            ],
        };

        let merged =
            build_or_merge_gallery_xmp(Some(existing_acr), &meta).expect("merge gallery xmp");
        assert!(merged.contains(&format!(r#"xmlns:mg="{MG_NAMESPACE}""#)));
        assert!(merged.contains(r#"crs:Exposure2012="+0.35""#));
        assert!(merged.contains(r#"xmp:Rating="5""#));
        assert!(merged.contains(r#"xmp:Label="Green""#));
        assert!(!merged.contains("mg:CaptureMuseum"));
        assert!(merged.contains(r#"exif:DateTimeOriginal="2026-10-05""#));

        let parsed = parse_gallery_xmp(&merged);
        assert_eq!(parsed, meta);
    }

    #[test]
    fn gallery_xmp_validates_tag_source_limits_edit_method_and_date() {
        let mut too_many_tags = GalleryXmpMetadata::default();
        too_many_tags.tags = (0..51).map(|i| format!("tag-{i}")).collect();
        assert!(validate_gallery_xmp(&too_many_tags).is_err());

        let mut too_many_sources = GalleryXmpMetadata::default();
        too_many_sources.sources = (0..11)
            .map(|i| format!("https://example.com/ref-{i}"))
            .collect();
        assert!(validate_gallery_xmp(&too_many_sources).is_err());

        let bad_method = GalleryXmpMetadata {
            edit_method: Some("HDRMerge".to_string()),
            ..Default::default()
        };
        assert!(validate_gallery_xmp(&bad_method).is_err());

        let bad_url = GalleryXmpMetadata {
            sources: vec!["ftp://example.com/file".to_string()],
            ..Default::default()
        };
        assert!(validate_gallery_xmp(&bad_url).is_err());

        let bad_date = GalleryXmpMetadata {
            date_time_original: Some("2026年10月".to_string()),
            ..Default::default()
        };
        assert!(validate_gallery_xmp(&bad_date).is_err());
    }

    #[test]
    fn gallery_xmp_disk_roundtrip_updates_sidecar_atomically() {
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("clock")
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("imageexplorer-mg-xmp-{stamp}"));
        fs::create_dir_all(&dir).expect("create temp dir");
        let raw_path = dir.join("DSC0500.ARW");
        fs::write(&raw_path, b"arw").expect("seed raw");

        let meta = GalleryXmpMetadata {
            artifact_id: Some("175".to_string()),
            artifact_name: Some("青铜大克鼎".to_string()),
            capture_museum: Some("上海博物馆".to_string()),
            edit_method: Some("FocusStack".to_string()),
            tags: vec!["西周".to_string(), "青铜器".to_string()],
            ..Default::default()
        };

        write_gallery_xmp_sidecar(&raw_path, &meta).expect("write mg xmp");
        let reloaded = read_gallery_xmp_sidecar(&raw_path);
        assert_eq!(reloaded, meta);

        fs::remove_dir_all(dir).expect("cleanup temp dir");
    }
}
