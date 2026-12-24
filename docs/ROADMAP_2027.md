# ImageExplorer 2027 开发路线图

定位：作为 macOS 端博物馆摄影与本地归档的唯一入口，彻底替代系统 Finder，并向下游连接纯 Rust（可扩展 OpenCV）后期拼接管线与 My Gallery（器象画廊）草稿入库流程。

> **进度总览**：Phase 1 – Phase 3.2 核心代码与单元测试已全部合并至 `main`；当前剩余项为 **真实看展照片端到端实测** 与 **Apple Developer ID / Tauri Updater 签名密钥配置**。

## Phase 1：达到「替代 Finder」的日常可用标准（Q1）— ✅ 已落地

在已完成 PR 1–3（高频文件动作、原生菜单、会话记忆、冲突合并与 Redo、简介编辑、Security-Scoped Bookmarks、原生 `QLPreviewPanel`、连接服务器与智能文件夹）的基础上，5 个收口 PR 已全部落地：

### PR 4：大目录虚拟化与前端包体/组件重构 — ✅ 已落地
- **改动**：按需懒加载简介编辑器与元数据面板；拆解大组件为「目录树 / 虚拟网格 / 预览侧栏 / 状态栏」；网格与列表全面接入虚拟滚动（视口 + 上下 2 屏缓冲）；FSEvents 监听增加 150ms 批处理防抖（500ms 最大等待）。
- **验收**：3,000+ 张混合目录首次可交互时间 < 300ms，快速滚动稳定 60fps。

### PR 5：RAW 内嵌预览提取与磁盘 LRU 缩略图管线 — ✅ 已落地
- **改动**：Rust 后端直接解析 EXIF/TIFF 结构抽取 RAW（Sony ARW 等）内嵌 JPEG 预览流，缩放至 512px；建立「内存热缓存 + 本地 SQLite/磁盘 LRU 缓存（按 `inode + mtime` 校验失效）」二级架构，滚出视口即取消解码任务。
- **验收**：首次打开 1,000 张 ARW 目录，可见区 1 秒内出齐缩略图；二次进入零等待。

### PR 6：`ARW + JPG` 与像素位移序列成组管理 — ✅ 已落地
- **改动**：
  - 同名成组：同目录主文件名相同的 `ARW`、`JPG`、`HIF`、`.xmp` 自动折叠为单卡并展示格式角标，支持展开单选。
  - 序列折叠：识别 Sony 像素位移多拍（4/16 帧）及连拍间隔 < 1.5s 的焦段包围组。
  - 联动操作：支持「一键双删（移入废纸篓）」及「同步移动/重命名（自动携带 `.xmp` 侧车）」。
- **验收**：删选 500 组 `ARW+JPG` 废片，关联 `.xmp` 与伴生文件无残留。

### PR 7：macOS 原生深度集成 — ✅ 已落地
- **改动**：
  - 读取 Launch Services，右键菜单置顶 Camera Raw / Adobe Photoshop / Helicon Focus，按扩展名记住默认编辑器。
  - 读写 macOS Finder Tags（`com.apple.metadata:_kMDItemUserTags`），预设博物馆修图映射（红=废片、黄=待拼接/去反光、绿=可入库成品）。
  - 接入 `NSSharingService` 唤起 AirDrop；识别并触发 iCloud Drive 占位文件下载。
- **验收**：打标、AirDrop 发图、右键送修体验与 Finder 一致。

### PR 8：交互收敛、集成测试与签名自动更新 — ✅ 代码已落地 / 🚧 待配置正式签名密钥
- **改动**：统一弹窗与 Toast 反馈体系；基于临时沙盒目录为移动、重命名、冲突合并、成组双删与 Redo 补齐自动化集成测试；新增 `.github/workflows/release-signed.yml` 签名公证工作流。
- **待完成**：在 GitHub Secrets 配置 Apple Developer ID 证书与 Tauri Updater 签名私钥；完成连续两场看展全流程真机验收。

---

## Phase 2：本地去重质检、XMP 侧车与 My Gallery 草稿直推（Q2）— ✅ 已落地

### 2.1 目录级裁切去重与清晰度质检 — ✅ 已落地
- 已落地「质检/去重」抽屉（`QualityDedupDrawer.tsx` + `src/lib/qualityDedup.ts` + `src/lib/qualityDedupRunner.ts`）：通过 `thumb://` 并发扫描目录，使用多尺度感知哈希（pHash）+ 局部特征点比对自动聚类同一器物的多角度照与局部裁切重复图；结合拉普拉斯方差给出清晰度评分，支持「糊片一键标红」与「重复非最佳帧一键移入废纸篓」。

### 2.2 XMP 侧车规范（命名空间 `https://gallery.aituring.xyz/ns/1.0/`）— ✅ 已落地
- 已落地无损 `.xmp` 读写与校验（`src-tauri/src/xmp_sidecar.rs`、`src/lib/galleryXmp.ts`、`GalleryXmpSection.tsx`），原生保留 Lightroom / Camera Raw 的 `crs:*` 调色参数；严格禁止由馆藏单位自动推断实际拍摄场馆，未知具体拍摄时间时不补写时分秒。

