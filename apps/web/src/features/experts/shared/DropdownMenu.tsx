import { useEffect, useRef, useState } from "react";
import { ChevronDownIcon } from "@openbuddy/ui/icon/icons/index";
import "../plugins/plugins.css";

export interface DropdownItem {
  key: string;
  label: string;
  hint?: string;
  onSelect: () => void;
}

/** A topbar button with a small menu (技能「添加 ▾」、插件「新建 ▾」, 20261130-buddy B1-6/B1-12). */
export function DropdownMenu({ label, icon, items, primary }: {
  label: string;
  icon?: React.ReactNode;
  items: DropdownItem[];
  primary?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("mousedown", close); document.removeEventListener("keydown", esc); };
  }, [open]);
  return (
    <div className="ob-dd" ref={ref}>
      <button type="button" className={`um-btn ${primary ? "um-btn--primary" : "um-btn--grey"}`}
        aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        {icon}<span>{label}</span><ChevronDownIcon size="sm" />
      </button>
      {open && (
        <div className="ob-dd-menu" role="menu" aria-label={label}>
          {items.map((it) => (
            <button key={it.key} type="button" role="menuitem" className="ob-dd-item"
              onClick={() => { setOpen(false); it.onSelect(); }}>
              <span className="ob-dd-label">{it.label}</span>
              {it.hint && <span className="ob-dd-hint">{it.hint}</span>}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
