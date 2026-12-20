import { Suspense } from "react";
import { notFound } from "next/navigation";
import { getLocale, getTranslations } from "next-intl/server";
import { redirect } from "@/i18n/navigation";
import { prisma } from "@/lib/prisma";
import { getStaffContext } from "@/lib/staff";
import { formatPrice } from "@/lib/format";
import { deleteCategory, moveCategory } from "@/lib/menu-categories";
import { deleteItem, moveItem, setAvailability } from "@/lib/menu-items";
import { CategoryForm } from "@/components/category-form";
import { DishForm } from "@/components/dish-form";
import { DishOptions } from "@/components/dish-options";
import { DishPhoto } from "@/components/dish-photo";
import { DishPhotoEditor } from "@/components/dish-photo-editor";
import { MenuActionButton } from "@/components/menu-action-button";
import { Stamp } from "@/components/stamp";
import { OutOfStockBadge, RecipeEditor, type RecipeCost } from "@/components/recipe-editor";
import { divRoundHalfUp, SCALE } from "@/lib/cost-math";
import { loadStockDetails } from "@/lib/stock-availability";
import { toSafeNumber } from "@/lib/stats-core";

type Params = Promise<{ slug: string }>;

export default async function MenuEditorPage({ params }: { params: Params }) {
  const t = await getTranslations("MenuEditor");
  return (
    <main className="mx-auto max-w-5xl p-6">
      <Suspense fallback={<p className="text-muted">{t("loading")}</p>}>
        <MenuEditor params={params} />
      </Suspense>
    </main>
  );
}

