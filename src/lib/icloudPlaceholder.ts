export function isIcloudPlaceholderName(name: string): boolean {
  return name.startsWith(".") && name.endsWith(".icloud") && name.length > 8;
}

export function extractIcloudPlaceholderDisplayName(name: string): string {
  if (!isIcloudPlaceholderName(name)) return name;
  return name.slice(1, -".icloud".length);
}
