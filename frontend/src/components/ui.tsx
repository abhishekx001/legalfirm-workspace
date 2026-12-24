"use client";

import React, { useEffect, useRef, useState } from "react";
import { FileText, MoreHorizontal, X } from "lucide-react";
import { humanizeRole, humanizeStatus } from "../lib/humanize";

export type ButtonVariant = "primary" | "secondary" | "danger" | "ghost";
export type StatusTone = "green" | "amber" | "red" | "blue" | "gray";

export function Button({
  variant = "secondary",
  className = "",
  ...props
}: React.ButtonHTMLAttributes<HTMLButtonElement> & { variant?: ButtonVariant }) {
  const styles: Record<ButtonVariant, string> = {
    primary:
      "bg-[#1c1c1d] text-white border-[#1c1c1d] hover:bg-[#2a2a2c] focus:ring-slate-400/30",
    secondary:
      "bg-white text-slate-700 border-slate-300 hover:bg-slate-50 focus:ring-slate-400/20",
    danger:
      "bg-red-600 text-white border-red-600 hover:bg-red-700 focus:ring-red-500/30",
    ghost:
      "bg-transparent text-slate-600 border-transparent hover:bg-slate-100 focus:ring-slate-400/20",
  };
  return (
    <button
      {...props}
      className={`inline-flex items-center justify-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border transition focus:outline-none focus:ring-2 disabled:opacity-45 disabled:pointer-events-none ${styles[variant]} ${className}`}
    />
  );
}

const TONE_MAP: Record<StatusTone, string> = {
  green: "bg-emerald-50 text-emerald-700 border-emerald-200",
  amber: "bg-amber-50 text-amber-800 border-amber-200",
  red: "bg-red-50 text-red-700 border-red-200",
  blue: "bg-blue-50 text-blue-700 border-blue-200",
  gray: "bg-slate-100 text-slate-600 border-slate-200",
};

export function Badge({
  tone = "gray",
  className = "",
  children,
}: {
  tone?: StatusTone;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <span
      className={`inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-medium rounded-full border ${TONE_MAP[tone]} ${className}`}
    >
      {children}
    </span>
  );
}

export function StatusPill({
  status,
  label,
}: {
  status: string;
  label?: string;
}) {
  let tone: StatusTone = "gray";
  if (["saved", "approved", "merged", "completed", "Available", "anchored"].includes(status)) {
    tone = "green";
  } else if (
    ["in_review", "changes_requested", "needs_review", "conflict", "Older version", "running", "queued", "offline", "stale", "unresolved"].includes(
      status
    )
  ) {
    tone = "amber";
  } else if (["failed", "rejected", "cancelled", "revoked", "Source unavailable", "blocked"].includes(status)) {
    tone = "red";
  } else if (["waiting_for_review", "ai", "open", "info"].includes(status)) {
    tone = "blue";
  }
  return <Badge tone={tone}>{label || humanizeStatus(status)}</Badge>;
}

export function RoleBadge({ role }: { role: string }) {
  const tone: StatusTone =
    role === "partner" ? "blue" : role === "editor" ? "gray" : "amber";
  return <Badge tone={tone}>{humanizeRole(role)}</Badge>;
}

export function Card({
  className = "",
  children,
}: {
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <div className={`bg-white rounded-lg border border-slate-200 shadow-xs ${className}`}>
      {children}
    </div>
  );
}

export function Input({
  className = "",
  ...props
}: React.InputHTMLAttributes<HTMLInputElement>) {
  return (
    <input
      {...props}
      className={`px-3 py-1.5 text-sm bg-white border border-slate-300 rounded-lg text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-slate-400/25 focus:border-[#1c1c1d] transition ${className}`}
    />
  );
}

