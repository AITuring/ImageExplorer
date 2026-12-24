# stitch-cli

零外部依赖的纯 Rust 多帧影像拼接 CLI，面向博物馆长卷、青铜器拓片与展柜多张拼图场景，直接输出可无缝进 Adobe Photoshop 精修的 **16-bit / 8-bit 多图层 PSD/PSB** 文件，并通过 NDJSON `--progress-json` 协议与 ImageExplorer 桌面端实时联动。

## 核心特性

- **多格式图像解码（`src/image_io.rs`）**：
  - 原生纯 Rust 解析 8-bit / 16-bit **PPM (P6)** 与 **TIFF**（支持 Uncompressed `1`、LZW `5`、PackBits `32773` 与 Horizontal Differencing Predictor `2`，兼容 Little/Big-Endian 及多条带 Stripped 布局）。
  - 遇到 Deflate/ZIP 压缩 TIFF、PNG、JPEG、HEIF 或相机 RAW 时，自动在 macOS 上调用系统 `/usr/bin/sips` 转为临时无损 TIFF 后解码，无需安装 ImageMagick 或 OpenCV。
- **几何配准与光影补偿（`src/registration.rs`）**：
  - `homography` 模式：纯 Rust 角点检测 + 64-bit BRIEF 描述子 + Lowe Ratio 匹配 + 4-pt DLT **RANSAC 单应性估计** + 双线性重采样；当展柜玻璃或纯色背景导致特征点不足时，自动安全回退至 **NCC 归一化互相关平移配准**。
  - **Block Gain Compensation**：在重叠区按通道统计增益并平滑拉平上下/左右展柜照度断层。
- **最小能量缝合线 + 真 Photoshop 羽化蒙版（`src/seam_mask.rs`）**：
  - 在相邻帧重叠区域使用动态规划求解最小能量垂直缝合线，再通过升余弦（raised-cosine）过渡生成可调宽度的 **16-bit 羽化蒙版**。
  - 以标准 Photoshop **Layer User Mask**（`channel_id = -2` + 20-byte Layer Mask Data 块）写入每个叠加图层，在 Photoshop 中可随时用画笔无损擦除玻璃反光或微调接缝。
- **PSD / PSB 双端兼容写入（`src/psd_writer.rs`）**：
  - `--output-format auto-psd` 在画布宽高 ≤ 30,000px 时输出 `.psd`（v1），超限时自动切换为 `.psb`（v2，BigTIFF 同级大文件格式）。
  - 支持通过 `--icc <profile.icc>` 嵌入 **ICC Profile（Image Resource ID `1039`）**。
  - **macOS QuickLook 兼容策略**：实测 macOS `ImageIO` / QuickLook 渲染 16-bit PSD PackBits 存在全黑缺陷，因此写入器自动对 **8-bit 启用 PackBits RLE 压缩**、对 **16-bit 采用 Raw 编码**，并写入完整 `Image Data` 合成预览段，确保 Finder / `QLPreviewPanel` 与 Adobe Photoshop 双端秒开且色彩正常。

## 构建与测试

```bash
cargo test --manifest-path stitch-cli/Cargo.toml
cargo build --release --manifest-path stitch-cli/Cargo.toml
```

## 常用参数与联调示例

```bash
./stitch-cli/target/release/stitch-cli \
  --mode homography \
  --bit-depth 16 \
  --output-format auto-psd \
  --feather-px 24 \
  --icc "/System/Library/ColorSync/Profiles/Display P3.icc" \
  --output "/tmp/scroll_aligned.psd" \
  --progress-json \
  img_01.tif img_02.tif img_03.tif
```

| 参数 | 默认值 | 说明 |
| --- | --- | --- |
| `--mode` | `homography` | 配准模式：`homography`（单应性，自动回退 NCC）\| `translation` \| `cylindrical` |
| `--bit-depth` | `16` | 输出位深：`16` \| `8` |
| `--output-format` | `auto-psd` | 输出格式：`auto-psd`（>30,000px 自动 `.psb`）\| `psd` \| `psb` |
| `--feather-px` | `24` | 最小能量缝合线羽化半径（像素） |
| `--icc <path>` | 无 | 嵌入外部 ICC 色彩配置文件（Resource ID `1039`） |
| `--no-compress` | `false` | 强制所有通道使用 Raw 编码（关闭 8-bit PackBits） |
| `--progress-json` | `false` | 向 `stdout` 输出逐行 NDJSON 进度事件供 ImageExplorer 进度横幅消费 |
