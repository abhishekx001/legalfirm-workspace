import React from "react";

type ButtonVariant = "primary" | "secondary" | "danger" | "ghost";
type BadgeTone = "green" | "amber" | "red" | "blue" | "gray" | "indigo";

export function Button({
  variant = "secondary",
  className = "",
  ...props
}: React.ButtonHTMLAttributes<HTMLButtonElement> & { variant?: ButtonVariant }) {
  const styles: Record<ButtonVariant, string> = {
    primary:
      "bg-[#1c1c1d] text-white border-[#1c1c1d] hover:bg-[#2a2a2c] focus:ring-slate-500/30",
    secondary:
      "bg-white text-slate-700 border-slate-300 hover:bg-slate-50 focus:ring-slate-400/25",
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

export function Card({
  className = "",
  children,
}: {
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <div className={`bg-white rounded-lg border border-slate-200/90 shadow-xs ${className}`}>
      {children}
    </div>
  );
}

export function Badge({
  tone = "gray",
  className = "",
  children,
}: {
  tone?: BadgeTone;
  className?: string;
  children: React.ReactNode;
}) {
  const tones: Record<BadgeTone, string> = {
    green: "bg-emerald-50 text-emerald-700 border-emerald-200",
    amber: "bg-amber-50 text-amber-800 border-amber-200",
    red: "bg-red-50 text-red-700 border-red-200",
    blue: "bg-slate-100 text-slate-700 border-slate-300",
    gray: "bg-slate-100 text-slate-700 border-slate-200",
    indigo: "bg-slate-800 text-white border-slate-800",
  };
  return (
    <span
      className={`inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-medium rounded-full border ${tones[tone]} ${className}`}
    >
      {children}
    </span>
  );
}

export function Input({
  className = "",
  ...props
}: React.InputHTMLAttributes<HTMLInputElement>) {
  return (
    <input
      {...props}
      className={`px-3 py-1.5 text-sm bg-white border border-slate-300 rounded-lg text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-slate-500/25 focus:border-slate-700 transition ${className}`}
    />
  );
}
