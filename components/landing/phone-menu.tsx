"use client";

import { useEffect } from "react";

// Behaviour of the landing's phone menu. The menu itself is server HTML (app/[locale]/page.tsx): a <details>,
// so it opens, closes and its links work before this script runs. Once mounted this adds: close on a tap
// outside, Esc, Back, Tab leaving it, or when the screen becomes wide; a section link closes it and scrolls;
// the scrim and the scroll lock (globals.css, keyed on data-js); focus. Renders nothing.
//
// Back: opening adds ONE history entry (Next's patched pushState keeps its router state in it). Back leaves
// that entry and closes the menu; closing any other way removes the entry again.
const WIDE = "(min-width: 768px)"; // the CSS breakpoint of the phone header

export function PhoneMenu({ id }: { id: string }) {
  useEffect(() => {
    const menu = document.getElementById(id) as HTMLDetailsElement | null;
    const button = menu?.querySelector("summary");
    if (!menu || !button) return;
    menu.dataset.js = "1";
    const marked = () => Boolean((window.history.state as { landingMenu?: boolean } | null)?.landingMenu);
    const close = (focusButton = false) => {
      if (!menu.open) return;
      const inside = menu.contains(document.activeElement);
      menu.open = false;
      if (focusButton || inside) button.focus({ preventScroll: true });
    };

    const onToggle = () => {
      if (menu.open) {
        if (!marked()) window.history.pushState({ landingMenu: true }, "");
        menu.querySelector<HTMLElement>("nav a")?.focus({ preventScroll: true });
      } else if (marked()) window.history.back();
    };
    const onPop = () => {
      if (!marked()) close();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close(true);
    };
    const onClick = (e: MouseEvent) => {
      if (!menu.open) return;
      const target = e.target as Element;
      if (!menu.contains(target)) return close();
      const link = target.closest<HTMLAnchorElement>("nav a");
      if (!link || e.ctrlKey || e.metaKey || e.shiftKey) return;
      e.preventDefault();
      const href = link.getAttribute("href") ?? "";
      // Another page (staff sign-in): it takes the place of the menu's history entry.
      if (!href.startsWith("#")) return void (marked() ? window.location.replace(href) : window.location.assign(href));
      const section = document.getElementById(href.slice(1));
      window.history.replaceState(null, "", href);
      menu.open = false; // unlocks the page before it scrolls
      section?.scrollIntoView();
      section?.focus({ preventScroll: true });
    };
    const onFocusOut = (e: FocusEvent) => {
      if (e.relatedTarget && !menu.contains(e.relatedTarget as Node)) close();
    };
    const wide = window.matchMedia(WIDE);
    const onWide = () => {
      if (wide.matches) close();
    };

    menu.addEventListener("toggle", onToggle);
    menu.addEventListener("focusout", onFocusOut);
    window.addEventListener("popstate", onPop);
    document.addEventListener("keydown", onKey);
    document.addEventListener("click", onClick);
    wide.addEventListener("change", onWide);
    if (menu.open) onToggle(); // opened before the script ran
    return () => {
      menu.removeEventListener("toggle", onToggle);
      menu.removeEventListener("focusout", onFocusOut);
      window.removeEventListener("popstate", onPop);
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("click", onClick);
      wide.removeEventListener("change", onWide);
      delete menu.dataset.js;
    };
  }, [id]);
  return null;
}
