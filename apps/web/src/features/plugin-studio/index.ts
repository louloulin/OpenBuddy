// 插件工作室对外出口 (20261130-buddy B2-6)。只导出轻量的宿主和打开函数；工作室本体由 PluginStudioHost 懒加载。
export { PluginStudioHost } from "./PluginStudioHost";
export { PLUGIN_STUDIO_EVENT, openPluginStudio, type PluginStudioOpenDetail } from "./open";
