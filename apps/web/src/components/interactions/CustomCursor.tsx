"use client";

import { useEffect, useState } from "react";

/**
 * Custom Titanium Orange cursor + solid spotlight ring on desktop fine pointers.
 * Automatically stays off on touch devices and prefers-reduced-motion.
 */
export function CustomCursor() {
  const [enabled, setEnabled] = useState(false);
  const [pos, setPos] = useState({ x: -100, y: -100 });
  const [hoveringInteractive, setHoveringInteractive] = useState(false);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const fine = window.matchMedia("(hover: hover) and (pointer: fine)").matches;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (!fine || reduced) return;

    setEnabled(true);
    document.body.classList.add("krest-custom-cursor-active");

    const onMove = (e: MouseEvent) => {
      setPos({ x: e.clientX, y: e.clientY });
      const target = e.target as HTMLElement | null;
      const interactive = target?.closest(
        'a, button, input, select, [data-interactive="true"]'
      );
      setHoveringInteractive(Boolean(interactive));
    };

    const onLeave = () => setPos({ x: -100, y: -100 });

    window.addEventListener("mousemove", onMove, { passive: true });
    document.addEventListener("mouseleave", onLeave);

    return () => {
      document.body.classList.remove("krest-custom-cursor-active");
      window.removeEventListener("mousemove", onMove);
      document.removeEventListener("mouseleave", onLeave);
    };
  }, []);

  if (!enabled || pos.x < 0) return null;

  const ringSize = hoveringInteractive ? 40 : 28;

  return (
    <div className="pointer-events-none fixed inset-0 z-50" aria-hidden="true">
      {/* Solid optical spotlight outer ring */}
      <div
        style={{
          left: `${pos.x}px`,
          top: `${pos.y}px`,
          width: `${ringSize}px`,
          height: `${ringSize}px`,
          transition: "width 140ms ease, height 140ms ease, border-color 140ms ease",
        }}
        className={`fixed -translate-x-1/2 -translate-y-1/2 rounded-full border ${
          hoveringInteractive ? "border-accent" : "border-ink/40"
        }`}
      />
      {/* Solid core pointer dot */}
      <div
        style={{ left: `${pos.x}px`, top: `${pos.y}px` }}
        className="fixed w-2 h-2 -translate-x-1/2 -translate-y-1/2 rounded-full bg-accent"
      />
    </div>
  );
}