async function MenuEditor({ params }: { params: Params }) {
  const { slug } = await params;
  const [t, tRecipes, locale] = await Promise.all([getTranslations("MenuEditor"), getTranslations("Recipes"), getLocale()]);

  const staff = await getStaffContext(slug);
  if (staff.status === "anonymous") redirect({ href: "/sign-in", locale: await getLocale() });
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
  const small = "btn btn-secondary btn-sm";
  const round = "btn btn-secondary btn-round";

  return (
    <>
      {/* Navigation, tools, sign-out and the demo notice: the staff shell (../layout.tsx). */}
      <div className="menu-head">
        <h1 className="text-3xl font-semibold">{t("heading")}</h1>
        <div className="menu-head-actions">
          <a href="#new-category" className="btn btn-secondary">
            <Icon paths={PLUS} />
            {t("addCategory")}
          </a>
          {categories[0] && (
            <a href={`#new-dish-${categories[0].id}`} className="btn btn-primary">
              {t("addDishSubmit")}
              <Stamp paths={PLUS} />
            </a>
          )}
        </div>
      </div>

      {/* Category chips: jump links to each category (every category stays on the page). */}
      {categories.length > 0 && (
        <nav aria-label={t("categories")} className="menu-chips">
          {categories.map((c) => (
            <a key={c.id} href={`#cat-${c.id}`} className="menu-chip">
              {c.name}
              <span className="num">{c.items.length}</span>
            </a>
          ))}
        </nav>
      )}
      {categories.length === 0 && <p className="mt-4 text-muted">{t("empty")}</p>}

      {categories.map((c, index) => (
        <section key={c.id} id={`cat-${c.id}`} className="menu-cat" aria-labelledby={`cat-h-${c.id}`}>
          <div className="menu-cat-head">
            <h2 id={`cat-h-${c.id}`} className="menu-cat-title">
              {c.name}
              <span className="menu-count num">{t("itemCount", { count: c.items.length })}</span>
            </h2>
            <div className="menu-tools">
              <MenuActionButton action={moveCategory.bind(null, slug, c.id, "up")} label={t("moveUp")} disabled={index === 0} className={round}>
                <Icon paths={UP} />
              </MenuActionButton>
              <MenuActionButton action={moveCategory.bind(null, slug, c.id, "down")} label={t("moveDown")} disabled={index === categories.length - 1} className={round}>
                <Icon paths={DOWN} />
              </MenuActionButton>
              {c.items.length === 0 && (
                <MenuActionButton action={deleteCategory.bind(null, slug, c.id)} className="btn btn-danger btn-sm">
                  {t("delete")}
                </MenuActionButton>
              )}
            </div>
          </div>

          <details className="mt-1">
            <summary className="link cursor-pointer text-sm">{t("editCategory")}</summary>
            <div className="mt-3">
              <CategoryForm
                slug={slug}
                category={{
                  id: c.id,
                  name: c.name,
                  translations: Object.fromEntries(c.translations.map((tr) => [tr.locale, tr.name])),
                }}
              />
            </div>
          </details>

          {c.items.length === 0 && <p className="mt-3 text-sm text-muted">{t("noDishes")}</p>}

          <ul className="menu-dishes">
            {c.items.map((item, i) => {
              const choices = item.optionGroups.reduce((n, g) => n + g.choices.length, 0);
              return (
                <li key={item.id} className={item.isAvailable ? "menu-dish" : "menu-dish menu-dish-off"} data-dish-row={item.id}>
                  <div className="menu-dish-row">
                    {/* The photo, or the tinted tile (also when the photo fails to load). */}
                    <DishPhoto src={item.thumbUrl} size={56} />
                    <div className="menu-dish-main">
                      <p className="menu-dish-name">
                        {item.name}
                        <OutOfStockBadge names={shortNames(stock.dishShort[item.id])} />
                      </p>
                      <p className="menu-dish-meta">
                        <span className={item.recipeLines.length > 0 ? "badge badge-soft" : "badge badge-dashed"}>
                          {item.recipeLines.length > 0 ? t("recipeCount", { count: item.recipeLines.length }) : t("noRecipe")}
                        </span>
                        {choices > 0 && <span className="badge badge-soft">{t("optionCount", { count: choices })}</span>}
                      </p>
                    </div>
                    {/* Availability: the same server action as before, shown as a switch. */}
                    <MenuActionButton action={setAvailability.bind(null, slug, item.id, !item.isAvailable)} pressed={item.isAvailable} className="menu-switch">
                      <span className="menu-switch-track" aria-hidden="true"><i /></span>
                      {t("onMenu")}
                    </MenuActionButton>
                    <p className="menu-dish-price num">{formatPrice(item.price, currency, locale)}</p>
                  </div>

                  <details className="menu-dish-edit">
                    <summary className={`${round} menu-dish-pen`} aria-label={t("editDish", { name: item.name })} title={t("edit")}>
                      <Icon paths={PEN} mirror />
                    </summary>
                    <div className="menu-editor">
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
                            item.translations.map((tr) => [tr.locale, { name: tr.name, description: tr.description ?? "" }]),
                          ),
                        }}
                      />
                      {/* Siblings of the dish form, never inside it (no nested forms). */}
                      <DishPhotoEditor slug={slug} dishId={item.id} thumbUrl={item.thumbUrl} demo={staff.restaurant.isDemo} />
                      <DishOptions
                        slug={slug}
                        dishId={item.id}
                        currency={currency}
                        groups={item.optionGroups.map((g) => ({
                          id: g.id,
                          name: g.name,
                          required: g.required,
                          translations: Object.fromEntries(g.translations.map((tr) => [tr.locale, tr.name])),
                          choices: g.choices.map((ch) => ({
                            id: ch.id,
                            name: ch.name,
                            priceDelta: ch.priceDelta,
                            isAvailable: ch.isAvailable,
                            translations: Object.fromEntries(ch.translations.map((tr) => [tr.locale, tr.name])),
                            recipe: ch.recipeLines.map(lineView),
                            recipeCost: recipeCost(ch.recipeLines),
                            short: shortNames(stock.choiceShort[ch.id]),
                          })),
                        }))}
                        ingredients={activeIngredients}
                      />
                      <details className="menu-sub">
                        <summary className="text-sm font-semibold">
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
                      <div className="menu-editor-tools">
                        <MenuActionButton action={moveItem.bind(null, slug, item.id, "up")} label={t("moveUp")} disabled={i === 0} className={round}>
                          <Icon paths={UP} />
                        </MenuActionButton>
                        <MenuActionButton action={moveItem.bind(null, slug, item.id, "down")} label={t("moveDown")} disabled={i === c.items.length - 1} className={round}>
                          <Icon paths={DOWN} />
                        </MenuActionButton>
                        <span className="grow" />
                        <MenuActionButton action={deleteItem.bind(null, slug, item.id)} className="btn btn-danger">
                          <Icon paths={TRASH} />
                          {t("deleteDish")}
                        </MenuActionButton>
                      </div>
                    </div>
                  </details>
                </li>
              );
            })}
          </ul>

          <details className="menu-add" id={`new-dish-${c.id}`}>
            <summary className={small}>
              <Icon paths={PLUS} />
              {t("addDish")}
            </summary>
            <div className="mt-3">
              <DishForm slug={slug} currency={currency} categories={categoryOptions} defaultCategoryId={c.id} />
            </div>
          </details>
        </section>
      ))}

      <section id="new-category" className="menu-cat" aria-labelledby="new-category-h">
        <h2 id="new-category-h" className="menu-cat-title">{t("addHeading")}</h2>
        <div className="mt-3">
          <CategoryForm slug={slug} />
        </div>
      </section>
    </>
  );
}

const PLUS = ["M12 5v14", "M5 12h14"];
const UP = ["M12 19V5", "M6 11l6-6 6 6"];
const DOWN = ["M12 5v14", "M6 13l6 6 6-6"];
const PEN = ["M4 20h4L19 9l-4-4L4 16z", "M13.5 6.5l4 4"];
const TRASH = ["M4 7h16", "M10 11v6", "M14 11v6", "M6 7l1 13h10l1-13", "M9 7V4h6v3"];

function Icon({ paths, mirror = false }: { paths: string[]; mirror?: boolean }) {
  return (
    <svg viewBox="0 0 24 24" className={`h-5 w-5 shrink-0 ${mirror ? "rtl:-scale-x-100" : ""}`} fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      {paths.map((d) => (
        <path key={d} d={d} />
      ))}
    </svg>
  );
}
