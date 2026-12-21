"use client";

import React, { useRef, useState } from "react";

interface TiltCardProps {
  children: React.ReactNode;
  className?: string;
  accentHighlight?: boolean;
}

/**
 * Architectural Tilt Card with flat solid-border spotlight feedback.
 * Strictly 100% solid flat colors only; tilt & spotlight pointer tracking run only on fine-pointer desktop.
 */
export function TiltCard({
  children,
  className = "",
  accentHighlight = true,
}: TiltCardProps) {
  const cardRef = useRef<HTMLDivElement>(null);
  const [tilt, setTilt] = useState({ rx: 0, ry: 0, hovered: false });
  const [spot, setSpot] = useState({ x: 0, y: 0 });

  const handleMove = (e: React.MouseEvent<HTMLDivElement>) => {
    if (
      typeof window !== "undefined" &&
      (!window.matchMedia("(hover: hover) and (pointer: fine)").matches ||
        window.matchMedia("(prefers-reduced-motion: reduce)").matches)
    ) {
      return;
    }
    const el = cardRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const px = e.clientX - rect.left;
    const py = e.clientY - rect.top;
    const nx = px / rect.width - 0.5;
    const ny = py / rect.height - 0.5;
    setSpot({ x: px, y: py });
    setTilt({
      rx: Number((-ny * 4.5).toFixed(2)),
      ry: Number((nx * 4.5).toFixed(2)),
      hovered: true,
    });
  };

  const handleLeave = () => {
    setTilt({ rx: 0, ry: 0, hovered: false });
  };

  return (
    <div
      ref={cardRef}
      onMouseMove={handleMove}
      onMouseLeave={handleLeave}
      style={{
        transform: `perspective(800px) rotateX(${tilt.rx}deg) rotateY(${tilt.ry}deg)`,
        transition:
          "transform 180ms cubic-bezier(0.22, 1, 0.36, 1), border-color 150ms ease",
      }}
      className={`relative overflow-hidden rounded-2xl bg-card border ${
        tilt.hovered && accentHighlight ? "border-accent" : "border-border"
      } ${className}`}
    >
      {/* Solid optical spotlight reticle */}
      {tilt.hovered && (
        <span
          aria-hidden="true"
          className="pointer-events-none hidden lg:block absolute w-14 h-14 -translate-x-1/2 -translate-y-1/2 rounded-full border border-accent/35"
          style={{ left: `${spot.x}px`, top: `${spot.y}px` }}
        />
      )}
      {children}
    </div>
  );
}
