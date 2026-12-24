use crate::image_io::DecodedImage;
use std::f32::consts::PI;

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct AlignmentResult {
    pub offset_x: i32,
    pub offset_y: i32,
    pub confidence: f32,
}

#[derive(Debug, Clone, Copy)]
pub struct GainFactors {
    pub r: f32,
    pub g: f32,
    pub b: f32,
}

/// 3x3 row-major homography matrix mapping source point `(x, y, 1)` to destination `(x', y', w')`.
#[derive(Debug, Clone, Copy)]
pub struct Homography {
    pub m: [f64; 9],
}

impl Homography {
    #[allow(dead_code)]
    pub fn identity() -> Self {
        Self {
            m: [1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0],
        }
    }

    #[allow(dead_code)]
    pub fn translation(tx: f64, ty: f64) -> Self {
        Self {
            m: [1.0, 0.0, tx, 0.0, 1.0, ty, 0.0, 0.0, 1.0],
        }
    }

    pub fn apply(&self, x: f64, y: f64) -> (f64, f64) {
        let w = self.m[6] * x + self.m[7] * y + self.m[8];
        if w.abs() < 1e-12 {
            return (x, y);
        }
        let ox = (self.m[0] * x + self.m[1] * y + self.m[2]) / w;
        let oy = (self.m[3] * x + self.m[4] * y + self.m[5]) / w;
        (ox, oy)
    }

    pub fn inverse(&self) -> Option<Self> {
        let m = &self.m;
        let c00 = m[4] * m[8] - m[5] * m[7];
        let c01 = -(m[3] * m[8] - m[5] * m[6]);
        let c02 = m[3] * m[7] - m[4] * m[6];

        let c10 = -(m[1] * m[8] - m[2] * m[7]);
        let c11 = m[0] * m[8] - m[2] * m[6];
        let c12 = -(m[0] * m[7] - m[1] * m[6]);

        let c20 = m[1] * m[5] - m[2] * m[4];
        let c21 = -(m[0] * m[5] - m[2] * m[3]);
        let c22 = m[0] * m[4] - m[1] * m[3];

        let det = m[0] * c00 + m[1] * c01 + m[2] * c02;
        if det.abs() < 1e-12 {
            return None;
        }
        let inv_det = 1.0 / det;
        Some(Self {
            m: [
                c00 * inv_det,
                c10 * inv_det,
                c20 * inv_det,
                c01 * inv_det,
                c11 * inv_det,
                c21 * inv_det,
                c02 * inv_det,
                c12 * inv_det,
                c22 * inv_det,
            ],
        })
    }
}

#[derive(Debug, Clone, Copy)]
struct Keypoint {
    x: f64,
    y: f64,
    #[allow(dead_code)]
    strength: f32,
    desc: u64,
}

fn to_gray_f32(img: &DecodedImage) -> Vec<f32> {
    let n = (img.width as usize) * (img.height as usize);
    let mut gray = Vec::with_capacity(n);
    for px in img.rgb16.chunks_exact(3) {
        gray.push(px[0] as f32 * 0.2126 + px[1] as f32 * 0.7152 + px[2] as f32 * 0.0722);
    }
    gray
}

/// Extracts high-gradient corners with a 64-bit BRIEF-style binary ring descriptor.
fn detect_keypoints(gray: &[f32], width: usize, height: usize, max_kp: usize) -> Vec<Keypoint> {
    if width < 16 || height < 16 {
        return Vec::new();
    }
    let step = (width.min(height) / 48).clamp(2, 6);
    let margin = 6usize;
    let mut raw: Vec<(usize, usize, f32)> = Vec::new();

    for y in (margin..height.saturating_sub(margin)).step_by(step) {
        for x in (margin..width.saturating_sub(margin)).step_by(step) {
            let idx = y * width + x;
            let gx = gray[idx + 1] - gray[idx - 1];
            let gy = gray[idx + width] - gray[idx - width];
            let gxx = gx * gx;
            let gyy = gy * gy;
            let gxy = gx * gy;
            // Corner response proxy
            let trace = gxx + gyy;
            let det = gxx * gyy - gxy * gxy;
            let score = (det.abs().sqrt() + 0.1 * trace).sqrt();
            if score > 250.0 {
                raw.push((x, y, score));
            }
        }
    }

    raw.sort_by(|a, b| b.2.partial_cmp(&a.2).unwrap_or(std::cmp::Ordering::Equal));
    raw.truncate(max_kp);

    let pairs: [(isize, isize, isize, isize); 64] = core::array::from_fn(|i| {
        let a1 = (i as f32) * 0.392_699_1;
        let a2 = a1 + 1.570_796_4;
        let r1 = ((i % 4) as isize + 2) as f32;
        let r2 = (((i + 2) % 4) as isize + 2) as f32;
        (
            (a1.cos() * r1).round() as isize,
            (a1.sin() * r1).round() as isize,
            (a2.cos() * r2).round() as isize,
            (a2.sin() * r2).round() as isize,
        )
    });

    raw.into_iter()
        .map(|(x, y, strength)| {
            let mut desc = 0u64;
            for (bit, &(dx1, dy1, dx2, dy2)) in pairs.iter().enumerate() {
                let x1 = (x as isize + dx1).clamp(0, (width - 1) as isize) as usize;
                let y1 = (y as isize + dy1).clamp(0, (height - 1) as isize) as usize;
                let x2 = (x as isize + dx2).clamp(0, (width - 1) as isize) as usize;
                let y2 = (y as isize + dy2).clamp(0, (height - 1) as isize) as usize;
                if gray[y1 * width + x1] > gray[y2 * width + x2] {
                    desc |= 1u64 << bit;
                }
            }
            Keypoint {
                x: x as f64,
                y: y as f64,
                strength,
                desc,
            }
        })
        .collect()
}

