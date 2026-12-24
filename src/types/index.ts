import type { AppCommand } from "@/lib/commands";

export interface FileEntry {
  name: string;
  path: string;
  is_dir: boolean;
  size: number;
  modified: number | null;
  extension: string | null;
  readonly: boolean;
  /** Whether the macOS Finder Locked flag (UF_IMMUTABLE) is set. */
  is_locked?: boolean;
  /** Whether the item is hidden by the filesystem or filename convention. */
  is_hidden: boolean;
  /** Whether the item is a symbolic link. */
  is_symlink?: boolean;
  /** Resolved symbolic-link target, when available. */
  symlink_target?: string | null;
  /** Whether the item is a macOS/Finder alias (or an alias file on other platforms). */
  is_alias?: boolean;
  /** Resolved Finder alias target, when available. */
  alias_target?: string | null;
  /** Whether the item is a platform package such as a .app bundle. */
  is_package?: boolean;
  /** Package extension without the leading dot, when this is a package. */
  package_type?: string | null;
  /** Extended metadata. Values are seconds since the Unix epoch where applicable. */
  created?: number | null;
  accessed?: number | null;
  mode?: number | null;
  uid?: number | null;
  gid?: number | null;
  owner_name?: string | null;
  group_name?: string | null;
  file_attributes?: number | null;
  /** macOS Finder tags read from NSURLTagNamesKey. */
  tags?: string[];
}

export interface InstalledApp {
  name: string;
  bundle_id: string;
  path: string;
  icon_path: string | null;
  icon_base64?: string;
  is_terminal: boolean;
}

export interface SearchResult {
  name: string;
  path: string;
  is_dir: boolean;
  extension?: string;
  is_hidden?: boolean;
}

export interface SearchResponse {
  results: SearchResult[];
  warning?: string | null;
  index_reconciling?: boolean;
  index_failed?: boolean;
}

export type FileOperationKind =
  | "copy"
  | "move"
  | "delete"
  | "compress"
  | "extract"
  | "create_file"
  | "create_directory"
  | "rename";
export type FileOperationStatus = "queued" | "running" | "completed" | "failed" | "cancelled";
export type FileOperationConflictPolicy = "keep_both" | "replace" | "skip" | "merge";
export type FileOperationUndoStatus =
  "none" | "available" | "queued" | "running" | "completed" | "failed";

export type FileOperationErrorCode =
  | "conflict"
  | "source_changed"
  | "insufficient_space"
  | "permission_denied"
  | "volume_unavailable"
  | "cancelled"
  | "recovery"
  | "filesystem";

export interface FileOperationErrorDetail {
  code: FileOperationErrorCode;
  message: string;
}

export interface FileOperationConflict {
  source: string;
  destination: string;
  source_is_dir: boolean;
  destination_is_dir: boolean;
  source_size?: number;
  destination_size?: number;
  source_modified?: number | null;
  destination_modified?: number | null;
}

export interface FileOperationSnapshot {
  id: string;
  kind: FileOperationKind;
  status: FileOperationStatus;
  total_items: number;
  completed_items: number;
  failed_items: number;
  skipped_items: number;
  total_bytes: number;
  completed_bytes: number;
  current_item: string | null;
  errors: string[];
  error_details: FileOperationErrorDetail[];
  cancel_requested: boolean;
  undo_status: FileOperationUndoStatus;
  retryable: boolean;
  started_at: number;
  finished_at: number | null;
}

export interface FolderItem {
  name: string;
  path: string;
  children?: FolderItem[];
}

export interface MountedVolume {
  name: string;
  path: string;
  readonly: boolean;
}

// UI 组件相关类型
export interface SysIcon {
  type: "path" | "ext" | "folder" | "sfsymbol";
  value?: string;
}

export interface SmartIconProps {
  icon?: React.ElementType;
  className?: string;
  sysIcon?: SysIcon;
}

export interface MenuItemProps {
  icon?: React.ReactNode;
  fallbackIcon?: React.ComponentType<{ className?: string }>;
  sysIcon?: SysIcon;
  label: string;
  shortcut?: string;
  disabled?: boolean;
  onClick: () => void;
  destructive?: boolean;
}

// Context Menu 相关类型
export type ContextMenuType = "file" | "folder" | "text-input" | "empty-area" | "sidebar-item";

