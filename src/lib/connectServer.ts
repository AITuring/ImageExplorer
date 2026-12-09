import { invoke } from "@tauri-apps/api/core";

export async function promptAndConnectToServer(
  promptMessage: string,
  formatError: (error: string) => string
): Promise<boolean> {
  const input = window.prompt(promptMessage, "smb://");
  if (!input || !input.trim()) {
    return false;
  }

  try {
    await invoke("connect_to_server", { url: input.trim() });
    return true;
  } catch (error) {
    window.alert(formatError(String(error)));
    return false;
  }
}
