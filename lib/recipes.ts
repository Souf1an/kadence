"use server";

// Recipe and stock-setting server actions. Each one starts with getOwnerContextForWrite(slug) (OWNER
// only; anything else gets NOT_ALLOWED via runAsOwner), then calls lib/recipes-core.ts with the
// owner's own restaurantId. Results are error CODES only; runAsOwner logs only name and code.
import { revalidatePath } from "next/cache";
import { getOwnerContextForWrite } from "@/lib/staff";
import { runAsOwner, type OwnerState } from "@/lib/inventory-run";
import {
  addChoiceRecipeLine,
  addDishRecipeLine,
  removeChoiceRecipeLine,
  removeDishRecipeLine,
  setAutoHideOutOfStock,
  updateChoiceRecipeLine,
  updateDishRecipeLine,
  type RecipeError,
} from "@/lib/recipes-core";

export type RecipeState = OwnerState<RecipeError>;

function refresh() {
  revalidatePath("/[locale]/kitchen/[slug]/menu", "page");
  revalidatePath("/[locale]/kitchen/[slug]/inventory", "page");
  revalidatePath("/[locale]/r/[slug]/t/[code]", "page");
}

const LABEL = "recipe action";
const field = (formData: FormData, name: string) => formData.get(name) ?? "";

export async function addDishRecipeLineAction(slug: string, menuItemId: string, _prev: RecipeState, formData: FormData) {
  return runAsOwner(await getOwnerContextForWrite(slug), ({ restaurantId, isDemo }) =>
    addDishRecipeLine(restaurantId, menuItemId, { ingredientId: field(formData, "ingredientId"), quantity: field(formData, "quantity") }, { demo: isDemo }),
  refresh, LABEL);
}

export async function updateDishRecipeLineAction(slug: string, lineId: string, _prev: RecipeState, formData: FormData) {
  return runAsOwner(await getOwnerContextForWrite(slug), ({ restaurantId }) =>
    updateDishRecipeLine(restaurantId, lineId, { quantity: field(formData, "quantity") }), refresh, LABEL);
}

export async function removeDishRecipeLineAction(slug: string, lineId: string) {
  return runAsOwner(await getOwnerContextForWrite(slug), ({ restaurantId }) =>
    removeDishRecipeLine(restaurantId, lineId), refresh, LABEL);
}

export async function addChoiceRecipeLineAction(slug: string, optionChoiceId: string, _prev: RecipeState, formData: FormData) {
  return runAsOwner(await getOwnerContextForWrite(slug), ({ restaurantId, isDemo }) =>
    addChoiceRecipeLine(restaurantId, optionChoiceId, { ingredientId: field(formData, "ingredientId"), quantity: field(formData, "quantity") }, { demo: isDemo }),
  refresh, LABEL);
}

export async function updateChoiceRecipeLineAction(slug: string, lineId: string, _prev: RecipeState, formData: FormData) {
  return runAsOwner(await getOwnerContextForWrite(slug), ({ restaurantId }) =>
    updateChoiceRecipeLine(restaurantId, lineId, { quantity: field(formData, "quantity") }), refresh, LABEL);
}

export async function removeChoiceRecipeLineAction(slug: string, lineId: string) {
  return runAsOwner(await getOwnerContextForWrite(slug), ({ restaurantId }) =>
    removeChoiceRecipeLine(restaurantId, lineId), refresh, LABEL);
}

export async function setAutoHideOutOfStockAction(slug: string, enabled: boolean) {
  return runAsOwner(await getOwnerContextForWrite(slug), ({ restaurantId }) =>
    setAutoHideOutOfStock(restaurantId, enabled), refresh, LABEL);
}
