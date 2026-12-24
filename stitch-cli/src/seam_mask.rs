use crate::registration::cosine_feather_weight;

/// Finds a minimum-energy vertical seam across an overlap strip (`overlap_w` x `height`)
/// using dynamic programming (GraphCut/Min-Cut style optimal seam for reflection avoidance).
///
/// Returns `seam_x[y]` in `0..overlap_w` for each row `y`.
pub fn find_min_energy_vertical_seam(
    canvas_rgb16: &[u16],
    canvas_w: usize,
    layer_rgb16: &[u16],
    layer_w: usize,
    layer_h: usize,
    layer_left: usize,
    layer_top: usize,
    overlap_w: usize,
) -> Vec<usize> {
    if overlap_w == 0 || layer_h == 0 {
        return vec![0; layer_h];
    }

    let mut dp = vec![0.0f64; layer_h * overlap_w];
    let mut back = vec![0u8; layer_h * overlap_w]; // 0 = up-left, 1 = up, 2 = up-right

    let pixel_cost = |x: usize, y: usize| -> f64 {
        let cx = layer_left + x;
        let cy = layer_top + y;
        let c_off = (cy * canvas_w + cx) * 3;
        let l_off = (y * layer_w + x) * 3;
        if c_off + 2 >= canvas_rgb16.len() || l_off + 2 >= layer_rgb16.len() {
            return 0.0;
        }
        let dr = (canvas_rgb16[c_off] as f64 - layer_rgb16[l_off] as f64).abs();
        let dg = (canvas_rgb16[c_off + 1] as f64 - layer_rgb16[l_off + 1] as f64).abs();
        let db = (canvas_rgb16[c_off + 2] as f64 - layer_rgb16[l_off + 2] as f64).abs();
        dr + dg + db
    };

    for x in 0..overlap_w {
        dp[x] = pixel_cost(x, 0);
    }

    for y in 1..layer_h {
        let prev_row = (y - 1) * overlap_w;
        let cur_row = y * overlap_w;
        for x in 0..overlap_w {
            let mut best_val = dp[prev_row + x];
            let mut best_dir = 1u8;

            if x > 0 && dp[prev_row + x - 1] < best_val {
                best_val = dp[prev_row + x - 1];
                best_dir = 0;
            }
            if x + 1 < overlap_w && dp[prev_row + x + 1] < best_val {
                best_val = dp[prev_row + x + 1];
                best_dir = 2;
            }
            dp[cur_row + x] = best_val + pixel_cost(x, y);
            back[cur_row + x] = best_dir;
        }
    }

    // Backtrack from minimum cost column in the bottom row
    let last_row = (layer_h - 1) * overlap_w;
    let mut best_x = 0usize;
    let mut best_total = dp[last_row];
    for x in 1..overlap_w {
        if dp[last_row + x] < best_total {
            best_total = dp[last_row + x];
            best_x = x;
        }
    }

    let mut seam = vec![0usize; layer_h];
    seam[layer_h - 1] = best_x;
    for y in (1..layer_h).rev() {
        let dir = back[y * overlap_w + best_x];
        best_x = match dir {
            0 => best_x.saturating_sub(1),
            2 => (best_x + 1).min(overlap_w - 1),
            _ => best_x,
        };
        seam[y - 1] = best_x;
    }

    seam
}

/// Converts a per-row seam into a 16-bit feathered Photoshop User Mask (`0..=65535`).
/// Pixels well left of the seam get `0` (hidden), pixels well right get `65535` (visible),
/// and a `feather_px`-wide band centered on `seam[y]` transitions smoothly via raised-cosine.
pub fn build_feathered_user_mask16(
    layer_w: usize,
    layer_h: usize,
    seam: &[usize],
    feather_px: usize,
    valid_pixels: Option<&[u8]>,
) -> Vec<u16> {
    let half = (feather_px.max(2) as f32) * 0.5;
    let mut mask = vec![65535u16; layer_w * layer_h];

    for y in 0..layer_h {
        let sx = seam.get(y).copied().unwrap_or(0) as f32;
        for x in 0..layer_w {
            let idx = y * layer_w + x;
            if let Some(valid) = valid_pixels {
                if valid.get(idx).copied().unwrap_or(0) == 0 {
                    mask[idx] = 0;
                    continue;
                }
            }
            let xf = x as f32;
            let val = if xf <= sx - half {
                0.0
            } else if xf >= sx + half {
                1.0
            } else {
                cosine_feather_weight((xf - (sx - half)) / (2.0 * half))
            };
            mask[idx] = (val * 65535.0).round().clamp(0.0, 65535.0) as u16;
        }
    }

    mask
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn min_energy_seam_avoids_high_contrast_reflection_block() {
        let w = 16usize;
        let h = 12usize;
        let canvas = vec![20000u16; w * h * 3];
        let mut layer = vec![20000u16; w * h * 3];

        // Put a bright glass reflection on the left half of the overlap (x in 0..4)
        for y in 0..h {
            for x in 0..4 {
                let off = (y * w + x) * 3;
                layer[off] = 65000;
                layer[off + 1] = 65000;
                layer[off + 2] = 65000;
            }
        }

        let seam = find_min_energy_vertical_seam(&canvas, w, &layer, w, h, 0, 0, 8);
        assert_eq!(seam.len(), h);
        // Every row's seam should stay in the zero-cost region x >= 4
        assert!(seam.iter().all(|&x| x >= 4), "seam={seam:?}");

        let mask = build_feathered_user_mask16(w, h, &seam, 4, None);
        assert_eq!(mask[0], 0);
        assert_eq!(mask[w - 1], 65535);
    }
}
