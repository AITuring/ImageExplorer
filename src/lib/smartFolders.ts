export type SmartFolderKind = "all" | "images" | "videos" | "audio" | "documents" | "archives";

export interface SmartFolderItem {
  id: string;
  name: string;
  query: string;
  kind?: Exclude<SmartFolderKind, "all">;
  scope?: string;
  content: boolean;
}

export const MAX_SMART_FOLDERS = 50;

const VALID_KINDS = new Set<string>(["images", "videos", "audio", "documents", "archives"]);

export function buildSpotlightSmartPath(
  folder: Pick<SmartFolderItem, "query" | "kind" | "scope" | "content">
): string {
  const payload: {
    query: string;
    kind?: string;
    scope?: string;
    content: boolean;
  } = {
    query: folder.query.trim(),
    content: folder.content,
  };
  if (folder.kind && VALID_KINDS.has(folder.kind)) {
    payload.kind = folder.kind;
  }
  if (folder.scope && folder.scope.trim().length > 0) {
    payload.scope = folder.scope.trim();
  }
  return `smart://spotlight:${JSON.stringify(payload)}`;
}

export function normalizeSmartFolders(value: unknown): SmartFolderItem[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const normalized: SmartFolderItem[] = [];

  for (const item of value) {
    if (!item || typeof item !== "object") continue;
    const raw = item as Record<string, unknown>;
    const id = typeof raw.id === "string" ? raw.id.trim() : "";
    const name = typeof raw.name === "string" ? raw.name.trim() : "";
    const query = typeof raw.query === "string" ? raw.query.trim() : "";
    const kind =
      typeof raw.kind === "string" && VALID_KINDS.has(raw.kind)
        ? (raw.kind as Exclude<SmartFolderKind, "all">)
        : undefined;
    const scope =
      typeof raw.scope === "string" && raw.scope.trim().length > 0 ? raw.scope.trim() : undefined;
    const content = typeof raw.content === "boolean" ? raw.content : true;

    if (!id || !name || (!query && !kind) || seen.has(id)) {
      continue;
    }
    seen.add(id);
    normalized.push({ id, name, query, kind, scope, content });
    if (normalized.length >= MAX_SMART_FOLDERS) break;
  }

  return normalized;
}

export function createSmartFolderItem(input: {
  id: string;
  name: string;
  query: string;
  kind?: SmartFolderKind;
  scope?: string;
  content?: boolean;
}): SmartFolderItem | null {
  const name = input.name.trim();
  const query = input.query.trim();
  const kind =
    input.kind && input.kind !== "all" && VALID_KINDS.has(input.kind) ? input.kind : undefined;
  const scope = input.scope?.trim() || undefined;
  if (!name || (!query && !kind)) {
    return null;
  }
  return {
    id: input.id,
    name,
    query,
    kind,
    scope,
    content: input.content ?? true,
  };
}
