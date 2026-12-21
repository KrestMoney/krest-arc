"use client";

import React, { useRef, useState } from "react";

interface MagneticButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: "primary" | "secondary" | "danger" | "ghost";
  size?: "sm" | "md";
}

export function MagneticButton({
  children,
  className = "",
  variant = "primary",
  size = "md",
  disabled,
  onMouseMove,
  onMouseLeave,
  ...props
}: MagneticButtonProps) {
  const ref = useRef<HTMLButtonElement>(null);
  const [offset, setOffset] = useState({ x: 0, y: 0 });

  const handleMove = (e: React.MouseEvent<HTMLButtonElement>) => {
    onMouseMove?.(e);
    if (disabled) return;
    if (
      typeof window !== "undefined" &&
      (!window.matchMedia("(hover: hover) and (pointer: fine)").matches ||
        window.matchMedia("(prefers-reduced-motion: reduce)").matches)
    ) {
      return;
    }
    const el = ref.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const dx = Math.max(-6, Math.min(6, (e.clientX - (rect.left + rect.width / 2)) * 0.14));
    const dy = Math.max(-6, Math.min(6, (e.clientY - (rect.top + rect.height / 2)) * 0.14));
    setOffset({ x: dx, y: dy });
  };

  const handleLeave = (e: React.MouseEvent<HTMLButtonElement>) => {
    onMouseLeave?.(e);
    setOffset({ x: 0, y: 0 });
  };

  const sizeClass =
    size === "sm" ? "px-3.5 py-2 text-xs" : "px-5 py-2.5 text-sm";

  const variantClass =
    variant === "primary"
      ? "bg-accent text-white hover:bg-accent-hover border border-accent"
      : variant === "danger"
      ? "bg-blocked text-white hover:opacity-90 border border-blocked"
      : variant === "ghost"
      ? "bg-transparent text-ink hover:bg-secondary border border-transparent hover:border-border"
      : "bg-card text-ink hover:bg-secondary border border-border";

  return (
    <button
      ref={ref}
      disabled={disabled}
      onMouseMove={handleMove}
      onMouseLeave={handleLeave}
      data-interactive="true"
      style={{
        transform: `translate3d(${offset.x.toFixed(1)}px, ${offset.y.toFixed(1)}px, 0)`,
        transition:
          "transform 160ms cubic-bezier(0.22, 1, 0.36, 1), background-color 140ms ease, border-color 140ms ease, opacity 140ms ease",
      }}
      className={`inline-flex items-center justify-center gap-2 rounded-xl font-semibold select-none disabled:opacity-50 disabled:cursor-not-allowed ${sizeClass} ${variantClass} ${className}`}
      {...props}
    >
      {children}
    </button>
  );
}
