use crate::image_io::DecodedImage;
use std::f32::consts::PI;

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct AlignmentResult {
    /// Horizontal offset of the right frame relative to the left frame's top-left corner.
    pub offset_x: i32,
    /// Vertical offset of the right frame relative to the left frame's top-left corner.
    pub offset_y: i32,
    /// Normalized cross-correlation confidence in [-1.0, 1.0].
    pub confidence: f32,
}

#[derive(Debug, Clone, Copy)]
pub struct GainFactors {
    pub r: f32,
    pub g: f32,
    pub b: f32,
}

fn to_gray_f32(img: &DecodedImage) -> Vec<f32> {
    let n = (img.width as usize) * (img.height as usize);
    let mut gray = Vec::with_capacity(n);
    for px in img.rgb16.chunks_exact(3) {
        gray.push(px[0] as f32 * 0.2126 + px[1] as f32 * 0.7152 + px[2] as f32 * 0.0722);
    }
    gray
}

/// Estimates the translation `(offset_x, offset_y)` placing `next` relative to `prev`
/// by maximizing normalized cross-correlation (NCC) across candidate overlap bands.
///
/// Serves as the pure-Rust registration core in MVP; can be swapped with OpenCV
/// `AKAZE/SIFT + RANSAC` homography warping for heavy perspective distortion.
pub fn estimate_pairwise_translation(prev: &DecodedImage, next: &DecodedImage) -> AlignmentResult {
    let prev_g = to_gray_f32(prev);
    let next_g = to_gray_f32(next);

    let pw = prev.width as i32;
    let ph = prev.height as i32;
    let nw = next.width as i32;
    let nh = next.height as i32;

    // Search overlap widths from 10% to 45% of min width, sampled coarsely then refined.
    let min_w = pw.min(nw);
    let min_overlap = (min_w / 10).max(8);
    let max_overlap = ((min_w * 45) / 100).max(min_overlap + 1);
    let max_dy = (ph.min(nh) / 10).min(16);

    let stride = if min_w > 128 { 4 } else { 2 };
    let mut best = AlignmentResult {
        offset_x: (pw - min_overlap).max(0),
        offset_y: 0,
        confidence: -1.0,
    };

    let mut step_ov = min_overlap;
    while step_ov <= max_overlap {
        let ox = pw - step_ov;
        for oy in (-max_dy..=max_dy).step_by(2) {
            let y_start = oy.max(0);
            let y_end = ph.min(oy + nh);
            if y_end - y_start < 8 {
                continue;
            }

            let mut sum_a = 0.0f64;
            let mut sum_b = 0.0f64;
            let mut count = 0usize;

            let mut y = y_start;
            while y < y_end {
                let py = y as usize;
                let ny = (y - oy) as usize;
                let mut x = 0;
                while x < step_ov {
                    let px = (ox + x) as usize;
                    let nx = x as usize;
                    sum_a += prev_g[py * (pw as usize) + px] as f64;
                    sum_b += next_g[ny * (nw as usize) + nx] as f64;
                    count += 1;
                    x += stride;
                }
                y += stride;
            }

            if count < 16 {
                continue;
            }
            let mean_a = sum_a / count as f64;
            let mean_b = sum_b / count as f64;

            let mut num = 0.0f64;
            let mut den_a = 0.0f64;
            let mut den_b = 0.0f64;

            y = y_start;
            while y < y_end {
                let py = y as usize;
                let ny = (y - oy) as usize;
                let mut x = 0;
                while x < step_ov {
                    let px = (ox + x) as usize;
                    let nx = x as usize;
                    let da = prev_g[py * (pw as usize) + px] as f64 - mean_a;
                    let db = next_g[ny * (nw as usize) + nx] as f64 - mean_b;
                    num += da * db;
                    den_a += da * da;
                    den_b += db * db;
                    x += stride;
                }
                y += stride;
            }

            let denom = (den_a * den_b).sqrt();
            if denom < 1e-6 {
                continue;
            }
            let ncc = (num / denom) as f32;
            if ncc > best.confidence {
                best = AlignmentResult {
                    offset_x: ox,
                    offset_y: oy,
                    confidence: ncc,
                };
            }
        }
        step_ov += stride;
    }

    best
}