| XMP 字段 | My Gallery 接口字段 | 说明 |
| :--- | :--- | :--- |
| `mg:ArtifactId` | `update_artifact_draft.items[].artifact_id` | 已有档案补图填此项；为空则新建草稿 |
| `mg:ArtifactName` | `create_artifact_draft.items[].name` | 器物规范名称 |
| `mg:Era` | `create_artifact_draft.items[].era` | 年代 |
| `mg:ArtifactType` | `create_artifact_draft.items[].type` | 17 类文物枚举 |
| `mg:CollectionMuseum` | `create_artifact_draft.items[].museum_name` | 馆藏单位（通过规范馆名校验） |
| `mg:ExcavationPlace` | `create_artifact_draft.items[].Place_of_Excavation` | 出土地点 |
| `mg:CaptureMuseum` | `photos[].capture_museum_name` | 实际拍摄场馆（严禁从馆藏推断） |
| `mg:CatalogExhibitionId` | `photos[].catalog_exhibition_id` | 展讯 ID |
| `mg:ExhibitionName` | `photos[].exhibition_name` | 特展/常设展名 |
| `mg:ArchiveExhibitionId` | `photos[].exhibition_id` | 已有档案补图复用档案展览编号 |
| `exif:DateTimeOriginal` | `photos[].captured_at` / `capture_date` | 有依据的当地时间；仅知日期降级为 `capture_date` |
| `mg:EditMethod` | `edit_photo_draft.changes.edit_method` | 后期标记（`PixelShift`/`FocusStack`/`MatrixStitch`） |
| `dc:subject` | `create_artifact_draft.items[].tags` | 标签（≤50） |
| `mg:SpecsDimensions` 等 | `edit_artifact_draft.changes.specs` | 尺寸、材质、重量、出土编号/年份 |
| `mg:Sources` | `create_artifact_draft.items[].sources` | 参考来源链接（≤10） |

### 2.3 直推草稿、幂等重试与 Keychain 安全存储 — ✅ 已落地
- 已落地 SQLite schema v7（`gallery_draft_batches` & `gallery_draft_batch_items`）与 `GalleryDraftQueueStore`、`GalleryDraftPushDialog.tsx`：调用 My Gallery `POST /api/admin/uploads/presign` 将定稿成品直传 Cloudflare R2 暂存桶，绕开 Google 相册共享链接 300 张拉取限制。
- 生成固定 `batch_id`（UUID）持久化至本地 SQLite，按是否有 `mg:ArtifactId` 自动路由至 `create_artifact_draft` 或 `update_artifact_draft`；中断重试时复用原 `batch_id` 与顺序，仅重传未完成照片。
- Admin Bearer Token 通过 macOS Keychain（`src-tauri/src/commands/keychain.rs`）安全存储，不再明文持久化于 `localStorage`。

---

## Phase 3：多图层 16-bit PSD/PSB 后期拼接管线（Q3）— ✅ 已落地

### 3.1 格式与输出策略（主推 16-bit 多图层 PSD/PSB）— ✅ 已落地
- 独立零外部依赖纯 Rust 工程 [`stitch-cli/`](../stitch-cli/README.md) 直接输出多图层 PSD/PSB（宽高 ≤ 30,000px 输出 `.psd`，超限自动切换 `.psb`）。
- 完整纯 Rust 管线覆盖：
  - **多格式读取**：原生读取 PPM P6 与 TIFF（Uncompressed / LZW `5` / PackBits `32773` + Horizontal Differencing Predictor `2`），并对 Deflate/ZIP-TIFF、PNG、JPEG、HEIF、RAW 自动回退 macOS `/usr/bin/sips`。
  - **几何配准与光影拉平**：角点检测 + 64-bit BRIEF 描述子 + Lowe ratio 匹配 + 4-pt DLT RANSAC 单应性矩阵与双线性变形（特征不足时自动回退至 NCC 平移配准）；重叠区 Block Gain Compensation 拉平展柜上下光影断层。
  - **真 Photoshop 羽化图层蒙版**：动态规划最小能量垂直缝合线生成 16-bit 升余弦羽化 **User Mask**（真实 `channel_id = -2` + 20 字节 Layer Mask Data 块，保留 100% Photoshop 非破坏性手修反光与接缝的控制权）。
  - **色彩与预览兼容**：嵌入 ICC Profile（Image Resource ID `1039`）；根据 macOS QuickLook (`ImageIO`) 实测特性，8-bit 启用 PackBits 压缩、16-bit 采用 Raw 编码写入并附带 `Image Data` 合成预览段，确保 Finder / `QLPreviewPanel` 与 Photoshop 双端秒开且色彩准确。

### 3.2 CLI 桥接协议与前端集成 — ✅ 已落地
- 已落地 Rust 子进程桥接（`src-tauri/src/commands/stitch.rs`）、前端封装（`src/lib/stitchBridge.ts`）、右键菜单「拼接为 16-bit PSD/PSB」（选中 ≥2 帧可拼接图片时自动显示）与实时进度条横幅（`StitchProgressBanner.tsx`，支持取消任务）：
  ```bash
  stitch-cli --mode homography --bit-depth 16 --output-format auto-psd \
             --output "/path/to/exhibition/长卷_aligned.psb" \
             --progress-json \
             img_01.tif img_02.tif img_03.tif
  ```
- 后续如遇大角度透视/超长卷需要进一步提速或接入 `AKAZE/SIFT + GraphCut`，可在保持 CLI 与 `--progress-json` 协议不变的前提下平滑切换或并联 OpenCV 后端。
