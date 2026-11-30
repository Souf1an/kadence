"use server";

// Dish options server actions. Each one starts with getOwnerContextForWrite(slug) (OWNER only; anything
// else gets NOT_ALLOWED via runAsOwner), then calls lib/menu-options-core.ts with the owner's
// own restaurantId. Results are error CODES only; the UI translates them (Errors.*).
// Logging: runAsOwner logs only an error's name and code, never form data or names.
import { revalidatePath } from "next/cache";
import { routing } from "@/i18n/routing";
import { getOwnerContextForWrite } from "@/lib/staff";
import { runAsOwner, type OwnerState } from "@/lib/inventory-run";
import {
  addChoice,
  addGroup,
  deleteChoice,
  deleteGroup,
  moveChoice,
  moveGroup,
  setChoiceAvailability,
  updateChoice,
  updateGroup,
  type OptionError,
} from "@/lib/menu-options-core";

export type OptionState = OwnerState<OptionError>;

function refresh() {
  revalidatePath("/[locale]/kitchen/[slug]/menu", "page");
  revalidatePath("/[locale]/r/[slug]/t/[code]", "page");
}

const LABEL = "menu option action";
const field = (formData: FormData, name: string) => formData.get(name) ?? "";
const translations = (formData: FormData, prefix: string) =>
  Object.fromEntries(routing.locales.map((l) => [l, field(formData, `${prefix}${l}`)]));

const groupInput = (formData: FormData) => ({
  name: field(formData, "name"),
  required: formData.get("required") === "on",
  translations: translations(formData, "tr_name_"),
});

const choiceInput = (formData: FormData, prefix = "") => ({
  name: field(formData, `${prefix}name`),
  priceDelta: field(formData, `${prefix}priceDelta`),
  // The choice forms always render this checkbox; unchecked sends nothing.
  isAvailable: formData.get(`${prefix}isAvailable`) === "on",
  translations: translations(formData, `${prefix}tr_name_`),
});

export async function addGroupAction(slug: string, menuItemId: string, _prev: OptionState, formData: FormData) {
  return runAsOwner(await getOwnerContextForWrite(slug), ({ restaurantId, isDemo }) =>
    addGroup(restaurantId, menuItemId, { ...groupInput(formData), firstChoice: { ...choiceInput(formData, "first_"), isAvailable: true } }, { demo: isDemo }),
  refresh, LABEL);
}

export async function updateGroupAction(slug: string, groupId: string, _prev: OptionState, formData: FormData) {
  return runAsOwner(await getOwnerContextForWrite(slug), ({ restaurantId, isDemo }) =>
    updateGroup(restaurantId, groupId, groupInput(formData), { demo: isDemo }), refresh, LABEL);
}

export async function deleteGroupAction(slug: string, groupId: string) {
  return runAsOwner(await getOwnerContextForWrite(slug), ({ restaurantId, isDemo }) =>
    deleteGroup(restaurantId, groupId, { demo: isDemo }), refresh, LABEL);
}

export async function moveGroupAction(slug: string, groupId: string, direction: "up" | "down") {
  return runAsOwner(await getOwnerContextForWrite(slug), ({ restaurantId, isDemo }) =>
    moveGroup(restaurantId, groupId, direction, { demo: isDemo }), refresh, LABEL);
}

export async function addChoiceAction(slug: string, groupId: string, _prev: OptionState, formData: FormData) {
  return runAsOwner(await getOwnerContextForWrite(slug), ({ restaurantId, isDemo }) =>
    addChoice(restaurantId, groupId, choiceInput(formData), { demo: isDemo }), refresh, LABEL);
}

export async function updateChoiceAction(slug: string, choiceId: string, _prev: OptionState, formData: FormData) {
  return runAsOwner(await getOwnerContextForWrite(slug), ({ restaurantId, isDemo }) =>
    updateChoice(restaurantId, choiceId, choiceInput(formData), { demo: isDemo }), refresh, LABEL);
}

export async function deleteChoiceAction(slug: string, choiceId: string) {
  return runAsOwner(await getOwnerContextForWrite(slug), ({ restaurantId, isDemo }) =>
    deleteChoice(restaurantId, choiceId, { demo: isDemo }), refresh, LABEL);
}

export async function moveChoiceAction(slug: string, choiceId: string, direction: "up" | "down") {
  return runAsOwner(await getOwnerContextForWrite(slug), ({ restaurantId, isDemo }) =>
    moveChoice(restaurantId, choiceId, direction, { demo: isDemo }), refresh, LABEL);
}

export async function setChoiceAvailabilityAction(slug: string, choiceId: string, available: boolean) {
  return runAsOwner(await getOwnerContextForWrite(slug), ({ restaurantId }) =>
    setChoiceAvailability(restaurantId, choiceId, available), refresh, LABEL);
}
