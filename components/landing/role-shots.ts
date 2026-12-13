// Role screenshots on the landing page: real screens of the demo café (kadence-handoff/ui-directions/landing/app,
// cropped to the frame and saved as WebP). French uses the English captures (the app has no French capture set).
// They show the app as of Dec 11, 2026: retake them when those screens change.

import menu_en_light from "@/public/landing/app/customer-menu__phone__light.webp";
import menu_en_dark from "@/public/landing/app/customer-menu__phone__dark.webp";
import menu_ar_light from "@/public/landing/app/customer-menu-ar__phone__light.webp";
import menu_ar_dark from "@/public/landing/app/customer-menu-ar__phone__dark.webp";
import board_en_light from "@/public/landing/app/board-spread-kitchen__tablet__light.webp";
import board_en_dark from "@/public/landing/app/board-spread-kitchen__tablet__dark.webp";
import board_ar_light from "@/public/landing/app/board-spread-kitchen-ar__tablet__light.webp";
import board_ar_dark from "@/public/landing/app/board-spread-kitchen-ar__tablet__dark.webp";
import stats_en_light from "@/public/landing/app/owner-stats__desktop__light.webp";
import stats_en_dark from "@/public/landing/app/owner-stats__desktop__dark.webp";
import stats_ar_light from "@/public/landing/app/owner-stats-ar__desktop__light.webp";
import stats_ar_dark from "@/public/landing/app/owner-stats-ar__desktop__dark.webp";
import hero_board_en_light from "@/public/landing/app/board-spread-kitchen__hero__light.webp";
import hero_board_en_dark from "@/public/landing/app/board-spread-kitchen__hero__dark.webp";
import hero_board_ar_light from "@/public/landing/app/board-spread-kitchen-ar__hero__light.webp";
import hero_board_ar_dark from "@/public/landing/app/board-spread-kitchen-ar__hero__dark.webp";
import hero_menu_en_light from "@/public/landing/app/customer-menu__hero__light.webp";
import hero_menu_en_dark from "@/public/landing/app/customer-menu__hero__dark.webp";
import hero_menu_ar_light from "@/public/landing/app/customer-menu-ar__hero__light.webp";
import hero_menu_ar_dark from "@/public/landing/app/customer-menu-ar__hero__dark.webp";

export const ROLE_SHOTS = {
  menu: { en: { light: menu_en_light, dark: menu_en_dark }, ar: { light: menu_ar_light, dark: menu_ar_dark } },
  board: { en: { light: board_en_light, dark: board_en_dark }, ar: { light: board_ar_light, dark: board_ar_dark } },
  stats: { en: { light: stats_en_light, dark: stats_en_dark }, ar: { light: stats_ar_light, dark: stats_ar_dark } },
} as const;

// The hero's floating devices (owner, Dec 13, as the approved mockup): the same Dec 11 captures, cropped from the
// top to the hero frames (tablet 3:4, phone 390x780), so object-fit fills them without zooming in.
export const HERO_SHOTS = {
  board: { en: { light: hero_board_en_light, dark: hero_board_en_dark }, ar: { light: hero_board_ar_light, dark: hero_board_ar_dark } },
  menu: { en: { light: hero_menu_en_light, dark: hero_menu_en_dark }, ar: { light: hero_menu_ar_light, dark: hero_menu_ar_dark } },
} as const;