export function Tabs({
  items,
  value,
  onChange,
}: {
  items: { id: string; label: string; count?: number }[];
  value: string;
  onChange: (id: string) => void;
}) {
  return (
    <div className="flex items-center gap-1 border-b border-slate-200 overflow-x-auto">
      {items.map((item) => {
        const active = value === item.id;
        return (
          <button
            key={item.id}
            type="button"
            onClick={() => onChange(item.id)}
            className={`inline-flex items-center gap-1.5 px-3.5 py-2.5 text-xs font-medium border-b-2 whitespace-nowrap transition ${
              active
                ? "border-[#1c1c1d] text-[#1c1c1d]"
                : "border-transparent text-slate-600 hover:text-slate-900 hover:border-slate-300"
            }`}
          >
            <span>{item.label}</span>
            {typeof item.count === "number" && (
              <span
                className={`px-1.5 py-0.2 rounded-full text-[10px] font-semibold ${
                  active ? "bg-slate-200 text-slate-900" : "bg-slate-100 text-slate-600"
                }`}
              >
                {item.count}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}

export function Dialog({
  open,
  onClose,
  title,
  description,
  children,
  maxWidth = "max-w-lg",
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  description?: string;
  children: React.ReactNode;
  maxWidth?: string;
}) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open) return null;
  return (
    <div
      className="fixed inset-0 z-50 bg-slate-900/40 backdrop-blur-xs flex items-center justify-center p-4"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        className={`bg-white rounded-xl border border-slate-200 shadow-xl w-full ${maxWidth} overflow-hidden`}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between">
          <div>
            <h3 className="text-sm font-semibold text-slate-900">{title}</h3>
            {description && <p className="text-xs text-slate-500 mt-0.5">{description}</p>}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close dialog"
            className="p-1 rounded-md text-slate-400 hover:text-slate-700 hover:bg-slate-100"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
        <div className="p-5">{children}</div>
      </div>
    </div>
  );
}

export function Drawer({
  open,
  onClose,
  title,
  children,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  children: React.ReactNode;
}) {
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 bg-slate-900/30 flex justify-end" onClick={onClose}>
      <div
        className="w-full max-w-md bg-white h-full border-l border-slate-200 shadow-xl flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between">
          <h3 className="text-sm font-semibold text-slate-900">{title}</h3>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close drawer"
            className="p-1 rounded-md text-slate-400 hover:text-slate-700 hover:bg-slate-100"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
        <div className="flex-1 overflow-y-auto p-5">{children}</div>
      </div>
    </div>
  );
}

export function DropdownMenu({
  items,
  label = "Actions",
}: {
  items: { label: string; onClick: () => void; danger?: boolean; disabled?: boolean }[];
  label?: string;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onDocClick);
    return () => document.removeEventListener("mousedown", onDocClick);
  }, []);

  return (
    <div className="relative inline-block" ref={ref}>
      <button
        type="button"
        aria-label={label}
        onClick={() => setOpen((v) => !v)}
        className="p-1.5 rounded-lg border border-slate-200 bg-white text-slate-600 hover:bg-slate-50 hover:text-slate-900 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
      >
        <MoreHorizontal className="w-4 h-4" />
      </button>
      {open && (
        <div className="absolute right-0 mt-1 w-44 bg-white rounded-lg border border-slate-200 shadow-lg py-1 z-30">
          {items.map((item) => (
            <button
              key={item.label}
              type="button"
              disabled={item.disabled}
              onClick={() => {
                setOpen(false);
                item.onClick();
              }}
              className={`w-full text-left px-3 py-1.5 text-xs transition disabled:opacity-40 ${
                item.danger
                  ? "text-red-600 hover:bg-red-50"
                  : "text-slate-700 hover:bg-slate-50"
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

export function Tooltip({
  text,
  children,
}: {
  text: string;
  children: React.ReactNode;
}) {
  return (
    <span className="relative group inline-flex items-center">
      {children}
      <span className="pointer-events-none opacity-0 group-hover:opacity-100 transition-opacity absolute bottom-full left-1/2 -translate-x-1/2 mb-1.5 px-2 py-1 text-[10px] font-medium text-white bg-slate-900 rounded whitespace-nowrap z-40 shadow-sm">
        {text}
      </span>
    </span>
  );
}

export function EmptyState({
  icon,
  title,
  description,
  action,
}: {
  icon?: React.ReactNode;
  title: string;
  description: string;
  action?: React.ReactNode;
}) {
  return (
    <div className="py-10 px-4 text-center space-y-2 border border-dashed border-slate-200 rounded-lg bg-slate-50/50">
      {icon && <div className="flex justify-center text-slate-400">{icon}</div>}
      <div className="text-sm font-medium text-slate-800">{title}</div>
      <p className="text-xs text-slate-500 max-w-sm mx-auto">{description}</p>
      {action && <div className="pt-2">{action}</div>}
    </div>
  );
}

export function Skeleton({ className = "h-4 w-full" }: { className?: string }) {
  return <div className={`bg-slate-200/80 rounded animate-pulse ${className}`} />;
}

export function SourceChip({
  label,
  availability,
  onClick,
}: {
  label: string;
  availability?: string;
  onClick?: () => void;
}) {
  const isOlder = availability === "Older version";
  const isMissing = availability === "Source unavailable";
  return (
    <button
      type="button"
      onClick={onClick}
      className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border text-[11px] font-medium transition ${
        isMissing
          ? "bg-red-50 border-red-200 text-red-700"
          : isOlder
          ? "bg-amber-50 border-amber-200 text-amber-800"
          : "bg-slate-50 border-slate-200 text-slate-800 hover:bg-slate-100"
      }`}
    >
      <FileText className="w-3 h-3 shrink-0" />
      <span className="truncate max-w-[200px]">{label}</span>
      {isOlder && <span className="text-[10px] font-semibold">• Older version</span>}
      {isMissing && <span className="text-[10px] font-semibold">• Source unavailable</span>}
    </button>
  );
}

export function DiffViewer({
  oldText,
  newText,
  oldLabel = "Current",
  newLabel = "Proposed",
}: {
  oldText: string;
  newText: string;
  oldLabel?: string;
  newLabel?: string;
}) {
  return (
    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-[11px]">
      <div className="p-2.5 rounded-lg bg-red-50/60 border border-red-200/80">
        <div className="font-semibold text-red-800 mb-1">{oldLabel}</div>
        <div className="text-slate-800 leading-relaxed">{oldText}</div>
      </div>
      <div className="p-2.5 rounded-lg bg-emerald-50/60 border border-emerald-200/80">
        <div className="font-semibold text-emerald-800 mb-1">{newLabel}</div>
        <div className="text-slate-800 leading-relaxed">{newText}</div>
      </div>
    </div>
  );
}

export function Stepper({
  steps,
  activeIndex,
}: {
  steps: string[];
  activeIndex: number;
}) {
  return (
    <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
      {steps.map((step, i) => {
        const done = i < activeIndex;
        const current = i === activeIndex;
        return (
          <React.Fragment key={step}>
            <div className="flex items-center gap-1 shrink-0">
              <span
                className={`w-4 h-4 rounded-full text-[10px] font-semibold flex items-center justify-center ${
                  done
                    ? "bg-emerald-600 text-white"
                    : current
                    ? "bg-[#1c1c1d] text-white"
                    : "bg-slate-200 text-slate-600"
                }`}
              >
                {done ? "✓" : i + 1}
              </span>
              <span
                className={`text-[11px] font-medium ${
                  current ? "text-slate-900" : done ? "text-emerald-700" : "text-slate-400"
                }`}
              >
                {step}
              </span>
            </div>
            {i < steps.length - 1 && <div className="h-px w-3 bg-slate-200 shrink-0" />}
          </React.Fragment>
        );
      })}
    </div>
  );
}
