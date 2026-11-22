import { Suspense } from "react";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { prisma } from "@/lib/prisma";
import { getStaffContext } from "@/lib/staff";
import { deleteCategory, moveCategory } from "@/lib/menu-categories";
import { CategoryForm } from "@/components/category-form";
import { LanguageSwitcher } from "@/components/language-switcher";

type Params = Promise<{ slug: string }>;

export default async function MenuEditorPage({ params }: { params: Params }) {
  const t = await getTranslations("MenuEditor");
  return (
    <main className="mx-auto max-w-2xl p-6">
      <Suspense fallback={<p className="text-gray-500">{t("loading")}</p>}>
        <MenuEditor params={params} />
      </Suspense>
    </main>
  );
}

async function MenuEditor({ params }: { params: Params }) {
  const { slug } = await params;
  const t = await getTranslations("MenuEditor");

  const staff = await getStaffContext(slug);
  if (staff.status === "anonymous") redirect("/sign-in");
  if (staff.status === "forbidden" || staff.role !== "OWNER") notFound();

  const categories = await prisma.category.findMany({
    where: { restaurantId: staff.restaurant.id },
    orderBy: [{ sortOrder: "asc" }, { name: "asc" }],
    include: { translations: true, _count: { select: { items: true } } },
  });

  const button = "rounded-md border px-3 py-1 text-sm disabled:opacity-30";

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-bold">
          {t("title", { restaurant: staff.restaurant.name })}
        </h1>
        <div className="flex items-center gap-3 text-sm">
          <LanguageSwitcher />
          <Link href={`/kitchen/${slug}`} className="underline">
            {t("back")}
          </Link>
        </div>
      </div>

      <section className="mt-8">
        <h2 className="font-semibold">{t("categories")}</h2>
        {categories.length === 0 && <p className="mt-3 text-gray-500">{t("empty")}</p>}

        <ul className="mt-3 space-y-3">
          {categories.map((c, index) => (
            <li key={c.id} className="rounded-xl border p-4">
              <div className="flex items-center justify-between gap-3">
                <div>
                  <p className="font-medium">{c.name}</p>
                  <p className="text-xs text-gray-500">
                    {t("itemCount", { count: c._count.items })}
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <form action={moveCategory.bind(null, slug, c.id, "up")}>
                    <button aria-label={t("moveUp")} disabled={index === 0} className={button}>
                      ↑
                    </button>
                  </form>
                  <form action={moveCategory.bind(null, slug, c.id, "down")}>
                    <button
                      aria-label={t("moveDown")}
                      disabled={index === categories.length - 1}
                      className={button}
                    >
                      ↓
                    </button>
                  </form>
                  {c._count.items === 0 && (
                    <form action={deleteCategory.bind(null, slug, c.id)}>
                      <button className={button}>{t("delete")}</button>
                    </form>
                  )}
                </div>
              </div>

              <details className="mt-3">
                <summary className="cursor-pointer text-sm underline">{t("edit")}</summary>
                <div className="mt-3">
                  <CategoryForm
                    slug={slug}
                    category={{
                      id: c.id,
                      name: c.name,
                      translations: Object.fromEntries(
                        c.translations.map((tr) => [tr.locale, tr.name]),
                      ),
                    }}
                  />
                </div>
              </details>
            </li>
          ))}
        </ul>
      </section>

      <section className="mt-8">
        <h2 className="font-semibold">{t("addHeading")}</h2>
        <div className="mt-3">
          <CategoryForm slug={slug} />
        </div>
      </section>
    </>
  );
}