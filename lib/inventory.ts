"use server";

// Inventory server actions. Each one starts with getOwnerContextForWrite(slug) (OWNER only; anything
// else gets NOT_ALLOWED via runAsOwner), then calls lib/inventory-core.ts with the owner's own
// restaurantId and userId. Results are error CODES only; the UI translates them (Errors.*).
import { revalidatePath } from "next/cache";
import { getOwnerContextForWrite } from "@/lib/staff";
import { runAsOwner, type InventoryState } from "@/lib/inventory-run";
import {
  addIngredient,
  archiveIngredient,
  recordWaste,
  restock,
  stocktake,
  unarchiveIngredient,
  updateIngredient,
} from "@/lib/inventory-core";

function refresh() {
  revalidatePath("/[locale]/kitchen/[slug]/inventory", "page");
  revalidatePath("/[locale]/kitchen/[slug]", "page"); // low-stock badge on the board
}

const field = (formData: FormData, name: string) => formData.get(name) ?? "";

export async function addIngredientAction(slug: string, _prev: InventoryState, formData: FormData) {
  return runAsOwner(await getOwnerContextForWrite(slug), ({ restaurantId, isDemo }) =>
    addIngredient(restaurantId, {
      name: field(formData, "name"),
      displayUnit: field(formData, "displayUnit"),
      lowStockThreshold: field(formData, "lowStockThreshold"),
    }, { demo: isDemo }), refresh);
}

export async function updateIngredientAction(slug: string, ingredientId: string, _prev: InventoryState, formData: FormData) {
  return runAsOwner(await getOwnerContextForWrite(slug), ({ restaurantId }) =>
    updateIngredient(restaurantId, ingredientId, {
      name: field(formData, "name"),
      displayUnit: field(formData, "displayUnit"),
      lowStockThreshold: field(formData, "lowStockThreshold"),
    }), refresh);
}

export async function archiveIngredientAction(slug: string, ingredientId: string) {
  return runAsOwner(await getOwnerContextForWrite(slug), ({ restaurantId, isDemo }) => archiveIngredient(restaurantId, ingredientId, { demo: isDemo }), refresh);
}

export async function unarchiveIngredientAction(slug: string, ingredientId: string) {
  return runAsOwner(await getOwnerContextForWrite(slug), ({ restaurantId, isDemo }) => unarchiveIngredient(restaurantId, ingredientId, { demo: isDemo }), refresh);
}

export async function restockAction(slug: string, ingredientId: string, _prev: InventoryState, formData: FormData) {
  return runAsOwner(await getOwnerContextForWrite(slug), ({ restaurantId, userId }) =>
    restock(restaurantId, ingredientId, {
      quantity: field(formData, "quantity"),
      cost: field(formData, "cost"),
      note: field(formData, "note"),
      idempotencyKey: field(formData, "idempotencyKey"),
      userId,
    }), refresh);
}

export async function wasteAction(slug: string, ingredientId: string, _prev: InventoryState, formData: FormData) {
  return runAsOwner(await getOwnerContextForWrite(slug), ({ restaurantId, userId }) =>
    recordWaste(restaurantId, ingredientId, {
      quantity: field(formData, "quantity"),
      note: field(formData, "note"),
      idempotencyKey: field(formData, "idempotencyKey"),
      userId,
    }), refresh);
}

export async function stocktakeAction(slug: string, ingredientId: string, _prev: InventoryState, formData: FormData) {
  return runAsOwner(await getOwnerContextForWrite(slug), ({ restaurantId, userId }) =>
    stocktake(restaurantId, ingredientId, {
      counted: field(formData, "counted"),
      note: field(formData, "note"),
      idempotencyKey: field(formData, "idempotencyKey"),
      userId,
    }), refresh);
}
