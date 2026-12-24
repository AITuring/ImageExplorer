# stitch-cli (Phase 3.1 MVP)

零外部依赖的纯 Rust 原型，提供：
- 与 `ROADMAP_2027.md` 3.2 一致的 CLI 协议：`--mode` / `--bit-depth` / `--output-format auto-psd` / `--output` / `--progress-json`
- 二进制 16-bit / 8-bit 多图层 PSD（v1，≤ 30,000px）与 PSB（v2，> 30,000px）写入器（含降采样 `Image Data` 合成预览段）
- 实时 NDJSON `--progress-json` 输出，可直接与 `ImageExplorer` 右键菜单进度条联调

## 构建与测试

```bash
cargo test --manifest-path stitch-cli/Cargo.toml
cargo build --release --manifest-path stitch-cli/Cargo.toml
```

## 联调示例

```bash
./stitch-cli/target/release/stitch-cli \
  --mode homography \
  --bit-depth 16 \
  --output-format auto-psd \
  --output "/tmp/scroll_aligned.psd" \
  --progress-json \
  img_01.tif img_02.tif img_03.tif
```

后续迭代可在 `build_mvp_aligned_layers` 处接入 TIFF/RAW 解码、OpenCV `AKAZE/SIFT + RANSAC` 配准、Block Gain Compensation、GraphCut 羽化蒙版与 ICC Profile Resource Block (`1039`)。
