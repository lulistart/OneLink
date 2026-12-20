"use client";

import { Moon, Sun } from "lucide-react";
import { useEffect, useState } from "react";

export function ThemeToggle() {
  const [theme, setTheme] = useState("light");
  useEffect(() => {
    let saved = "";
    try { saved = localStorage.getItem("app-shell-theme") || ""; } catch { /* Storage can be disabled. */ }
    const value = saved === "dark" || saved === "light" ? saved : matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
    document.documentElement.dataset.theme = value;
    setTheme(value);
  }, []);
  function toggle() {
    const value = theme === "dark" ? "light" : "dark";
    document.documentElement.dataset.theme = value;
    try { localStorage.setItem("app-shell-theme", value); } catch { /* The current page still switches. */ }
    setTheme(value);
  }
  return <button type="button" className="button button-ghost icon-button theme-toggle" aria-label="切换深浅色"
    title={theme === "dark" ? "切换浅色" : "切换深色"} onClick={toggle}>
    {theme === "dark" ? <Sun size={16} /> : <Moon size={16} />}
  </button>;
}
