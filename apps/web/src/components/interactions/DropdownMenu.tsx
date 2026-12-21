"use client";

import React, { useEffect, useRef, useState } from "react";

export interface DropdownItem {
  label: string;
  sublabel?: string;
  href?: string;
  external?: boolean;
  onClick?: () => void;
}

interface DropdownMenuProps {
  triggerLabel: string;
  items: DropdownItem[];
}

export function DropdownMenu({ triggerLabel, items }: DropdownMenuProps) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onClickOutside = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onEscape = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onClickOutside);
    document.addEventListener("keydown", onEscape);
    return () => {
      document.removeEventListener("mousedown", onClickOutside);
      document.removeEventListener("keydown", onEscape);
    };
  }, []);

  return (
    <div ref={wrapRef} className="relative">
      <button
        type="button"
        aria-expanded={open}
        data-interactive="true"
        onClick={() => setOpen((v) => !v)}
        className="h-8 inline-flex items-center gap-1.5 px-3.5 rounded-full text-xs font-medium bg-secondary text-ink hover:bg-border transition-colors"
      >
        <span>{triggerLabel}</span>
        <span
          aria-hidden="true"
          className={`transition-transform duration-150 ${open ? "rotate-180" : ""}`}
        >
          ▾
        </span>
      </button>

      {open && (
        <div className="absolute right-0 mt-2 w-64 rounded-2xl bg-card border border-border p-1.5 z-50 space-y-0.5">
          {items.map((item) =>
            item.href ? (
              <a
                key={item.label}
                href={item.href}
                target={item.external ? "_blank" : undefined}
                rel={item.external ? "noreferrer" : undefined}
                onClick={() => setOpen(false)}
                className="flex flex-col px-3 py-2 rounded-xl hover:bg-secondary transition-colors"
              >
                <span className="text-xs font-semibold text-ink">
                  {item.label}
                </span>
                {item.sublabel && (
                  <span className="text-xs text-muted font-mono truncate">
                    {item.sublabel}
                  </span>
                )}
              </a>
            ) : (
              <button
                key={item.label}
                type="button"
                onClick={() => {
                  setOpen(false);
                  item.onClick?.();
                }}
                className="w-full text-left flex flex-col px-3 py-2 rounded-xl hover:bg-secondary transition-colors"
              >
                <span className="text-xs font-semibold text-ink">
                  {item.label}
                </span>
                {item.sublabel && (
                  <span className="text-xs text-muted">{item.sublabel}</span>
                )}
              </button>
            )
          )}
        </div>
      )}
    </div>
  );
}
