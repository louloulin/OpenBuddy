import {
  createEngineHandlers as createHandlers,
  type EngineOptions,
} from "./handlers.js";
export async function createEngineHandlers(
  options: Omit<EngineOptions, "userDataDir"> & { userData: string },
) {
  const { handlers, reload, dispose, previewRoots, exportHtml, notificationsEnabled } = await createHandlers({
    ...options,
    userDataDir: options.userData,
  });
  return { handlers, reload, shutdown: dispose, previewRoots, exportHtml, notificationsEnabled };
}