/// Computes per-channel gain compensation multipliers aligning `next`'s exposure
/// to `prev` across their overlapping region (clamped to `[0.65, 1.50]`).
pub fn estimate_block_gain_factors(
    prev: &DecodedImage,
    next: &DecodedImage,
    align: AlignmentResult,
) -> GainFactors {
    let pw = prev.width as i32;
    let ph = prev.height as i32;
    let nw = next.width as i32;
    let nh = next.height as i32;

    let x_start = align.offset_x.max(0);
    let x_end = pw.min(align.offset_x + nw);
    let y_start = align.offset_y.max(0);
    let y_end = ph.min(align.offset_y + nh);

    if x_end <= x_start || y_end <= y_start {
        return GainFactors {
            r: 1.0,
            g: 1.0,
            b: 1.0,
        };
    }

    let mut sum_prev = [0.0f64; 3];
    let mut sum_next = [0.0f64; 3];
    let mut count = 0usize;

    for y in y_start..y_end {
        let py = y as usize;
        let ny = (y - align.offset_y) as usize;
        for x in x_start..x_end {
            let px = x as usize;
            let nx = (x - align.offset_x) as usize;
            let po = (py * (pw as usize) + px) * 3;
            let no = (ny * (nw as usize) + nx) * 3;
            for c in 0..3 {
                sum_prev[c] += prev.rgb16[po + c] as f64;
                sum_next[c] += next.rgb16[no + c] as f64;
            }
            count += 1;
        }
    }

    if count == 0 {
        return GainFactors {
            r: 1.0,
            g: 1.0,
            b: 1.0,
        };
    }

    let calc = |c: usize| -> f32 {
        let p = sum_prev[c] / count as f64;
        let n = sum_next[c] / count as f64;
        if n < 100.0 || p < 100.0 {
            1.0
        } else {
            ((p / n) as f32).clamp(0.65, 1.50)
        }
    };

    GainFactors {
        r: calc(0),
        g: calc(1),
        b: calc(2),
    }
}

pub fn apply_gain_factors(img: &mut DecodedImage, gain: GainFactors) {
    for px in img.rgb16.chunks_exact_mut(3) {
        px[0] = (px[0] as f32 * gain.r).round().clamp(0.0, 65535.0) as u16;
        px[1] = (px[1] as f32 * gain.g).round().clamp(0.0, 65535.0) as u16;
        px[2] = (px[2] as f32 * gain.b).round().clamp(0.0, 65535.0) as u16;
    }
}

/// Smooth raised-cosine feather curve in `[0, 1]`.
pub fn cosine_feather_weight(t: f32) -> f32 {
    let clamped = t.clamp(0.0, 1.0);
    0.5 * (1.0 - (PI * clamped).cos())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn make_textured_canvas(width: u32, height: u32) -> DecodedImage {
        let mut rgb16 = vec![0u16; (width as usize) * (height as usize) * 3];
        for y in 0..height {
            for x in 0..width {
                let off = ((y * width + x) * 3) as usize;
                let v = (((x * 13 + y * 29) ^ (x.wrapping_mul(y))) % 60000) as u16;
                rgb16[off] = v.saturating_add(4000);
                rgb16[off + 1] = ((v / 2).saturating_add((x * 180) as u16)).min(65535);
                rgb16[off + 2] = ((v / 3).saturating_add((y * 220) as u16)).min(65535);
            }
        }
        DecodedImage {
            width,
            height,
            rgb16,
        }
    }

    fn crop(img: &DecodedImage, rx: u32, ry: u32, rw: u32, rh: u32) -> DecodedImage {
        let mut rgb16 = vec![0u16; (rw as usize) * (rh as usize) * 3];
        for y in 0..rh {
            for x in 0..rw {
                let src = (((ry + y) * img.width + (rx + x)) * 3) as usize;
                let dst = ((y * rw + x) * 3) as usize;
                rgb16[dst..dst + 3].copy_from_slice(&img.rgb16[src..src + 3]);
            }
        }
        DecodedImage {
            width: rw,
            height: rh,
            rgb16,
        }
    }

    #[test]
    fn ncc_registration_recovers_true_horizontal_overlap_and_gain() {
        let canvas = make_textured_canvas(160, 80);
        let left = crop(&canvas, 0, 0, 96, 80);
        let mut right = crop(&canvas, 68, 0, 92, 80);

        // Simulate slightly darker exhibition case exposure on right frame.
        apply_gain_factors(
            &mut right,
            GainFactors {
                r: 0.8,
                g: 0.8,
                b: 0.8,
            },
        );

        let align = estimate_pairwise_translation(&left, &right);
        assert!(
            (align.offset_x - 68).abs() <= 4,
            "offset_x={}",
            align.offset_x
        );
        assert!(align.offset_y.abs() <= 2, "offset_y={}", align.offset_y);
        assert!(align.confidence > 0.9, "confidence={}", align.confidence);

        let gain = estimate_block_gain_factors(&left, &right, align);
        assert!(gain.r > 1.1 && gain.r < 1.4, "gain.r={}", gain.r);
    }

    #[test]
    fn cosine_feather_weight_is_monotonic_and_bounded() {
        assert!((cosine_feather_weight(0.0) - 0.0).abs() < 1e-6);
        assert!((cosine_feather_weight(0.5) - 0.5).abs() < 1e-6);
        assert!((cosine_feather_weight(1.0) - 1.0).abs() < 1e-6);
    }
}
