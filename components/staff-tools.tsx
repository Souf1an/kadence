import { LanguageSwitcher } from "@/components/language-switcher";
import { ThemeToggle } from "@/components/theme-toggle";

// Language switcher + light/dark switch for the kitchen and owner headers: ONE row, 44 px targets,
// compact on phones (the switcher shows EN / FR / ع below 640 px). Must sit inside <Suspense>
// (the language switcher reads the URL). `compact`: short language labels at every width (owner sidebar).
export function StaffTools({ compact = false }: { compact?: boolean } = {}) {
  return (
    <div className="flex flex-nowrap items-center gap-2">
      <LanguageSwitcher compact={compact} />
      <ThemeToggle showsNext />
    </div>
  );
}
