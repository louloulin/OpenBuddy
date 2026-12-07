import { ArrowUpRight, Link2, ListTree, Tag } from "@/shared/icons/lucide";
import type { KnowledgeBacklink, KnowledgeDocument } from "@openbuddy/client/agent-client";

/**
 * 知识库右栏（20261206 KB-6）：大纲 / 反向链接 / 出链 / 属性。
 *
 * 视觉对齐 WorkBuddy：每一块是一张浅卡片（12px 圆角、细边、标题带计数），
 * 反链来自正文里的 `[[wikilink]]`（Obsidian 语义），不是 front matter 的旧模型。
 */
export function KnowledgeSidePanel({
  doc,
  backlinks,
  outgoing,
  onOpen,
  onJump,
}: {
  doc: KnowledgeDocument | null;
  backlinks: KnowledgeBacklink[];
  outgoing: Array<{ target: string; raw: string; line: number; resolved?: string }>;
  onOpen: (path: string) => void;
  onJump: (line: number) => void;
}) {
  if (!doc) {
    return (
      <div className="kbw__rail-empty">
        <ListTree size={18} strokeWidth={1.5} />
        <span>打开笔记后这里显示大纲、反链与属性</span>
      </div>
    );
  }
  return (
    <>
      <section className="kbw__card">
        <div className="kbw__card-head">
          <h3 className="kbw__card-title">
            <ListTree size={13} strokeWidth={1.8} aria-hidden="true" />
            大纲
          </h3>
          <span className="kbw__count">{doc.headings.length}</span>
        </div>
        {doc.headings.length === 0 ? (
          <div className="kbw__side-empty">这篇笔记没有标题层级</div>
        ) : (
          <ul className="kbw__headings">
            {doc.headings.map((heading, index) => (
              <li
                key={`${heading.line}-${index}`}
                style={{ paddingLeft: `${(heading.level - 1) * 10}px` }}
                className={`kbw__heading-level kbw__heading-level--${Math.min(heading.level, 4)}`}
              >
                <button type="button" className="kbw__heading" onClick={() => onJump(heading.line)}>
                  {heading.text}
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="kbw__card">
        <div className="kbw__card-head">
          <h3 className="kbw__card-title">
            <Link2 size={13} strokeWidth={1.8} aria-hidden="true" />
            <span className="kbw__card-title-text">反向链接 · {backlinks.length}</span>
          </h3>
        </div>
        {backlinks.length === 0 ? (
          <div className="kbw__side-empty">还没有其它笔记链接到这里</div>
        ) : (
          <ul className="kbw__links">
            {backlinks.map((link, index) => (
              <li key={`${link.from}-${link.line}-${index}`}>
                <button type="button" className="kbw__link" onClick={() => onOpen(link.from)}>
                  <span className="kbw__link-title">
                    <Link2 size={11} strokeWidth={1.8} aria-hidden="true" />
                    {link.title}
                  </span>
                  <span className="kbw__link-context">{link.context}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="kbw__card">
        <div className="kbw__card-head">
          <h3 className="kbw__card-title">
            <ArrowUpRight size={13} strokeWidth={1.8} aria-hidden="true" />
            <span className="kbw__card-title-text">出链 · {outgoing.length}</span>
          </h3>
        </div>
        {outgoing.length === 0 ? (
          <div className="kbw__side-empty">正文里没有 [[双链]]</div>
        ) : (
          <ul className="kbw__links">
            {outgoing.map((link, index) => (
              <li key={`${link.target}-${link.line}-${index}`}>
                {link.resolved ? (
                  <button type="button" className="kbw__link" onClick={() => onOpen(link.resolved!)}>
                    <span className="kbw__link-title">
                      <ArrowUpRight size={11} strokeWidth={1.8} aria-hidden="true" />
                      {link.target}
                    </span>
                  </button>
                ) : (
                  <span className="kbw__link kbw__link--unresolved" title="未解析：目标笔记不存在或有歧义">
                    <span className="kbw__link-title">
                      <ArrowUpRight size={11} strokeWidth={1.8} aria-hidden="true" />
                      {link.target}
                    </span>
                    <span className="kbw__link-context">未解析</span>
                  </span>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>

      {doc.tags.length > 0 && (
        <section className="kbw__card">
          <div className="kbw__card-head">
            <h3 className="kbw__card-title">
              <Tag size={13} strokeWidth={1.8} aria-hidden="true" />
              标签
            </h3>
            <span className="kbw__count">{doc.tags.length}</span>
          </div>
          <div className="kbw__tags">
            {doc.tags.map((tag) => (
              <span key={tag} className="kbw__tag">
                #{tag}
              </span>
            ))}
          </div>
        </section>
      )}

      <section className="kbw__card">
        <div className="kbw__card-head">
          <h3 className="kbw__card-title">
            <Tag size={13} strokeWidth={1.8} aria-hidden="true" />
            属性
          </h3>
          <span className="kbw__count">{Object.keys(doc.meta).length}</span>
        </div>
        {Object.keys(doc.meta).length === 0 ? (
          <div className="kbw__side-empty">没有 front matter</div>
        ) : (
          <dl className="kbw__props">
            {Object.entries(doc.meta).map(([key, value]) => (
              <div key={key} className="kbw__prop">
                <dt>{key}</dt>
                <dd>{Array.isArray(value) ? value.join("、") : String(value)}</dd>
              </div>
            ))}
          </dl>
        )}
      </section>
    </>
  );
}