export interface TextInputActions {
  onCopy: () => void;
  onPaste: () => void;
  onSelectAll: () => void;
}

export interface FileCommandActions {
  open: AppCommand<FileEntry | undefined>;
  copy: AppCommand<FileEntry[] | undefined>;
  cut: AppCommand<FileEntry[] | undefined>;
  paste: AppCommand<void>;
  pasteAsMove: AppCommand<void>;
  duplicate: AppCommand<FileEntry[] | undefined>;
  getInfo: AppCommand<FileEntry | undefined>;
  delete: AppCommand<FileEntry[] | undefined>;
  deleteImmediately: AppCommand<FileEntry[] | undefined>;
  rename: AppCommand<FileEntry | undefined>;
  newFile: AppCommand<void>;
  newFolder: AppCommand<void>;
  newFolderWithSelection: AppCommand<FileEntry[] | undefined>;
  makeAlias: AppCommand<FileEntry[] | undefined>;
  selectAll: AppCommand<void>;
  clearSelection: AppCommand<void>;
}

export interface EmptyAreaCommandActions {
  paste?: AppCommand<void>;
  refresh?: AppCommand<void>;
  newFile?: AppCommand<void>;
  newFolder?: AppCommand<void>;
}

export interface FileActions {
  onOpen: (entry: FileEntry) => void;
  onOpenInNewTab?: (entry: FileEntry) => void;
  onOpenInNewWindow?: (entry: FileEntry) => void;
  onShowPackageContents?: (entry: FileEntry) => void;
  onShowOriginal?: (entry: FileEntry) => void;
  onToggleTag?: (entries: FileEntry[], tag: string) => void;
  onCompare?: (entries: FileEntry[]) => void;
  onStitchFrames?: (entries: FileEntry[]) => void;
  onBatchExport?: (entries: FileEntry[]) => void;
  onExhibitLabelMode?: (entries: FileEntry[]) => void;
  onPeopleClusterMode?: (entries: FileEntry[]) => void;
  onExifSyncMode?: (entries: FileEntry[]) => void;
  onRotateImage?: (entries: FileEntry[], clockwise: boolean) => void;
  onShare?: (entries: FileEntry[]) => void;
  onCopy: (entries: FileEntry[]) => void;
  onCut: (entries: FileEntry[]) => void;
  onPaste: () => void;
  onDuplicate?: (entries: FileEntry[]) => void;
  onCopyPath: (entry: FileEntry) => void;
  onDelete: (entries: FileEntry[]) => void;
  onDeleteImmediately?: (entries: FileEntry[]) => void;
  onNewFolderWithSelection?: (entries: FileEntry[]) => void;
  onMakeAlias?: (entries: FileEntry[]) => void;
  onCompress?: (entries: FileEntry[]) => void;
  onExtract?: (entry: FileEntry) => void;
  onGetInfo?: (entry: FileEntry | FileEntry[]) => void;
  onToggleFavorite?: (entry: FileEntry) => void;
  isFavorite?: (entry: FileEntry) => boolean;
  onRename?: (entry: FileEntry) => void;
  onGoToLocation?: (entry: FileEntry) => void;
  onBatchRename?: (entries: FileEntry[]) => void;
  commands?: Partial<FileCommandActions>;
  currentPath: string;
}

export interface EmptyAreaActions {
  onPaste: () => void;
  onRefresh: () => void;
  onNewFile: () => void;
  onNewFolder: () => void;
  onOpenInTerminal: () => void;
  onExhibitLabelMode?: () => void;
  onPeopleClusterMode?: () => void;
  onExifSyncMode?: () => void;
  onSort: (field: SortField) => void;
  onArrange: () => void;
  onArrangeBy: (field: SortField) => void;
  sortField: SortField;
  sortDirection: SortDirection;
  commands?: EmptyAreaCommandActions;
  currentPath: string;
}

export type SortField = "name" | "kind" | "size" | "date" | "created" | "captured";
export type SortDirection = "asc" | "desc";

export interface SidebarItemActions {
  onOpen: () => void;
  onOpenInNewTab?: () => void;
  onOpenInNewWindow?: () => void;
  onOpenInTerminal?: () => void;
  path: string;
  name: string;
  onToggleFavorite?: () => void;
  isFavorite?: boolean;
  onRemoveRecent?: () => void;
  onRemoveFromSidebar?: () => void;
  onEject?: () => void;
}
