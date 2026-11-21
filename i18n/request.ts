import { notFound } from "next/navigation";
import { locale as rootLocale } from "next/root-params";
import { hasLocale } from "next-intl";
import { getRequestConfig } from "next-intl/server";
import { routing } from "./routing";

export default getRequestConfig(async () => {
  const current = await rootLocale();
  if (!hasLocale(routing.locales, current)) notFound();

  return {
    locale: current,
    messages: (await import(`../messages/${current}.json`)).default,
  };
});