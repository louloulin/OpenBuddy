/** 预览里滚动到指定标题并短暂高亮（检索命中 / 大纲跳转共用）。 */
export function flashPreviewHeading(anchor: string): void {
  const headings = Array.from(
    document.querySelectorAll<HTMLElement>(".kbw__preview [data-heading]"),
  );
  const target = headings.find((node) => node.dataset.heading?.trim() === anchor);
  if (!target) return;
  target.scrollIntoView?.({ block: "center", behavior: "smooth" });
  target.classList.add("kbw__hit-flash");
  window.setTimeout(() => target.classList.remove("kbw__hit-flash"), 2600);
}
