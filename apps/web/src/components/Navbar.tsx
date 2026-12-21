"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import { DropdownMenu, type DropdownItem } from "@/components/interactions/DropdownMenu";

interface NavbarProps {
  network: string;
  chainId?: number;
  activeRoute?: "home" | "demo";
  oracleGuardAddress?: string;
  agentVaultAddress?: string;
  yieldStrategyAddress?: string | null;
  cctpReceiverAddress?: string | null;
  oracleGuardExplorerUrl?: string;
  agentVaultExplorerUrl?: string;
  yieldStrategyExplorerUrl?: string | null;
  cctpReceiverExplorerUrl?: string | null;
  walletSlot?: React.ReactNode;
}

export function Navbar({
  network,
  chainId = 5042002,
  activeRoute = "home",
  oracleGuardAddress,
  agentVaultAddress,
  yieldStrategyAddress,
  cctpReceiverAddress,
  oracleGuardExplorerUrl,
  agentVaultExplorerUrl,
  yieldStrategyExplorerUrl,
  cctpReceiverExplorerUrl,
  walletSlot,
}: NavbarProps) {
  const [dark, setDark] = useState(false);

  useEffect(() => {
    const saved = window.localStorage.getItem("krest-theme");
    const isDark = saved === "dark";
    setDark(isDark);
    document.documentElement.setAttribute("data-theme", isDark ? "dark" : "light");
  }, []);

  const toggleTheme = () => {
    const next = !dark;
    setDark(next);
    document.documentElement.setAttribute("data-theme", next ? "dark" : "light");
    window.localStorage.setItem("krest-theme", next ? "dark" : "light");
  };

  const contractItems: DropdownItem[] = [
    ...(agentVaultExplorerUrl
      ? [
          {
            label: "AgentVault · ArcScan",
            sublabel: agentVaultAddress,
            href: agentVaultExplorerUrl,
            external: true,
          },
        ]
      : []),
    ...(oracleGuardExplorerUrl
      ? [
          {
            label: "OracleGuard · ArcScan",
            sublabel: oracleGuardAddress,
            href: oracleGuardExplorerUrl,
            external: true,
          },
        ]
      : []),
    ...(yieldStrategyExplorerUrl
      ? [
          {
            label: "Circle Earn · Morpho V2 · ArcScan",
            sublabel: yieldStrategyAddress ?? undefined,
            href: yieldStrategyExplorerUrl,
            external: true,
          },
        ]
      : []),
    ...(cctpReceiverExplorerUrl
      ? [
          {
            label: "CCTP V2 Auto-Yield Receiver · ArcScan",
            sublabel: cctpReceiverAddress ?? undefined,
            href: cctpReceiverExplorerUrl,
            external: true,
          },
        ]
      : []),
  ];

  return (
    <header className="sticky top-0 z-40 px-4 sm:px-6 lg:px-8 pt-3 pb-2 bg-canvas">
      <div className="max-w-7xl mx-auto h-14 px-4 sm:px-5 rounded-full krest-surface flex items-center justify-between gap-3">
        {/* Left: Brand Lockup + Quiet Network Pill */}
        <div className="flex items-center gap-3 min-w-0">
          <Link href="/" className="flex items-center shrink-0">
            <img
              src={
                dark
                  ? "/brand/logos/krest-lockup-dark.svg"
                  : "/brand/logos/krest-lockup-light.svg"
              }
              alt="Krest"
              className="h-7 w-auto"
            />
          </Link>
          <span className="hidden md:inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-secondary text-[11px] font-mono text-muted">
            <span className="w-1.5 h-1.5 rounded-full bg-settled" />
            Arc {network} · {chainId}
          </span>
        </div>

        {/* Center: Apple-style Segmented Mode Switcher */}
        <nav
          aria-label="Primary"
          className="inline-flex items-center p-1 rounded-full bg-secondary"
        >
          <Link
            href="/"
            className={`px-3.5 sm:px-4 py-1.5 rounded-full text-xs sm:text-[13px] font-medium transition-all ${
              activeRoute === "home"
                ? "bg-card text-ink font-semibold shadow-sm"
                : "text-muted hover:text-ink"
            }`}
          >
            My Treasury
          </Link>
          <Link
            href="/demo"
            className={`px-3.5 sm:px-4 py-1.5 rounded-full text-xs sm:text-[13px] font-medium transition-all ${
              activeRoute === "demo"
                ? "bg-card text-ink font-semibold shadow-sm"
                : "text-muted hover:text-ink"
            }`}
          >
            1-Click Sandbox
          </Link>
        </nav>

        {/* Right: Actions */}
        <div className="flex items-center gap-2 shrink-0">
          {walletSlot}
          {contractItems.length > 0 && (
            <div className="hidden lg:block">
              <DropdownMenu triggerLabel="Contracts" items={contractItems} />
            </div>
          )}
          <button
            type="button"
            onClick={toggleTheme}
            aria-label="Toggle color theme"
            data-interactive="true"
            className="h-8 px-3 rounded-full text-xs font-medium bg-secondary text-ink hover:bg-border transition-colors"
          >
            {dark ? "Light" : "Dark"}
          </button>
        </div>
      </div>
    </header>
  );
}