/// Solves 8x8 linear system `A * x = b` via Gaussian elimination with partial pivoting.
fn solve_8x8(mut a: [[f64; 9]; 8]) -> Option<[f64; 8]> {
    for col in 0..8 {
        let mut pivot = col;
        for row in (col + 1)..8 {
            if a[row][col].abs() > a[pivot][col].abs() {
                pivot = row;
            }
        }
        if a[pivot][col].abs() < 1e-12 {
            return None;
        }
        a.swap(col, pivot);
        let div = a[col][col];
        for j in col..9 {
            a[col][j] /= div;
        }
        for row in 0..8 {
            if row == col {
                continue;
            }
            let factor = a[row][col];
            for j in col..9 {
                a[row][j] -= factor * a[col][j];
            }
        }
    }
    let mut sol = [0.0f64; 8];
    for i in 0..8 {
        sol[i] = a[i][8];
    }
    Some(sol)
}

/// Computes exact 4-point DLT homography mapping `src[k] -> dst[k]`.
pub fn compute_homography_4pt(src: [(f64, f64); 4], dst: [(f64, f64); 4]) -> Option<Homography> {
    let mut a = [[0.0f64; 9]; 8];
    for i in 0..4 {
        let (x, y) = src[i];
        let (u, v) = dst[i];
        a[2 * i] = [x, y, 1.0, 0.0, 0.0, 0.0, -u * x, -u * y, u];
        a[2 * i + 1] = [0.0, 0.0, 0.0, x, y, 1.0, -v * x, -v * y, v];
    }
    let h = solve_8x8(a)?;
    Some(Homography {
        m: [h[0], h[1], h[2], h[3], h[4], h[5], h[6], h[7], 1.0],
    })
}

/// Estimates homography mapping `next` coordinates into `prev` coordinate space using
/// corner descriptors + Lowe's ratio test + deterministic RANSAC.
pub fn estimate_ransac_homography(
    prev: &DecodedImage,
    next: &DecodedImage,
) -> Option<(Homography, usize)> {
    let g_prev = to_gray_f32(prev);
    let g_next = to_gray_f32(next);
    let kp_prev = detect_keypoints(&g_prev, prev.width as usize, prev.height as usize, 220);
    let kp_next = detect_keypoints(&g_next, next.width as usize, next.height as usize, 220);

    if kp_prev.len() < 6 || kp_next.len() < 6 {
        return None;
    }

    let mut matches: Vec<((f64, f64), (f64, f64))> = Vec::new();
    for kn in &kp_next {
        let mut best_d = 65u32;
        let mut second_d = 65u32;
        let mut best_p: Option<&Keypoint> = None;
        for kp in &kp_prev {
            let d = (kn.desc ^ kp.desc).count_ones();
            if d < best_d {
                second_d = best_d;
                best_d = d;
                best_p = Some(kp);
            } else if d < second_d {
                second_d = d;
            }
        }
        if let Some(kp) = best_p {
            if best_d <= 14 && (best_d as f32) < (second_d as f32) * 0.8 {
                matches.push(((kn.x, kn.y), (kp.x, kp.y)));
            }
        }
    }

    if matches.len() < 6 {
        return None;
    }

    let mut best_h: Option<Homography> = None;
    let mut best_inliers = 0usize;
    let mut seed: u64 = 0x5EED_CAFE_1234_5678;
    let mut next_rand = || -> usize {
        seed = seed.wrapping_mul(6364136223846793005).wrapping_add(1);
        ((seed >> 33) as usize) % matches.len()
    };

    for _ in 0..160 {
        let i0 = next_rand();
        let i1 = next_rand();
        let i2 = next_rand();
        let i3 = next_rand();
        if i0 == i1 || i0 == i2 || i0 == i3 || i1 == i2 || i1 == i3 || i2 == i3 {
            continue;
        }
        let src = [matches[i0].0, matches[i1].0, matches[i2].0, matches[i3].0];
        let dst = [matches[i0].1, matches[i1].1, matches[i2].1, matches[i3].1];
        let Some(h) = compute_homography_4pt(src, dst) else {
            continue;
        };

        let mut inliers = 0usize;
        for &(s, d) in &matches {
            let (px, py) = h.apply(s.0, s.1);
            let err_sq = (px - d.0).powi(2) + (py - d.1).powi(2);
            if err_sq <= 16.0 {
                inliers += 1;
            }
        }
        if inliers > best_inliers {
            best_inliers = inliers;
            best_h = Some(h);
        }
    }

    if best_inliers >= 6 {
        best_h.map(|h| (h, best_inliers))
    } else {
        None
    }
}

