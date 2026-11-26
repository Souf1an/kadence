import { Suspense } from "react";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { getLocale, getTranslations } from "next-intl/server";
import { prisma } from "@/lib/prisma";
import { getStaffContext } from "@/lib/staff";
import { formatPrice } from "@/lib/format";
import { deleteCategory, moveCategory } from "@/lib/menu-categories";
import { deleteItem, moveItem, setAvailability } from "@/lib/menu-items";
import { CategoryForm } from "@/components/category-form";
import { DishForm } from "@/components/dish-form";
import { DishOptions } from "@/components/dish-options";
import { OutOfStockBadge, RecipeEditor, type RecipeCost } from "@/components/recipe-editor";
import { divRoundHalfUp, SCALE } from "@/lib/cost-math";
import { loadStockDetails } from "@/lib/stock-availability";
import { toSafeNumber } from "@/lib/stats-core";
import { LanguageSwitcher } from "@/components/language-switcher";
import { DemoBanner } from "@/components/demo-banner";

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
  const [t, tRecipes, locale] = await Promise.all([getTranslations("MenuEditor"), getTranslations("Recipes"), getLocale()]);

  const staff = await getStaffContext(slug);
  if (staff.status === "anonymous") redirect("/sign-in");
  if (staff.status === "forbidden" || staff.role !== "OWNER") notFound();

  const currency = staff.restaurant.currency;

  const categories = await prisma.category.findMany({
    where: { restaurantId: staff.restaurant.id },
    orderBy: [{ sortOrder: "asc" }, { name: "asc" }],
    include: {
      translations: true,
      items: {
        orderBy: [{ sortOrder: "asc" }, { name: "asc" }],
        include: {
          translations: true,
          // Scoped by the category's restaurantId above (options hang off the dish).
          optionGroups: {
            orderBy: [{ sortOrder: "asc" }, { id: "asc" }],
            include: {
              translations: true,
              choices: {
                orderBy: [{ sortOrder: "asc" }, { id: "asc" }],
                include: { translations: true, recipeLines: { include: { ingredient: { select: { name: true, displayUnit: true, avgCostMicro: true } } } } },
              },
            },
          },
          recipeLines: { include: { ingredient: { select: { name: true, displayUnit: true, avgCostMicro: true } } } },
        },
      },
    },
  });

  // Recipes (owner-only page): ingredient names and quantities are fine here.
  const [ingredientRows, stock] = await Promise.all([
    prisma.ingredient.findMany({
      where: { restaurantId: staff.restaurant.id },
      orderBy: { name: "asc" },
      select: { id: true, name: true, displayUnit: true, archivedAt: true },
    }),
    loadStockDetails(staff.restaurant.id),
  ]);
  const ingredientName = new Map(ingredientRows.map((i) => [i.id, i.name]));
  const activeIngredients = ingredientRows.filter((i) => !i.archivedAt).map(({ id, name, displayUnit }) => ({ id, name, displayUnit }));
  const shortNames = (ids: string[] | undefined) => (ids ?? []).map((id) => ingredientName.get(id) ?? "?");
  const lineView = (l: { id: string; ingredientId: string; quantity: bigint; ingredient: { name: string; displayUnit: (typeof ingredientRows)[number]["displayUnit"] } }) => ({
    id: l.id,
    ingredientId: l.ingredientId,
    name: l.ingredient.name,
    displayUnit: l.ingredient.displayUnit,
    quantity: toSafeNumber(l.quantity, "quantity"),
  });

  // Cost of one portion from the CURRENT recipe and average costs (exact, rounded half up once).
  const recipeCost = (
    lines: { quantity: bigint; ingredient: { name: string; avgCostMicro: bigint | null } }[],
    priceCentimes?: number,
  ): RecipeCost => {
    if (lines.length === 0) return { kind: "empty" };
    const missing = lines.filter((l) => l.ingredient.avgCostMicro === null).map((l) => l.ingredient.name);
    if (missing.length > 0) return { kind: "unknown", names: missing };
    const exact = lines.reduce((sum, l) => sum + l.quantity * (l.ingredient.avgCostMicro as bigint), BigInt(0));
    return { kind: "known", costCentimes: toSafeNumber(divRoundHalfUp(exact, SCALE), "portion cost"), priceCentimes };
  };

  const categoryOptions = categories.map((c) => ({ id: c.id, name: c.name }));
  const button = "rounded-md border px-3 py-1 text-sm disabled:opacity-30";

  return (
    <>
      <DemoBanner isDemo={staff.restaurant.isDemo} />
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

        <ul className="mt-3 space-y-4">
          {categories.map((c, index) => (
            <li key={c.id} className="rounded-xl border p-4">
              <div className="flex items-center justify-between gap-3">
                <div>
                  <p className="font-medium">{c.name}</p>
                  <p className="text-xs text-gray-500">
                    {t("itemCount", { count: c.items.length })}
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
                  {c.items.length === 0 && (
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

              <div className="mt-5 border-t pt-4">
                <h3 className="text-sm font-semibold">{t("dishes")}</h3>
                {c.items.length === 0 && (
                  <p className="mt-2 text-sm text-gray-500">{t("noDishes")}</p>
                )}

                <ul className="mt-2 space-y-3">
                  {c.items.map((item, i) => (
                    <li key={item.id} className="rounded-lg border p-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <p className="font-medium">
                            {item.name}
                            {!item.isAvailable && (
                              <span className="ms-2 rounded bg-gray-200 px-2 py-0.5 text-xs">
                                {t("soldOut")}
                              </span>
                            )}
                            <OutOfStockBadge names={shortNames(stock.dishShort[item.id])} />
                          </p>
                          <p className="text-sm text-gray-500">
                            {formatPrice(item.price, currency, locale)}
                          </p>
                        </div>
                        <div className="flex flex-wrap items-center gap-2">
                          <form action={setAvailability.bind(null, slug, item.id, !item.isAvailable)}>
                            <button className={button}>
                              {item.isAvailable ? t("markSoldOut") : t("markAvailable")}
                            </button>
                          </form>
                          <form action={moveItem.bind(null, slug, item.id, "up")}>
                            <button aria-label={t("moveUp")} disabled={i === 0} className={button}>
                              ↑
                            </button>
                          </form>
                          <form action={moveItem.bind(null, slug, item.id, "down")}>
                            <button
                              aria-label={t("moveDown")}
                              disabled={i === c.items.length - 1}
                              className={button}
                            >
                              ↓
                            </button>
                          </form>
                          <form action={deleteItem.bind(null, slug, item.id)}>
                            <button className={button}>{t("delete")}</button>
                          </form>
                        </div>
                      </div>

                      <details className="mt-3">
                        <summary className="cursor-pointer text-sm underline">{t("edit")}</summary>
                        <div className="mt-3">
                          <DishForm
                            slug={slug}
                            currency={currency}
                            categories={categoryOptions}
                            defaultCategoryId={c.id}
                            dish={{
                              id: item.id,
                              name: item.name,
                              price: item.price,
                              description: item.description,
                              recipeNotes: item.recipeNotes,
                              categoryId: item.categoryId,
                              isAvailable: item.isAvailable,
                              translations: Object.fromEntries(
                                item.translations.map((tr) => [
                                  tr.locale,
                                  { name: tr.name, description: tr.description ?? "" },
                                ]),
                              ),
                            }}
                          />
                          {/* A sibling of the dish form, never inside it (no nested forms). */}
                          <DishOptions
                            slug={slug}
                            dishId={item.id}
                            currency={currency}
                            groups={item.optionGroups.map((g) => ({
                              id: g.id,
                              name: g.name,
                              required: g.required,
                              translations: Object.fromEntries(g.translations.map((tr) => [tr.locale, tr.name])),
                              choices: g.choices.map((c) => ({
                                id: c.id,
                                name: c.name,
                                priceDelta: c.priceDelta,
                                isAvailable: c.isAvailable,
                                translations: Object.fromEntries(c.translations.map((tr) => [tr.locale, tr.name])),
                                recipe: c.recipeLines.map(lineView),
                                recipeCost: recipeCost(c.recipeLines),
                                short: shortNames(stock.choiceShort[c.id]),
                              })),
                            }))}
                            ingredients={activeIngredients}
                          />
                          <details className="mt-6 border-t pt-4">
                            <summary className="cursor-pointer text-sm font-semibold">
                              {tRecipes("dishHeading")} ({item.recipeLines.length})
                            </summary>
                            <div className="mt-3">
                              <RecipeEditor
                                slug={slug}
                                target={{ kind: "dish", id: item.id }}
                                lines={item.recipeLines.map(lineView)}
                                ingredients={activeIngredients}
                                cost={recipeCost(item.recipeLines, item.price)}
                                currency={currency}
                              />
                            </div>
                          </details>
                        </div>
                      </details>
                    </li>
                  ))}
                </ul>

                <details className="mt-3">
                  <summary className="cursor-pointer text-sm underline">{t("addDish")}</summary>
                  <div className="mt-3">
                    <DishForm
                      slug={slug}
                      currency={currency}
                      categories={categoryOptions}
                      defaultCategoryId={c.id}
                    />
                  </div>
                </details>
              </div>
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