// 插件工作室入口 (20261130-buddy B2-6)：这个文件很小，入口可以静态引入；工作室本体只在事件触发后懒加载。
export const PLUGIN_STUDIO_EVENT = "openbuddy:plugin-studio";

export interface PluginStudioOpenDetail {
  /** 草稿 id，或 `<appData>/plugins/drafts/<id>` 的绝对路径。 */
  draft?: string;
}

export function openPluginStudio(draft?: string): void {
  window.dispatchEvent(new CustomEvent<PluginStudioOpenDetail>(PLUGIN_STUDIO_EVENT, { detail: { draft } }));
}