/// Warps `src` by `h` (src -> dst) into a tight bounding box `(top, left, warped_image, valid_mask)`.
pub fn warp_image_homography(
    src: &DecodedImage,
    h: Homography,
) -> Option<(i32, i32, DecodedImage, Vec<u8>)> {
    let inv = h.inverse()?;
    let corners = [
        h.apply(0.0, 0.0),
        h.apply(src.width as f64, 0.0),
        h.apply(0.0, src.height as f64),
        h.apply(src.width as f64, src.height as f64),
    ];
    let min_x = corners
        .iter()
        .map(|c| c.0)
        .fold(f64::INFINITY, f64::min)
        .floor() as i32;
    let min_y = corners
        .iter()
        .map(|c| c.1)
        .fold(f64::INFINITY, f64::min)
        .floor() as i32;
    let max_x = corners
        .iter()
        .map(|c| c.0)
        .fold(f64::NEG_INFINITY, f64::max)
        .ceil() as i32;
    let max_y = corners
        .iter()
        .map(|c| c.1)
        .fold(f64::NEG_INFINITY, f64::max)
        .ceil() as i32;

    let out_w = (max_x - min_x).clamp(1, 32_000) as u32;
    let out_h = (max_y - min_y).clamp(1, 32_000) as u32;
    let mut rgb16 = vec![0u16; (out_w as usize) * (out_h as usize) * 3];
    let mut valid = vec![0u8; (out_w as usize) * (out_h as usize)];

    let sw = src.width as i32;
    let sh = src.height as i32;

    for dy in 0..out_h {
        for dx in 0..out_w {
            let (sx, sy) = inv.apply((min_x + dx as i32) as f64, (min_y + dy as i32) as f64);
            if sx < 0.0 || sy < 0.0 || sx >= (sw - 1) as f64 || sy >= (sh - 1) as f64 {
                continue;
            }
            let x0 = sx.floor() as usize;
            let y0 = sy.floor() as usize;
            let fx = (sx - x0 as f64) as f32;
            let fy = (sy - y0 as f64) as f32;

            let idx00 = (y0 * src.width as usize + x0) * 3;
            let idx10 = idx00 + 3;
            let idx01 = idx00 + (src.width as usize) * 3;
            let idx11 = idx01 + 3;

            let dst_pix = (dy as usize) * (out_w as usize) + (dx as usize);
            let dst_off = dst_pix * 3;
            for c in 0..3 {
                let top =
                    src.rgb16[idx00 + c] as f32 * (1.0 - fx) + src.rgb16[idx10 + c] as f32 * fx;
                let bot =
                    src.rgb16[idx01 + c] as f32 * (1.0 - fx) + src.rgb16[idx11 + c] as f32 * fx;
                let v = top * (1.0 - fy) + bot * fy;
                rgb16[dst_off + c] = v.round().clamp(0.0, 65535.0) as u16;
            }
            valid[dst_pix] = 255;
        }
    }

    Some((
        min_y,
        min_x,
        DecodedImage {
            width: out_w,
            height: out_h,
            rgb16,
        },
        valid,
    ))
}

/// Estimates the translation `(offset_x, offset_y)` placing `next` relative to `prev`
/// by maximizing normalized cross-correlation (NCC) across candidate overlap bands.
pub fn estimate_pairwise_translation(prev: &DecodedImage, next: &DecodedImage) -> AlignmentResult {
    let prev_g = to_gray_f32(prev);
    let next_g = to_gray_f32(next);

    let pw = prev.width as i32;
    let ph = prev.height as i32;
    let nw = next.width as i32;
    let nh = next.height as i32;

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

pub fn cosine_feather_weight(t: f32) -> f32 {
    let clamped = t.clamp(0.0, 1.0);
    0.5 * (1.0 - (PI * clamped).cos())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn homography_4pt_recovers_translation_and_inverts_cleanly() {
        let src = [(0.0, 0.0), (100.0, 0.0), (0.0, 80.0), (100.0, 80.0)];
        let dst = [(40.0, 12.0), (140.0, 12.0), (40.0, 92.0), (140.0, 92.0)];
        let h = compute_homography_4pt(src, dst).expect("4pt homography");
        let (x, y) = h.apply(50.0, 20.0);
        assert!((x - 90.0).abs() < 1e-6);
        assert!((y - 32.0).abs() < 1e-6);

        let inv = h.inverse().expect("invertible");
        let (rx, ry) = inv.apply(x, y);
        assert!((rx - 50.0).abs() < 1e-6);
        assert!((ry - 20.0).abs() < 1e-6);
    }

    #[test]
    fn cosine_feather_weight_is_monotonic_and_bounded() {
        assert!((cosine_feather_weight(0.0) - 0.0).abs() < 1e-6);
        assert!((cosine_feather_weight(0.5) - 0.5).abs() < 1e-6);
        assert!((cosine_feather_weight(1.0) - 1.0).abs() < 1e-6);
    }
}
